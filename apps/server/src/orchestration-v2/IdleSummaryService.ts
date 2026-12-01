import { CommandId, type RunId, type ThreadId } from "@t3tools/contracts";
import { formatThreadTitleContext } from "@t3tools/provider-core/server/threadTitleContext";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";

import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import { isNativeMaintenanceCommand } from "./Orchestrator.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProjectStore from "./ProjectStore.ts";

const SWEEP_INTERVAL = Duration.minutes(5);
/** Older threads are left alone, so turning recaps on does not recap months of history. */
const LOOKBACK = Duration.days(3);
/** Recaps written per sweep; a backlog drains over the next sweeps. */
const SWEEP_LIMIT = 10;

/**
 * Writes a short recap for threads that sat idle for the configured time after
 * their latest run, so the user can pick a thread up again at a glance. A
 * periodic sweep finds due threads in the projection, so a restart loses
 * nothing. A recap that fails is not retried until the server restarts.
 */
export const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const failedRuns = new Set<RunId>();

  const summarize = Effect.fn("IdleSummaryService.summarize")(function* (
    threadId: ThreadId,
    runId: RunId,
  ) {
    const records = yield* projections.getThreadRecords(threadId, ["messages", "runs"], {
      messageRoles: ["user", "assistant"],
      runIds: [runId],
    });
    const thread = records.thread;
    const messages = records.messages.filter(
      (message) =>
        !message.streaming &&
        message.notification === undefined &&
        !isNativeMaintenanceCommand(message),
    );
    if (messages.length === 0) return;
    const project = yield* projects.get(thread.projectId);
    if (Option.isNone(project)) return;
    const status = records.runs.find((run) => run.id === runId)?.status;
    const conversation = formatThreadTitleContext(messages).message;
    const result = yield* textGeneration.generateThreadSummary({
      cwd: thread.worktreePath ?? project.value.workspaceRoot,
      title: thread.title,
      conversation:
        status === "failed" || status === "interrupted"
          ? `${conversation}\n\nThe agent's latest run ${status === "failed" ? "failed" : "was interrupted"}.`
          : conversation,
      latestReply: messages.findLast((message) => message.role === "assistant")?.text ?? "",
      modelSelection: resolveProjectSettings(yield* settings.getSettings, thread.projectId).settings
        .textGenerationModelSelection,
    });
    if (result.summary === "") return;
    yield* orchestrator.dispatch({
      type: "thread.idle-summary.record",
      commandId: CommandId.make(`server:idle-summary:${threadId}:${runId}`),
      threadId,
      runId,
      text: result.summary,
    });
  });

  const sweep = Effect.fn("IdleSummaryService.sweep")(function* () {
    const afterMinutes = (yield* settings.getSettings).threadIdleSummaryAfterMinutes;
    if (afterMinutes === null) return;
    const now = yield* DateTime.now;
    const candidates = yield* projections.getIdleSummaryCandidates({
      endedAfter: DateTime.subtractDuration(now, LOOKBACK),
      endedBefore: DateTime.subtractDuration(now, Duration.minutes(afterMinutes)),
      limit: SWEEP_LIMIT + failedRuns.size,
    });
    const due = candidates.filter((candidate) => !failedRuns.has(candidate.runId));
    yield* Effect.forEach(
      due.slice(0, SWEEP_LIMIT),
      ({ threadId, runId }) =>
        summarize(threadId, runId).pipe(
          Effect.catchCause((cause) => {
            if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt;
            failedRuns.add(runId);
            return Effect.logWarning("Idle thread summary failed", { threadId, runId, cause });
          }),
        ),
      { discard: true },
    );
  });

  const start = Effect.fn("IdleSummaryService.start")(function* () {
    yield* forkParked(
      sweep().pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("Idle thread summary sweep failed", { cause }),
        ),
        Effect.repeat(Schedule.spaced(SWEEP_INTERVAL)),
        Effect.asVoid,
      ),
    );
  });
  return { start };
});
