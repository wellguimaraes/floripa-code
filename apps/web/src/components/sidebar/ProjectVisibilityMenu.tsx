import { EyeIcon, EyeOffIcon } from "lucide-react";
import { memo } from "react";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { useThreadSelectionStore } from "../../threadSelectionStore";
import { useUiStateStore } from "../../uiStateStore";
import { Button } from "../ui/button";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export const ProjectVisibilityMenu = memo(function ProjectVisibilityMenu({
  projects,
  visibleProjects,
}: {
  projects: readonly SidebarProjectSnapshot[];
  visibleProjects: readonly SidebarProjectSnapshot[];
}) {
  const setVisible = useUiStateStore((state) => state.setSidebarProjectsVisible);
  const hasHidden = visibleProjects.length < projects.length;
  const VisibilityIcon = hasHidden ? EyeOffIcon : EyeIcon;
  const visibleKeys = new Set(visibleProjects.map((project) => project.projectKey));

  return (
    <Menu>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              render={
                <Button size="icon-xs" variant="ghost-muted" aria-label="Project visibility" />
              }
            />
          }
        >
          <VisibilityIcon className="size-3.5" />
        </TooltipTrigger>
        <TooltipPopup side="right">Project visibility</TooltipPopup>
      </Tooltip>
      <MenuPopup align="end" side="bottom">
        <MenuGroup>
          <MenuGroupLabel>Visible projects</MenuGroupLabel>
          {projects.map((project) => (
            <MenuCheckboxItem
              key={project.projectKey}
              checked={visibleKeys.has(project.projectKey)}
              closeOnClick={false}
              onCheckedChange={(visible) => {
                if (!visible) useThreadSelectionStore.getState().clearSelection();
                setVisible([project.projectKey], visible);
              }}
            >
              <span className="block max-w-64 truncate">{project.displayName}</span>
            </MenuCheckboxItem>
          ))}
        </MenuGroup>
        {hasHidden && (
          <>
            <MenuSeparator />
            <MenuItem
              onClick={() =>
                setVisible(
                  projects.map((p) => p.projectKey),
                  true,
                )
              }
            >
              Show all projects
            </MenuItem>
          </>
        )}
      </MenuPopup>
    </Menu>
  );
});
