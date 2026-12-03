// @effect-diagnostics-next-line nodeBuiltinImport:off -- Effect has no free-space query.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import type {
  HostPressure,
  HostPressureLevel,
  HostPressureSevereSince,
  HostResourcesSnapshot,
} from "@t3tools/contracts";
import { CALM_HOST_PRESSURE, HOST_PRESSURE_KINDS } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Cache from "effect/Cache";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import * as Config from "../config.ts";
import * as NativeTelemetryClient from "./NativeTelemetryClient.ts";

export class HostResources extends Context.Service<
  HostResources,
  {
    readonly read: Effect.Effect<HostResourcesSnapshot>;
    /** Changes only; samples while someone listens. */
    readonly pressure: Stream.Stream<HostPressure>;
    /** The latest pressure, sampling once when nobody listens. */
    readonly readPressure: Effect.Effect<HostPressure>;
  }
>()("t3/resourceTelemetry/HostResources") {}

function readCpu() {
  const cpus = NodeOS.cpus();
  const cpu = cpus.reduce(
    (sum, { times }) => ({
      idle: sum.idle + times.idle,
      total: sum.total + times.user + times.nice + times.sys + times.idle + times.irq,
    }),
    { idle: 0, total: 0 },
  );
  return { ...cpu, count: cpus.length };
}

function darwinAvailableMemory(output: string): number | null {
  const pageSize = /page size of (\d+) bytes/.exec(output)?.[1];
  const free = /^Pages free:\s+(\d+)\./m.exec(output)?.[1];
  const inactive = /^Pages inactive:\s+(\d+)\./m.exec(output)?.[1];
  const speculative = /^Pages speculative:\s+(\d+)\./m.exec(output)?.[1];
  if (!pageSize || !free || !inactive || !speculative) return null;
  // vm_stat subtracts speculative pages from its printed "Pages free" count.
  // Adding them here counts each reclaimable page once; purgeable pages overlap.
  const available = (Number(free) + Number(inactive) + Number(speculative)) * Number(pageSize);
  return Number.isSafeInteger(available) && Number(pageSize) > 0 ? available : null;
}

export interface PressureSample {
  /** macOS `kern.memorystatus_vm_pressure_level`: 1 normal, 2 warning, 4 critical. */
  readonly darwinMemoryLevel: number | null;
  /** One-minute load average per CPU. */
  readonly loadPerCpu: number | null;
  /** Share of CPU time idle since the previous sample; null on the first. */
  readonly cpuIdle: number | null;
  readonly diskFreeBytes: number | null;
  readonly diskTotalBytes: number | null;
}

export interface PressureLevels {
  readonly memory: HostPressureLevel;
  readonly cpu: HostPressureLevel;
  readonly disk: HostPressureLevel;
}

export const CALM: PressureLevels = { memory: "none", cpu: "none", disk: "none" };

const RANK = { none: 0, elevated: 1, severe: 2 } as const;
// A level is left only well below where it was entered, so it does not flicker.
const EXIT_RATIO = 0.4;
const GiB = 1024 ** 3;
const SATURATED_CPU_IDLE = 0.1;

function grade(
  previous: HostPressureLevel,
  value: number,
  elevated: number,
  severe: number,
): HostPressureLevel {
  const holds = (level: HostPressureLevel, threshold: number) =>
    value >= (RANK[previous] >= RANK[level] ? threshold * EXIT_RATIO : threshold);
  if (holds("severe", severe)) return "severe";
  return holds("elevated", elevated) ? "elevated" : "none";
}

/**
 * Load also counts disk waits, and a swapping Mac has read 9.6 on 8 cores at 85% idle, so it means
 * work waits for a CPU only while the CPUs are nearly all busy.
 */
function cpuLevel(
  previous: HostPressureLevel,
  loadPerCpu: number,
  cpuIdle: number,
): HostPressureLevel {
  const level = grade(previous, loadPerCpu, 1.5, 3);
  const busy = (at: HostPressureLevel) =>
    cpuIdle < (RANK[previous] >= RANK[at] ? SATURATED_CPU_IDLE / EXIT_RATIO : SATURATED_CPU_IDLE);
  if (level === "severe" && busy("severe")) return "severe";
  return level !== "none" && busy("elevated") ? "elevated" : "none";
}

function diskLevel(previous: HostPressureLevel, free: number, total: number): HostPressureLevel {
  const below = (level: HostPressureLevel, limit: number) =>
    free < (RANK[previous] >= RANK[level] ? limit * 1.25 : limit);
  if (below("severe", Math.min(5 * GiB, total * 0.05))) return "severe";
  return below("elevated", Math.min(20 * GiB, total * 0.15)) ? "elevated" : "none";
}

