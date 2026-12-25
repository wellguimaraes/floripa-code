import { Link, useNavigate } from "@tanstack/react-router";
import { SettingsIcon } from "lucide-react";
import type { CSSProperties } from "react";

import { PullRequestGlyph } from "~/components/pullRequest/pullRequestIcons";

import { usePullRequestsSupported } from "../state/environments";
import { readPullRequestListPreferences } from "./pullRequest/pullRequestListPreferences";
import { SidebarUpdatePill } from "./sidebar/SidebarUpdatePill";
import { Button } from "./ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";

/** The update control paints with the sidebar's colours; in the bar it sits on the page. */
const UPDATE_CONTROL_COLORS = {
  "--contrast-sidebar-foreground": "var(--foreground)",
  "--sidebar-control-surface": "var(--accent)",
  "--sidebar-icon-color": "var(--contrast-muted-foreground)",
  "--sidebar-row-hover": "var(--accent)",
} as CSSProperties;

/**
 * The app's utility buttons at the right end of the Traditional workspace bar. They stand in
 * for the sidebar's utility row there; Settings comes last, where World mode keeps it too.
 */
export function WorkspaceUtilityActions() {
  const navigate = useNavigate();
  const pullRequestsSupported = usePullRequestsSupported();
  return (
    <div className="ml-auto flex shrink-0 items-center gap-1">
      <div className="flex" style={UPDATE_CONTROL_COLORS}>
        <SidebarUpdatePill popupSide="bottom" />
      </div>
      {pullRequestsSupported ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="ghost-muted"
                size="icon-sm"
                aria-label="Pull Requests"
                onClick={() =>
                  void navigate({ to: "/pull-requests", search: readPullRequestListPreferences() })
                }
              />
            }
          >
            <PullRequestGlyph.pullRequest />
          </TooltipTrigger>
          <TooltipPopup side="bottom">Pull Requests</TooltipPopup>
        </Tooltip>
      ) : null}
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              variant="ghost-muted"
              size="icon-sm"
              aria-label="Settings"
              // A link so the router preloads the settings chunks on hover.
              render={<Link to="/settings/general" />}
            />
          }
        >
          <SettingsIcon />
        </TooltipTrigger>
        <TooltipPopup side="bottom">Settings</TooltipPopup>
      </Tooltip>
    </div>
  );
}
