import { Outlet } from "@tanstack/react-router";

import { isElectron } from "../env";
import { ThreadRouteView } from "./ThreadRouteView";
import { ViewModeButton } from "./ViewModeButton";
import { WorkspacePageHeader } from "./WorkspacePageHeader";
import { WorkspaceUtilityActions } from "./WorkspaceUtilityActions";
import { useWorkspaceRoute } from "./world/worldRoute";
import { WorldUsageBar } from "./world/WorldUsageBar";

/** Both thread routes share one ChatView across draft promotion and window resizes. */
export function ThreadWorkspace() {
  const { viewMode, target } = useWorkspaceRoute();
  // The app shell's WorldHost owns the floating chat.
  if (viewMode === "world") return null;

  const traditional = viewMode === "traditional";
  return (
    <div
      className={
        traditional
          ? "flex min-h-0 min-w-0 flex-1 flex-col [--workspace-controls-top:var(--workspace-topbar-height)]"
          : "contents"
      }
    >
      {traditional ? (
        <WorkspacePageHeader electron={isElectron} className="border-b bg-background">
          <ViewModeButton to="world" />
          <WorldUsageBar placement="workspace" />
          <WorkspaceUtilityActions />
        </WorkspacePageHeader>
      ) : null}
      {target ? <ThreadRouteView target={target} /> : <Outlet />}
    </div>
  );
}
