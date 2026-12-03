import * as NodeServices from "@effect/platform-node/NodeServices";
import { afterEach, describe, expect, it } from "@effect/vitest";
import type * as NodeOS from "node:os";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { ChildProcessSpawner } from "effect/process";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vite-plus/test";

import * as Config from "../config.ts";
import * as HostResources from "./HostResources.ts";
import * as NativeTelemetryClient from "./NativeTelemetryClient.ts";

// An 8-CPU host; every cpus() call advances each CPU by 100 ms at `host.busy` utilization.
const host = vi.hoisted(() => ({
  busy: 0,
  reads: 0,
  load: 0,
  disk: { bavail: 512 * 1024 * 1024, blocks: 1024 * 1024 * 1024, bsize: 512 },
  worktreesDisk: null as { bavail: number; blocks: number; bsize: number } | null,
  hangStatfs: false,
  statfsCalls: 0,
}));
vi.mock("node:fs/promises", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  statfs: (path: string) => {
    host.statfsCalls++;
    if (host.hangStatfs) return new Promise(() => {});
    const disk = path.endsWith("/worktrees") && host.worktreesDisk ? host.worktreesDisk : host.disk;
    return Promise.resolve({ ...disk });
  },
}));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeOS>();
  return {
    ...actual,
    totalmem: () => 4 * 1024 ** 3,
    loadavg: () => [host.load, host.load, host.load],
    availableParallelism: () => 8,
    cpus: () => {
      const elapsed = 100 * host.reads++;
      const times = {
        user: elapsed * host.busy,
        nice: 0,
        sys: 0,
        idle: elapsed * (1 - host.busy),
        irq: 0,
      };
      return Array.from({ length: 8 }, () => ({ model: "test", speed: 1, times }));
    },
  };
});
const setup = (busy = 0) => {
  host.busy = busy;
  host.reads = 0;
  host.load = 0;
  host.disk = { bavail: 512 * 1024 * 1024, blocks: 1024 * 1024 * 1024, bsize: 512 };
  host.worktreesDisk = null;
  host.hangStatfs = false;
  host.statfsCalls = 0;
};

afterEach(() => {
  host.hangStatfs = false;
});

const GiB = 1024 ** 3;
const calm = HostResources.CALM;

describe("pressure levels", () => {
  const sample = (
    overrides: Partial<HostResources.PressureSample>,
  ): HostResources.PressureSample => ({
    darwinMemoryLevel: null,
    loadPerCpu: null,
    cpuIdle: null,
    diskFreeBytes: null,
    diskTotalBytes: null,
    ...overrides,
  });

  it("maps the macOS memory pressure level", () => {
    const level = (darwinMemoryLevel: number) =>
      HostResources.nextPressureLevels(calm, sample({ darwinMemoryLevel })).memory;
    expect([level(1), level(2), level(4)]).toEqual(["none", "elevated", "severe"]);
  });

  it("keeps a level whose source could not be read", () => {
    const previous = { memory: "severe", cpu: "elevated", disk: "severe" } as const;
    expect(HostResources.nextPressureLevels(previous, sample({}))).toEqual(previous);
  });

  it("calls the CPU overloaded only while it is nearly all busy", () => {
    const grade = (loadPerCpu: number, cpuIdle: number) =>
      HostResources.nextPressureLevels(calm, sample({ loadPerCpu, cpuIdle })).cpu;
    // A swapping Mac read a load of 9.6 on 8 cores at 85% idle.
    expect([grade(1.2, 0.02), grade(2, 0.02), grade(4, 0.02), grade(4, 0.85)]).toEqual([
      "none",
      "elevated",
      "severe",
      "none",
    ]);
  });

  it("leaves a level only well below where it was entered", () => {
    const cpu = (previous: "elevated" | "severe", loadPerCpu: number) =>
      HostResources.nextPressureLevels(
        { ...calm, cpu: previous },
        sample({ loadPerCpu, cpuIdle: 0.02 }),
      ).cpu;
    expect([cpu("elevated", 1), cpu("elevated", 0.5), cpu("severe", 2)]).toEqual([
      "elevated",
      "none",
      "severe",
    ]);
  });

  it("grades disk by the smaller of an absolute and a relative limit", () => {
    const disk = (diskFreeBytes: number, diskTotalBytes: number) =>
      HostResources.nextPressureLevels(calm, sample({ diskFreeBytes, diskTotalBytes })).disk;
    expect([
      disk(100 * GiB, 1000 * GiB),
      disk(15 * GiB, 1000 * GiB),
      disk(4 * GiB, 1000 * GiB),
      // 1 GiB of 10 GiB is 10% free: elevated, not yet severe.
      disk(1 * GiB, 10 * GiB),
    ]).toEqual(["none", "elevated", "severe", "elevated"]);
  });

  it("rounds free space up to an eighth", () => {
    expect(HostResources.roundCoarsely(0)).toBe(0);
    const rounded = HostResources.roundCoarsely(3.1 * GiB);
    expect(rounded).toBeGreaterThanOrEqual(3.1 * GiB);
    expect(rounded).toBeLessThanOrEqual(3.1 * GiB * 1.125);
  });
});

const answersOnce = (level: number) => {
  let answered = false;
  return Effect.sync(() => {
    if (answered) return null;
    answered = true;
    return level;
  });
};

const layerConfig = Config.layerTest(process.cwd(), { prefix: "host-resources-" }).pipe(
  Layer.provide(NodeServices.layer),
);

