import {
  ThreadId,
  type OrchestrationV2ShellSnapshot,
  type PullRequestState,
  type ThreadPullRequestLink,
} from "@t3tools/contracts";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

import { offerArchivedWorktreeRemoval } from "./archiveWorktree.ts";
import { v2Project, v2ShellSnapshot, v2ThreadShell } from "./orchestrationV2TestFixtures.ts";

function pullRequest(number: number, state: PullRequestState): ThreadPullRequestLink {
  return {
    host: "github.com",
    repository: "owner/repo",
    number,
    url: `https://github.com/owner/repo/pull/${number}`,
    source: "manual",
    linkedAt: "2026-06-20T00:00:00.000Z",
    stack: null,
    snapshot: {
      state,
      title: "Change",
      headBranch: "feature",
      baseBranch: "main",
      isDraft: false,
      updatedAt: null,
      syncedAt: "2026-06-20T00:00:00.000Z",
    },
  };
}

const worktree = { ...v2ThreadShell, worktreePath: "/worktrees/feature" };
const archived: OrchestrationV2ShellSnapshot = {
  ...v2ShellSnapshot,
  snapshotSequence: 1,
  threads: [],
};

function setup(pullRequests: ReadonlyArray<ThreadPullRequestLink> = [pullRequest(1, "merged")]) {
  const snapshotAtom = Atom.make(archived).pipe(Atom.keepAlive);
  const registry = AtomRegistry.make();
  const options: Parameters<typeof offerArchivedWorktreeRemoval>[0] = {
    thread: { ...worktree, pullRequests },
    archiveSequence: archived.snapshotSequence,
    registry,
    snapshotAtom,
    canRemove: () => true,
    readPullRequest: async () => AsyncResult.success({ state: "merged" }),
    confirm: async () => true,
    remove: async () => AsyncResult.success(undefined),
  };
  const confirm = vi.spyOn(options, "confirm");
  const remove = vi.spyOn(options, "remove");
  return { options, confirm, remove, registry, snapshotAtom };
}

describe("worktree cleanup after archive", () => {
  it("waits for the archive and removes the worktree with Git's normal checks after confirmation", async () => {
    const { options, confirm, remove, registry, snapshotAtom } = setup([
      pullRequest(1, "merged"),
      pullRequest(2, "merged"),
    ]);
    registry.set(snapshotAtom, { ...v2ShellSnapshot, threads: [worktree] });
    const cleanup = offerArchivedWorktreeRemoval(options);
    expect(confirm).not.toHaveBeenCalled();
    registry.set(snapshotAtom, archived);
    await cleanup;
    expect(confirm).toHaveBeenCalledWith({
      title: "Delete worktree?",
      worktreeName: "feature",
      message:
        "All linked pull requests are merged. The Git branch and thread history will be kept.",
    });
    expect(remove).toHaveBeenCalledExactlyOnceWith({
      cwd: v2Project.workspaceRoot,
      path: worktree.worktreePath,
    });
  });

  it.each([
    { links: [], reason: "no pull requests are linked" },
    { links: [pullRequest(1, "merged"), pullRequest(2, "open")], reason: "one is still open" },
    { links: [pullRequest(1, "closed")], reason: "a pull request was closed without merging" },
  ])("keeps the checkout when $reason", async ({ links }) => {
    const { options, confirm, remove } = setup(links);
    await offerArchivedWorktreeRemoval(options);
    expect(confirm).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });

  it("looks up merge status for older servers that only provide a single link", async () => {
    const { options, confirm } = setup([]);
    const { number, url, repository } = pullRequest(1, "merged");
    const readPullRequest = vi.fn(options.readPullRequest);
    await offerArchivedWorktreeRemoval({
      ...options,
      thread: {
        ...options.thread,
        linkedPullRequest: { number, url, repository, projectId: v2Project.id },
        pullRequests: undefined,
      },
      readPullRequest,
    });
    expect(readPullRequest).toHaveBeenCalledWith({
      host: "github.com",
      repository,
      number,
      projectId: v2Project.id,
    });
    expect(confirm).toHaveBeenCalledOnce();
  });

  it("keeps the checkout when its branch has another pull request that is open", async () => {
    const { options, confirm } = setup();
    const { number, url, repository } = pullRequest(2, "open");
    await offerArchivedWorktreeRemoval({
      ...options,
      thread: {
        ...options.thread,
        branchPullRequest: { number, url, repository, projectId: v2Project.id },
      },
      readPullRequest: async () => AsyncResult.success({ state: "open" }),
    });
    expect(confirm).not.toHaveBeenCalled();
  });

  it("keeps the worktree when the user declines", async () => {
    const { options, confirm, remove } = setup();
    confirm.mockResolvedValue(false);
    await offerArchivedWorktreeRemoval(options);
    expect(remove).not.toHaveBeenCalled();
  });

  it("keeps the worktree if another agent starts using it during confirmation", async () => {
    const { options, confirm, remove, registry, snapshotAtom } = setup();
    confirm.mockImplementation(async () => {
      registry.set(snapshotAtom, {
        ...archived,
        threads: [{ ...worktree, id: ThreadId.make("other-agent") }],
      });
      return true;
    });
    await offerArchivedWorktreeRemoval(options);
    expect(remove).not.toHaveBeenCalled();
  });

  it("skips the prompt while another agent uses the worktree", async () => {
    const { options, confirm, registry, snapshotAtom } = setup();
    registry.set(snapshotAtom, {
      ...archived,
      threads: [{ ...worktree, id: ThreadId.make("other-agent") }],
    });
    await offerArchivedWorktreeRemoval(options);
    expect(confirm).not.toHaveBeenCalled();
  });
});
