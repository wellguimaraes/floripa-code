import type {
  OrchestrationV2ShellSnapshot,
  OrchestrationV2ThreadShell,
  PullRequestRef,
  PullRequestSummary,
  VcsRemoveWorktreeInput,
} from "@t3tools/contracts";
import {
  fileBasename,
  normalizeProjectPathForComparison,
  workspaceRelativeFilePath,
} from "@t3tools/shared/path";
import {
  legacyThreadPullRequestKey,
  threadPullRequestKeysEqual,
  threadPullRequestsOf,
  visibleThreadPullRequests,
} from "@t3tools/shared/threadPullRequests";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { type Atom, AtomRegistry } from "effect/reactivity";

import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "./runtime.ts";

/** Uses the active shell to check that the archive landed and no other agent needs the checkout. */
export async function offerArchivedWorktreeRemoval(input: {
  readonly thread: Pick<
    OrchestrationV2ThreadShell,
    "id" | "projectId" | "worktreePath" | "pullRequests" | "linkedPullRequest" | "branchPullRequest"
  >;
  readonly archiveSequence: number;
  readonly registry: AtomRegistry.AtomRegistry;
  readonly snapshotAtom: Atom.Atom<OrchestrationV2ShellSnapshot | null>;
  readonly canRemove: () => boolean;
  readonly readPullRequest: (
    ref: PullRequestRef,
  ) => Promise<AtomCommandResult<Pick<PullRequestSummary, "state">, unknown>>;
  readonly confirm: (copy: {
    readonly title: string;
    readonly worktreeName: string;
    readonly message: string;
  }) => Promise<boolean>;
  readonly remove: (input: VcsRemoveWorktreeInput) => Promise<AtomCommandResult<void, unknown>>;
}): Promise<void> {
  const { thread, registry, snapshotAtom } = input;
  const path = thread.worktreePath;
  if (path === null || !input.canRemove()) return;

  const links = visibleThreadPullRequests(threadPullRequestsOf(thread));
  const branch = thread.branchPullRequest;
  const branchRef =
    branch != null &&
    !links.some((link) => threadPullRequestKeysEqual(link, legacyThreadPullRequestKey(branch)))
      ? branch
      : null;
  const count = links.length + Number(branchRef !== null);
  if (
    count === 0 ||
    links.some(({ snapshot }) => snapshot !== null && snapshot.state !== "merged")
  ) {
    return;
  }

  const worktreeKey = normalizeProjectPathForComparison(path);
  const availableProjectRoot = (snapshot: OrchestrationV2ShellSnapshot | null) => {
    if (
      snapshot === null ||
      snapshot.snapshotSequence < input.archiveSequence ||
      snapshot.threads.some(
        (active) =>
          active.id === thread.id ||
          (active.worktreePath !== null &&
            normalizeProjectPathForComparison(active.worktreePath) === worktreeKey),
      ) ||
      snapshot.projects.some(
        (project) => workspaceRelativeFilePath(project.workspaceRoot, path) !== null,
      )
    ) {
      return null;
    }
    return (
      snapshot.projects.find((project) => project.id === thread.projectId)?.workspaceRoot ?? null
    );
  };

  const archiveObserved = await Effect.runPromise(
    AtomRegistry.toStream(registry, snapshotAtom).pipe(
      Stream.filter(
        (snapshot) => snapshot !== null && snapshot.snapshotSequence >= input.archiveSequence,
      ),
      Stream.runHead,
      Effect.timeoutOption("5 seconds"),
      Effect.map(Option.flatten),
    ),
  );
  if (Option.isNone(archiveObserved)) return;
  const cwd = availableProjectRoot(archiveObserved.value);
  if (cwd === null) return;

  const unresolved: PullRequestRef[] = links.flatMap(({ snapshot, host, repository, number }) =>
    snapshot === null ? [{ projectId: thread.projectId, host, repository, number }] : [],
  );
  if (branchRef !== null) {
    const { projectId, repository, number } = branchRef;
    unresolved.push({ projectId, repository, number });
  }
  for (const ref of unresolved) {
    const result = await input.readPullRequest(ref);
    if (result._tag !== "Success" || result.value.state !== "merged") return;
  }

  const reason =
    count === 1 ? "The linked pull request is merged." : "All linked pull requests are merged.";
  const canStillRemove = () =>
    input.canRemove() && availableProjectRoot(registry.get(snapshotAtom)) === cwd;
  if (!canStillRemove()) return;
  const confirmed = await input.confirm({
    title: "Delete worktree?",
    worktreeName: fileBasename(path),
    message: `${reason} The Git branch and thread history will be kept.`,
  });
  if (confirmed && canStillRemove()) {
    const result = await input.remove({ cwd, path });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      throw squashAtomCommandFailure(result);
    }
  }
}