/** A kind with nothing readable keeps its level: a failed read is no evidence the pressure ended. */
export function nextPressureLevels(
  previous: PressureLevels,
  sample: PressureSample,
): PressureLevels {
  const memory =
    sample.darwinMemoryLevel === null
      ? previous.memory
      : sample.darwinMemoryLevel >= 4
        ? "severe"
        : sample.darwinMemoryLevel >= 2
          ? "elevated"
          : "none";
  const cpu =
    sample.loadPerCpu !== null && sample.cpuIdle !== null
      ? cpuLevel(previous.cpu, sample.loadPerCpu, sample.cpuIdle)
      : previous.cpu;
  const disk =
    sample.diskFreeBytes === null || sample.diskTotalBytes === null
      ? previous.disk
      : diskLevel(previous.disk, sample.diskFreeBytes, sample.diskTotalBytes);
  return { memory, cpu, disk };
}

const PRESSURE_INTERVAL = "5 seconds";
// Sampling stops while nobody listens; after a longer gap a problem may have cleared and returned.
const EPISODE_GAP_MS = 30_000;
const MAX_UNREAD_PRESSURE_SAMPLES = 6;
const CPU_SAMPLE_MAX_AGE_MS = 30_000;

/** Up to about an eighth coarser, so ordinary growth does not push an update every sample. */
export function roundCoarsely(bytes: number): number {
  if (!Number.isFinite(bytes) || bytes <= 0) return 0;
  const step = 2 ** Math.max(20, Math.floor(Math.log2(bytes)) - 3);
  return Math.ceil(bytes / step) * step;
}

