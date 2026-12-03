import type { ScopedThreadRef } from "@t3tools/contracts";

import { selectThreadRightPanelState, useRightPanelStore } from "../rightPanelStore";

/**
 * Moves to the next or previous terminal in the thread's right panel, through
 * tabs and split panes in display order, wrapping at either end. The terminal
 * it lands on takes focus as the active pane. False when no panel terminal is
 * active, so the key keeps its other meaning.
 */
export function cycleThreadTerminal(
  threadRef: ScopedThreadRef,
  direction: "previous" | "next",
): boolean {
  const panels = useRightPanelStore.getState();
  const panelState = selectThreadRightPanelState(panels.byPanelKey, threadRef);
  if (!panelState.isOpen) return false;
  const activeSurface = panelState.surfaces.find(
    (surface) => surface.id === panelState.activeSurfaceId,
  );
  if (activeSurface?.kind !== "terminal") return false;
  const terminalIds = panelState.surfaces.flatMap((surface) =>
    surface.kind === "terminal" ? surface.terminalIds : [],
  );
  const index = terminalIds.indexOf(activeSurface.activeTerminalId);
  if (index === -1) return false;
  const offset = direction === "next" ? 1 : -1;
  const terminalId = terminalIds[(index + offset + terminalIds.length) % terminalIds.length];
  if (terminalId === undefined) return false;
  const surface = panelState.surfaces.find(
    (candidate) => candidate.kind === "terminal" && candidate.terminalIds.includes(terminalId),
  );
  if (!surface) return false;
  panels.activateTerminal(threadRef, surface.id, terminalId);
  panels.activateSurface(threadRef, surface.id);
  return true;
}
