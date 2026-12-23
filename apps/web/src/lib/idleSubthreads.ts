import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/models";

type Subthread = Pick<
  EnvironmentThreadShell,
  | "id"
  | "archivedAt"
  | "lineage"
  | "runtime"
  | "pendingBackgroundTasks"
  | "hasPendingApprovals"
  | "hasPendingUserInput"
>;

function isResting(thread: Subthread): boolean {
  return (
    !threadRuntimeIsActive(thread.runtime) &&
    thread.pendingBackgroundTasks.length === 0 &&
    !thread.hasPendingApprovals &&
    !thread.hasPendingUserInput
  );
}

/**
 * The idle subagents under a thread, at any depth. One with a busy subagent below it is
 * not idle. `threads` belong to one environment.
 *
 * Archive only `roots`: the server archives the idle subagents under each of them.
 * `count` includes those.
 */
export function idleSubthreads<T extends Subthread>(
  threads: ReadonlyArray<T>,
  parentId: T["id"],
): { readonly roots: ReadonlyArray<T>; readonly count: number } {
  const childrenOf = new Map<string, T[]>();
  for (const thread of threads) {
    const { parentThreadId, relationshipToParent } = thread.lineage;
    if (thread.archivedAt !== null || parentThreadId === null) continue;
    if (relationshipToParent !== "subagent") continue;
    const siblings = childrenOf.get(parentThreadId);
    if (siblings) siblings.push(thread);
    else childrenOf.set(parentThreadId, [thread]);
  }

  // Guards against a malformed lineage cycle.
  const seen = new Set<string>([parentId]);
  const visit = (id: string): { roots: T[]; count: number; allIdle: boolean } => {
    const found = { roots: [] as T[], count: 0, allIdle: true };
    for (const child of childrenOf.get(id) ?? []) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      const below = visit(child.id);
      const idle = isResting(child) && below.allIdle;
      found.roots.push(...(idle ? [child] : below.roots));
      found.count += below.count + Number(idle);
      found.allIdle &&= idle;
    }
    return found;
  };
  const { roots, count } = visit(parentId);
  return { roots, count };
}