const make = Effect.fn("makeHostResources")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const platform = yield* HostProcess.Platform;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const nativeTelemetry = yield* NativeTelemetryClient.NativeTelemetryClient;
  const config = yield* Config.ServerConfig;
  const levels = yield* Ref.make(CALM);
  const severeSince = yield* Ref.make<HostPressureSevereSince>({});
  const lastSampledAt = yield* Ref.make<number | null>(null);
  const unreadSamples = yield* Ref.make({ memory: 0, cpu: 0, disk: 0 });
  const lastCpu = yield* Ref.make<(ReturnType<typeof readCpu> & { readonly at: number }) | null>(
    null,
  );

  // libuv cannot cancel a started `statfs`, so a hung mount gets at most one in flight.
  const pendingStatfs = new Set<string>();
  const readDiskSpace = (directory: string) =>
    Effect.promise(() => {
      if (pendingStatfs.has(directory)) return Promise.resolve(null);
      pendingStatfs.add(directory);
      // An unreadable volume is reported as unknown, not as an error.
      return NodeFSP.statfs(directory)
        .catch(() => null)
        .finally(() => pendingStatfs.delete(directory));
    }).pipe(
      // A hung network mount must not hold the sample.
      Effect.timeoutOption("1 second"),
      Effect.map((stats) =>
        stats._tag === "Some" && stats.value !== null
          ? {
              free: stats.value.bavail * stats.value.bsize,
              total: stats.value.blocks * stats.value.bsize,
            }
          : null,
      ),
    );

  // The volume under the most pressure decides, so a severe small volume is not hidden by a larger one.
  const diskSpace = Effect.gen(function* () {
    const previous = (yield* Ref.get(levels)).disk;
    const volumes = yield* Effect.forEach(
      [...new Set([config.baseDir, config.worktreesDir])],
      readDiskSpace,
      { concurrency: "unbounded" },
    );
    const rank = (volume: { free: number; total: number }) =>
      RANK[diskLevel(previous, volume.free, volume.total)];
    return volumes.reduce<{ free: number; total: number } | null>(
      (chosen, volume) =>
        volume !== null &&
        (chosen === null ||
          rank(volume) > rank(chosen) ||
          (rank(volume) === rank(chosen) && volume.free < chosen.free))
          ? volume
          : chosen,
      null,
    );
  });

  // Untraced: it runs every few seconds while a client listens.
  const samplePressure = Effect.fnUntraced(function* () {
    // The running sidecar reads it: under pressure a newly spawned `sysctl` may never start.
    const darwinMemoryLevel =
      platform === "darwin"
        ? yield* nativeTelemetry.memoryPressureLevel.pipe(Effect.orElseSucceed(() => null))
        : null;
    // Windows reports a zero load average, which would read as calm.
    const loadPerCpu =
      platform === "win32"
        ? null
        : NodeOS.loadavg()[0]! / Math.max(1, NodeOS.availableParallelism());
    const now = yield* Clock.currentTimeMillis;
    const cpu = { ...readCpu(), at: now };
    const previousCpu = yield* Ref.getAndSet(lastCpu, cpu);
    const cpuIdle =
      previousCpu === null ||
      now - previousCpu.at > CPU_SAMPLE_MAX_AGE_MS ||
      previousCpu.count !== cpu.count ||
      cpu.total <= previousCpu.total ||
      cpu.idle < previousCpu.idle
        ? null
        : (cpu.idle - previousCpu.idle) / (cpu.total - previousCpu.total);
    const disk = yield* diskSpace;
    const sample: PressureSample = {
      darwinMemoryLevel,
      loadPerCpu,
      cpuIdle,
      diskFreeBytes: disk?.free ?? null,
      diskTotalBytes: disk?.total ?? null,
    };
    const unread = yield* Ref.updateAndGet(unreadSamples, (counts) => ({
      memory: darwinMemoryLevel === null ? counts.memory + 1 : 0,
      cpu: loadPerCpu === null || cpuIdle === null ? counts.cpu + 1 : 0,
      disk: disk === null ? counts.disk + 1 : 0,
    }));
    const graded = nextPressureLevels(yield* Ref.get(levels), sample);
    // A dead sidecar or a vanished mount must not leave a warning up long after it ended.
    const next = {
      memory: unread.memory >= MAX_UNREAD_PRESSURE_SAMPLES ? "none" : graded.memory,
      cpu: unread.cpu >= MAX_UNREAD_PRESSURE_SAMPLES ? "none" : graded.cpu,
      disk: unread.disk >= MAX_UNREAD_PRESSURE_SAMPLES ? "none" : graded.disk,
    } satisfies PressureLevels;
    yield* Ref.set(levels, next);
    const sampledBefore = yield* Ref.getAndSet(lastSampledAt, now);
    const unwatched = sampledBefore === null || now - sampledBefore > EPISODE_GAP_MS;
    const since = yield* Ref.updateAndGet(severeSince, (previous) =>
      Object.fromEntries(
        HOST_PRESSURE_KINDS.flatMap((kind) =>
          next[kind] === "severe"
            ? [[kind, (unwatched ? undefined : previous[kind]) ?? now] as const]
            : [],
        ),
      ),
    );
    return {
      ...next,
      diskFreeBytes: next.disk === "none" || disk === null ? null : roundCoarsely(disk.free),
      severeSince: since,
    } satisfies HostPressure;
  });

  const sample = Effect.fn("HostResources.sample")(function* () {
    const previousCpu = readCpu();
    // CPU counters need two readings; idle servers do no polling or process scans.
    yield* Effect.sleep("200 millis");
    const cpu = readCpu();
    const totalDelta = cpu.total - previousCpu.total;
    const idleDelta = cpu.idle - previousCpu.idle;
    const cpuUtilization =
      previousCpu.count === cpu.count && totalDelta > 0 && idleDelta >= 0
        ? Math.min(1, Math.max(0, 1 - idleDelta / totalDelta))
        : null;
    const totalMemoryBytes = NodeOS.totalmem();
    // On Windows libuv returns GlobalMemoryStatusEx.ullAvailPhys, including standby memory.
    let availableMemoryBytes = NodeOS.freemem();
    if (platform === "linux") {
      const meminfo = yield* fs
        .readFileString("/proc/meminfo")
        .pipe(Effect.orElseSucceed(() => ""));
      const available = /^MemAvailable:\s+(\d+)\s+kB$/m.exec(meminfo)?.[1];
      if (available) availableMemoryBytes = Number(available) * 1024;
    } else if (platform === "darwin") {
      const output = yield* spawner
        .string(ChildProcess.make("/usr/bin/vm_stat", [], { stdin: "ignore", stderr: "ignore" }))
        .pipe(
          Effect.timeout("1 second"),
          Effect.orElseSucceed(() => ""),
        );
      availableMemoryBytes = darwinAvailableMemory(output) ?? availableMemoryBytes;
    }
    const disk = yield* diskSpace;
    return {
      sampledAt: DateTime.toEpochMillis(yield* DateTime.now),
      cpuUtilization,
      cpuCount: cpu.count,
      availableMemoryBytes: Math.min(totalMemoryBytes, Math.max(0, availableMemoryBytes)),
      totalMemoryBytes,
      diskFreeBytes: disk?.free ?? null,
      diskTotalBytes: disk?.total ?? null,
    };
  });

  // One server-lifetime cache deduplicates simultaneous requests from all sockets.
  const cache = yield* Cache.make({
    capacity: 1,
    lookup: (_key: "host") => sample(),
    timeToLive: "5 seconds",
  });
  const pressure = yield* Stream.fromEffectSchedule(
    samplePressure(),
    Schedule.spaced(PRESSURE_INTERVAL),
  ).pipe(
    Stream.changesWith((previous, next) => JSON.stringify(previous) === JSON.stringify(next)),
    Stream.share({ capacity: 1, strategy: "sliding", replay: 1 }),
  );
  const readPressure = Stream.runHead(pressure).pipe(
    Effect.map((latest) => (latest._tag === "Some" ? latest.value : CALM_HOST_PRESSURE)),
  );
  return HostResources.of({ read: Cache.get(cache, "host"), pressure, readPressure });
});

export const layer = Layer.effect(HostResources, make());
