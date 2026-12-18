import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useMatch, useParams } from "@tanstack/react-router";

import { useIsMobile } from "../../hooks/useMediaQuery";
import { resolveThreadRouteTarget, type ThreadRouteTarget } from "../../threadRoutes";
import { useWorldModeStore } from "./worldModeStore";

/** Only the landing page, drafts and threads offer a choice of layout on wide screens. */
export function useWorkspaceRoute() {
  const target = useParams({
    strict: false,
    select: (params) => resolveThreadRouteTarget(params),
  });
  // Read the landing match, not the location: the location changes before the
  // matches do, and rendering the landing Outlet for that one render starts a
  // draft that replaces the thread being opened.
  const onLanding = useMatch({ from: "/_chat/", shouldThrow: false, select: () => true }) ?? false;
  const preferredMode = useWorldModeStore((state) => state.mode);
  const mode = useIsMobile() ? null : preferredMode;
  return {
    viewMode: target || onLanding ? mode : null,
    worldEnabled: mode === "world",
    traditionalEnabled: mode === "traditional",
    target,
  };
}

/** Tells two route targets apart without comparing objects. */
export function threadRouteTargetKey(target: ThreadRouteTarget | null): string | null {
  if (target === null) return null;
  return target.kind === "server"
    ? scopedThreadKey(target.threadRef)
    : `draft:${String(target.draftId)}`;
}
