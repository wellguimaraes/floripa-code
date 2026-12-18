import { ProviderInstanceId, RunId, type OrchestrationV2RunStatus } from "@t3tools/contracts";
import { act } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { makeThreadFixture } from "../../test-fixtures";
import { resolveThreadStatusPill } from "../Sidebar.logic";
import { projectThreadTimeColor, ThreadCompletion } from "./ProjectThreadStatus";

const runId = RunId.make("a");
const otherRunId = RunId.make("b");
const now = "2026-12-18T12:00:00.000Z";

function threadAt(status: OrchestrationV2RunStatus, id = runId) {
  const active = status === "running" || status === "starting" || status === "waiting";
  return makeThreadFixture({
    runtime: {
      providerInstanceId: ProviderInstanceId.make("codex"),
      providerName: "Codex",
      status,
      lastError: null,
      activeRunId: active ? id : null,
      updatedAt: now,
    },
    latestRun: {
      runId: id,
      status,
      requestedAt: now,
      startedAt: now,
      completedAt: active ? null : now,
      assistantMessageId: null,
    },
  });
}

let renderer: ReactTestRenderer | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});
afterEach(async () => {
  await act(() => renderer?.unmount());
  renderer = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("uses the status color until the thread returns to a neutral state", () => {
  vi.useFakeTimers({ now: Date.parse(now) });
  const running = threadAt("running");
  const color = (thread: ReturnType<typeof makeThreadFixture>) =>
    projectThreadTimeColor(resolveThreadStatusPill({ thread }), now);
  expect(color(running)).toContain("text-sky-");
  expect(color({ ...running, hasPendingUserInput: true })).toBe("text-sidebar-question");
  expect(color({ ...running, hasPendingApprovals: true })).toBe("text-sidebar-question");
  expect(color(threadAt("failed"))).toBe("text-error");

  const done = threadAt("completed");
  vi.advanceTimersByTime(2 * 3_600_000);
  expect(color({ ...done, lastVisitedAt: "2026-12-18T11:00:00.000Z" })).toContain("text-emerald-");
  expect(color({ ...done, lastVisitedAt: now })).toBe("text-error-foreground");
});

it("ages neutral times from green through amber and red to gray", () => {
  vi.useFakeTimers({ now: Date.parse(now) });
  const color = () => projectThreadTimeColor(null, now);
  expect(color()).toBe("text-success-foreground");
  vi.advanceTimersByTime(15 * 60_000);
  expect(color()).toBe("text-warning-foreground");
  vi.advanceTimersByTime(3_600_000);
  expect(color()).toBe("text-error-foreground");
  vi.advanceTimersByTime(12 * 3_600_000);
  expect(color()).toBe("text-secondary-label");
});

async function show(thread: ReturnType<typeof makeThreadFixture>) {
  await act(() => {
    const overlay = (
      <ThreadCompletion thread={thread} status={resolveThreadStatusPill({ thread })} />
    );
    if (renderer) renderer.update(overlay);
    else renderer = create(overlay);
  });
  return renderer!.toJSON() !== null;
}

it("celebrates only live successful finishes and clears the overlay after the animation", async () => {
  expect(await show(threadAt("completed"))).toBe(false);
  expect(await show(threadAt("starting", otherRunId))).toBe(false);
  expect(await show(threadAt("running", otherRunId))).toBe(false);
  expect(await show(threadAt("waiting", otherRunId))).toBe(false);
  const done = threadAt("completed", otherRunId);
  expect(await show({ ...done, lastVisitedAt: "2026-12-18T11:00:00.000Z" })).toBe(true);
  expect(await show({ ...done, lastVisitedAt: now })).toBe(true);
  const overlay = renderer!.root.findByType("span");
  await act(() => overlay.props.onAnimationEnd({ target: overlay, currentTarget: overlay }));
  expect(await show(done)).toBe(false);
});

it.each(["failed", "cancelled", "interrupted", "rolled_back"] as const)(
  "skips the completion animation for a %s run",
  async (status) => {
    await show(threadAt("running"));
    expect(await show(threadAt(status))).toBe(false);
  },
);

it("does not celebrate a different run or leave the overlay on a new request", async () => {
  await show(threadAt("running"));
  expect(await show(threadAt("completed", otherRunId))).toBe(false);
  await show(threadAt("running", otherRunId));
  expect(await show(threadAt("completed", otherRunId))).toBe(true);
  expect(await show({ ...threadAt("running"), hasPendingUserInput: true })).toBe(false);
  expect(await show(threadAt("running"))).toBe(false);
  expect(await show(threadAt("completed"))).toBe(true);
  expect(await show(threadAt("starting", otherRunId))).toBe(false);
});
