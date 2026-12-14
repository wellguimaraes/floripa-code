import type {
  CommandId,
  OrchestrationV2DomainEvent,
  OrchestrationV2ThreadProjection,
  ThreadId,
} from "@t3tools/contracts";
import type * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import type * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type { PendingOrchestrationEffectV2 } from "./EffectOutbox.ts";

type DetachEvent = Extract<OrchestrationV2DomainEvent, { type: "provider-session.detached" }>;

export interface WorkspaceRepair {
  readonly expectedRoot: string;
  readonly archivedByThread: ReadonlyMap<ThreadId, boolean>;
  readonly events: ReadonlyArray<DetachEvent>;
  readonly effects: ReadonlyArray<PendingOrchestrationEffectV2>;
}

/** Both a single move and a project repair must forget old sessions before the next turn. */
export const planWorkspaceDetaches = Effect.fn("planWorkspaceDetaches")(function* (input: {
  readonly commandId: CommandId;
  readonly threadId: ThreadId;
  readonly providerSessions: OrchestrationV2ThreadProjection["providerSessions"];
  readonly now: DateTime.Utc;
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
}) {
  const { commandId, threadId, now } = input;
  const reason = "Workspace changed.";
  const events: Array<DetachEvent> = [];
  const effects: Array<PendingOrchestrationEffectV2> = [];
  for (const session of input.providerSessions) {
    if (session.status === "stopped" || session.status === "error") continue;
    events.push({
      id: yield* input.idAllocator.allocate.event({ commandId, threadId }),
      type: "provider-session.detached",
      threadId,
      driver: session.driver,
      providerInstanceId: session.providerInstanceId,
      occurredAt: now,
      payload: { providerSessionId: session.id, detachedAt: now, reason },
    });
    effects.push({
      id: `effect:${commandId}:provider-session.detach:${threadId}:${session.id}`,
      commandId,
      threadId,
      request: {
        type: "provider-session.detach",
        providerSessionId: session.id,
        detail: reason,
      },
    });
  }
  return { events, effects };
});
