import { Outlet } from "@tanstack/react-router";

import { ThreadRouteView } from "./ThreadRouteView";
import { ViewModeButton } from "./ViewModeButton";
import { useWorkspaceRoute } from "./world/worldRoute";
import { WorldUsageBar } from "./world/WorldUsageBar";

/** Both thread routes share one ChatView across draft promotion and window resizes. */
export function ThreadWorkspace() {
  const { viewMode, target } = useWorkspaceRoute();
  // The app shell's WorldHost owns the floating chat.
  if (viewMode === "world") return null;

  const traditional = viewMode === "traditional";
  return (
    <div className={traditional ? "flex min-h-0 min-w-0 flex-1 flex-col" : "contents"}>
      {target ? <ThreadRouteView target={target} /> : <Outlet />}
      {traditional ? (
        <footer className="flex shrink-0 items-center gap-2 border-t bg-background px-3 py-1.5">
          <ViewModeButton to="world" />
          <WorldUsageBar placement="footer" />
        </footer>
      ) : null}
    </div>
  );
}