const layerHost = (
  platform: "darwin" | "linux",
  memoryPressureLevel: Effect.Effect<number | null>,
) =>
  HostResources.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        NativeTelemetryClient.layerTest({ memoryPressureLevel }),
        Layer.succeed(HostProcess.Platform, platform),
        FileSystem.layerNoop({}),
        layerConfig,
        // Under pressure a new process may never start, so sampling must not spawn one.
        Layer.succeed(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make(() => Effect.die("sampling spawned a process")),
        ),
      ),
    ),
  );
const layerDarwin = (memoryPressureLevel: Effect.Effect<number | null>) =>
  layerHost("darwin", memoryPressureLevel);

describe("HostResources pressure on macOS", () => {
  it.effect("reads the level from the running sidecar instead of spawning sysctl", () =>
    Effect.gen(function* () {
      setup();
      const hostResources = yield* HostResources.HostResources;
      const [first] = yield* Stream.take(hostResources.pressure, 1).pipe(Stream.runCollect);
      expect(first?.memory).toBe("severe");
      const later = yield* Stream.take(hostResources.pressure, 2).pipe(
        Stream.runCollect,
        Effect.forkScoped,
      );
      // The sidecar stops answering: the warning must not outlive the pressure.
      yield* TestClock.adjust("30 seconds");
      expect((yield* Fiber.join(later)).map((pressure) => pressure.memory)).toEqual([
        "severe",
        "none",
      ]);
    }).pipe(Effect.provide(layerDarwin(answersOnce(4)))),
  );

  it.effect("reads a high load average as overload only while the CPUs are busy", () =>
    Effect.gen(function* () {
      setup(0.15);
      host.load = 32;
      const hostResources = yield* HostResources.HostResources;
      yield* hostResources.readPressure;
      expect((yield* hostResources.readPressure).cpu).toBe("none");
      host.busy = 0.98;
      yield* hostResources.readPressure;
      expect((yield* hostResources.readPressure).cpu).toBe("severe");
    }).pipe(Effect.provide(layerDarwin(Effect.succeed(1)))),
  );

  it.effect("reports a nearly full disk with its free space", () =>
    Effect.gen(function* () {
      setup();
      host.disk = { bavail: 3 * 1024 * 1024 * 2, blocks: 1024 * 1024 * 1024, bsize: 512 };
      const pressure = yield* (yield* HostResources.HostResources).readPressure;
      expect(pressure).toMatchObject({ disk: "severe", diskFreeBytes: 3 * GiB });
    }).pipe(Effect.provide(layerDarwin(Effect.succeed(1)))),
  );

  it.effect("warns about a small volume that is nearly full beside a large roomy one", () =>
    Effect.gen(function* () {
      setup();
      host.disk = { bavail: 2 * 1024 * 1024, blocks: 20 * 1024 * 1024, bsize: 512 };
      host.worktreesDisk = { bavail: 4 * 1024 * 1024, blocks: 2048 * 1024 * 1024, bsize: 512 };
      const pressure = yield* (yield* HostResources.HostResources).readPressure;
      expect(pressure).toMatchObject({ disk: "severe", diskFreeBytes: 2 * GiB });
    }).pipe(Effect.provide(layerDarwin(Effect.succeed(1)))),
  );

  it.effect("keeps one statfs in flight per directory while a mount hangs", () =>
    Effect.gen(function* () {
      setup();
      host.hangStatfs = true;
      const hostResources = yield* HostResources.HostResources;
      for (let sample = 0; sample < 3; sample++) {
        const fiber = yield* Effect.forkChild(hostResources.readPressure);
        yield* TestClock.adjust("1 second");
        yield* Fiber.join(fiber);
      }
      // The data and worktree directories, once each.
      expect(host.statfsCalls).toBe(2);
    }).pipe(Effect.provide(layerDarwin(Effect.succeed(1)))),
  );

  it.effect("stamps when each severe episode began, so a new one is told apart", () =>
    Effect.gen(function* () {
      setup();
      const hostResources = yield* HostResources.HostResources;
      const starts: Array<number | undefined> = [];
      for (const bavail of [1, 1, 512 * 1024 * 1024, 1]) {
        host.disk = { bavail, blocks: 1024 * 1024 * 1024, bsize: 512 };
        yield* TestClock.adjust("5 seconds");
        starts.push((yield* hostResources.readPressure).severeSince?.disk);
      }
      expect(starts).toEqual([5_000, 5_000, undefined, 20_000]);
    }).pipe(Effect.provide(layerDarwin(Effect.succeed(1)))),
  );

  it.effect("starts a new episode after a gap nobody sampled", () =>
    Effect.gen(function* () {
      setup();
      host.disk = { bavail: 1, blocks: 1024 * 1024 * 1024, bsize: 512 };
      const hostResources = yield* HostResources.HostResources;
      yield* TestClock.adjust("5 seconds");
      const first = (yield* hostResources.readPressure).severeSince?.disk;
      yield* TestClock.adjust("1 minute");
      const afterGap = (yield* hostResources.readPressure).severeSince?.disk;
      expect([first, afterGap]).toEqual([5_000, 65_000]);
    }).pipe(Effect.provide(layerDarwin(Effect.succeed(1)))),
  );
});

describe("HostResources pressure off macOS", () => {
  it.effect("has no memory signal, so memory is never reported", () =>
    Effect.gen(function* () {
      setup();
      const pressure = yield* (yield* HostResources.HostResources).readPressure;
      expect(pressure.memory).toBe("none");
    }).pipe(Effect.provide(layerHost("linux", Effect.succeed(4)))),
  );
});
