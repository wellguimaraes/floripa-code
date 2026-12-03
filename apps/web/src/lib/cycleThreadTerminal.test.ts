import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { beforeEach, expect, it } from "vite-plus/test";

import { selectThreadRightPanelState, useRightPanelStore } from "../rightPanelStore";
import { cycleThreadTerminal } from "./cycleThreadTerminal";

const ref = scopeThreadRef(EnvironmentId.make("local"), ThreadId.make("cycle"));

beforeEach(() => {
  useRightPanelStore.setState({
    byPanelKey: {},
    threadPanelVisibilityByThreadKey: {},
    userActionRevisionByPanelKey: {},
    closeRevisionByPanelKey: {},
  });
});

const activeTerminal = () => {
  const state = selectThreadRightPanelState(useRightPanelStore.getState().byPanelKey, ref);
  return state.surfaces.find((surface) => surface.id === state.activeSurfaceId);
};

it("cycles panel terminal tabs and split panes in display order and wraps both ways", () => {
  const panels = useRightPanelStore.getState();
  panels.openTerminal(ref, "a");
  const firstSurfaceId = selectThreadRightPanelState(
    useRightPanelStore.getState().byPanelKey,
    ref,
  ).activeSurfaceId!;
  panels.splitTerminal(ref, firstSurfaceId, "b");
  panels.openFile(ref, "notes.md");
  // A file tab is active: the key keeps its other meaning.
  expect(cycleThreadTerminal(ref, "next")).toBe(false);
  panels.openTerminal(ref, "c");
  for (const [direction, expected] of [
    ["next", "a"],
    ["next", "b"],
    ["next", "c"],
    ["previous", "b"],
    ["previous", "a"],
    ["previous", "c"],
  ] as const) {
    expect(cycleThreadTerminal(ref, direction)).toBe(true);
    expect(activeTerminal()).toMatchObject({ kind: "terminal", activeTerminalId: expected });
  }
  const otherRef = scopeThreadRef(EnvironmentId.make("remote"), ref.threadId);
  expect(cycleThreadTerminal(otherRef, "next")).toBe(false);
  panels.close(ref);
  expect(cycleThreadTerminal(ref, "next")).toBe(false);
});
