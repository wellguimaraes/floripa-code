import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  type OrchestrationV2Run,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed for idle summaries"),
} as ProviderAdapter.ProviderAdapterV2["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = Layer.mergeAll(
  layerDatabase,
  ProjectionStore.layer.pipe(Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "idle-summary" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  ),
);

const createThread = Effect.fn(function* (name: string, subagent = false) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const threadId = ThreadId.make(`thread:idle-summary:${name}`);
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make(`create:${name}`),
    threadId,
    projectId: ProjectId.make("project:idle-summary"),
    title: name,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  if (subagent) {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const thread = yield* projections.getThread(threadId);
    yield* projections.apply({
      id: EventId.make(`event:subagent:${threadId}`),
      type: "thread.metadata-updated",
      threadId,
      providerInstanceId: instanceId,
      occurredAt: thread.updatedAt,
      payload: {
        ...thread,
        lineage: {
          parentThreadId: ThreadId.make("thread:idle-summary:parent"),
          relationshipToParent: "subagent",
          rootThreadId: ThreadId.make("thread:idle-summary:parent"),
        },
      },
    });
  }
  return threadId;
});

const putRun = Effect.fn(function* (
  threadId: ThreadId,
  ordinal: number,
  status: OrchestrationV2Run["status"],
  endedAt: DateTime.Utc | null,
) {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const runId = RunId.make(`run:${threadId}:${ordinal}`);
  yield* projections.apply({
    id: EventId.make(`event:${runId}:${status}`),
    type: "run.created",
    threadId,
    occurredAt: endedAt ?? DateTime.makeUnsafe("2026-09-01T00:00:00Z"),
    payload: {
      id: runId,
      threadId,
      ordinal,
      providerInstanceId: instanceId,
      modelSelection,
      providerThreadId: null,
      userMessageId: MessageId.make(`message:${runId}`),
      rootNodeId: null,
      activeAttemptId: null,
      status,
      requestedAt: DateTime.makeUnsafe("2026-09-01T00:00:00Z"),
      startedAt:
        status === "queued" || status === "cancelled"
          ? null
          : DateTime.makeUnsafe("2026-09-01T00:00:00Z"),
      completedAt: endedAt,
      checkpointId: null,
      contextHandoffId: null,
    },
  });
  return runId;
});

it.layer(layerTest)("idle summaries", (it) => {
  it.effect("finds threads whose latest run ended inside the idle window", () =>
    Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const now = DateTime.makeUnsafe("2026-09-04T12:00:00Z");
      const hoursAgo = (hours: number) => DateTime.subtract(now, { hours });

      const due = yield* createThread("due");
      const dueRun = yield* putRun(due, 1, "completed", hoursAgo(3));
      const failed = yield* createThread("failed");
      const failedRun = yield* putRun(failed, 1, "failed", hoursAgo(5));
      // A queued message the user cancelled before it started is not new activity.
      const cancelledQueue = yield* createThread("cancelled-queue");
      const cancelledQueueRun = yield* putRun(cancelledQueue, 1, "completed", hoursAgo(4));
      yield* putRun(cancelledQueue, 2, "cancelled", hoursAgo(1));

      const recent = yield* createThread("recent");
      yield* putRun(recent, 1, "completed", hoursAgo(1));
      const stale = yield* createThread("stale");
      yield* putRun(stale, 1, "completed", hoursAgo(24 * 5));
      const running = yield* createThread("running");
      yield* putRun(running, 1, "completed", hoursAgo(5));
      yield* putRun(running, 2, "running", null);
      const subagent = yield* createThread("subagent", true);
      yield* putRun(subagent, 1, "completed", hoursAgo(3));

      const candidates = () =>
        projections.getIdleSummaryCandidates({
          endedAfter: DateTime.subtract(now, { days: 3 }),
          endedBefore: hoursAgo(2),
          limit: 10,
        });
      assert.deepStrictEqual(yield* candidates(), [
        { threadId: due, runId: dueRun },
        { threadId: cancelledQueue, runId: cancelledQueueRun },
        { threadId: failed, runId: failedRun },
      ]);

      const orchestrator = yield* Orchestrator.OrchestratorV2;
      yield* orchestrator.dispatch({
        type: "thread.idle-summary.record",
        commandId: CommandId.make("record:due"),
        threadId: due,
        runId: dueRun,
        text: "Recap of the due thread.",
      });
      assert.deepStrictEqual(
        (yield* candidates()).map((candidate) => candidate.threadId),
        [cancelledQueue, failed],
      );
    }),
  );

  it.effect("records a recap only while its run is the latest, without counting as activity", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const threadId = yield* createThread("record");
      const ended = DateTime.makeUnsafe("2026-09-04T08:00:00Z");
      const firstRun = yield* putRun(threadId, 1, "completed", ended);
      const updatedAt = (yield* projections.getThread(threadId)).updatedAt;

      yield* orchestrator.dispatch({
        type: "thread.idle-summary.record",
        commandId: CommandId.make("record:first"),
        threadId,
        runId: firstRun,
        text: "First recap.",
      });
      const recorded = yield* projections.getThread(threadId);
      assert.deepStrictEqual(recorded.idleSummary, { runId: firstRun, text: "First recap." });
      assert.ok(DateTime.Equivalence(recorded.updatedAt, updatedAt));

      // The thread moved on while a recap for the earlier run was being written.
      yield* putRun(threadId, 2, "completed", DateTime.add(ended, { hours: 1 }));
      yield* orchestrator.dispatch({
        type: "thread.idle-summary.record",
        commandId: CommandId.make("record:late"),
        threadId,
        runId: firstRun,
        text: "Late recap.",
      });
      assert.deepStrictEqual((yield* projections.getThread(threadId)).idleSummary, {
        runId: firstRun,
        text: "First recap.",
      });
    }),
  );
});
