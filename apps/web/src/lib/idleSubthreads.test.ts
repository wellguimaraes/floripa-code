import { ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { idleSubthreads } from "./idleSubthreads";

type Thread = Parameters<typeof idleSubthreads>[0][number];

function thread(id: string, parent: string | null, overrides: Partial<Thread> = {}): Thread {
  return {
    id: ThreadId.make(id),
    archivedAt: null,
    lineage: {
      rootThreadId: ThreadId.make("root"),
      parentThreadId: parent === null ? null : ThreadId.make(parent),
      relationshipToParent: parent === null ? null : "subagent",
    },
    runtime: null,
    pendingBackgroundTasks: [],
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    ...overrides,
  };
}

const running = { runtime: { status: "running" } as Thread["runtime"] };

function idle(threads: ReadonlyArray<Thread>) {
  const { roots, count } = idleSubthreads(threads, ThreadId.make("root"));
  return { roots: roots.map(({ id }) => id as string), count };
}

describe("idleSubthreads", () => {
  it("counts nested idle subagents but archives them through their topmost idle one", () => {
    expect(idle([thread("root", null), thread("a", "root"), thread("a1", "a")])).toEqual({
      roots: ["a"],
      count: 2,
    });
  });

  it("keeps a subagent whose own subagent is working, and takes the idle ones beside it", () => {
    expect(idle([thread("a", "root"), thread("a1", "a", running), thread("a2", "a")])).toEqual({
      roots: ["a2"],
      count: 1,
    });
  });

  it("leaves out working, waiting, archived, and unrelated threads", () => {
    const fork = thread("fork", "root");
    expect(
      idle([
        thread("working", "root", running),
        thread("asking", "root", { hasPendingUserInput: true }),
        thread("approval", "root", { hasPendingApprovals: true }),
        thread("archived", "root", { archivedAt: "2026-01-01T00:00:00Z" }),
        { ...fork, lineage: { ...fork.lineage, relationshipToParent: "fork" } },
        thread("elsewhere", "other"),
      ]),
    ).toEqual({ roots: [], count: 0 });
  });

  it("survives a lineage cycle", () => {
    expect(idle([thread("root", "a"), thread("a", "root")])).toEqual({ roots: ["a"], count: 1 });
  });
});
