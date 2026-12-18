import { fileBasename } from "@t3tools/shared/path";
import { getProjectOrderKey } from "../../logicalProject";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import type { Project } from "../../types";
import { legacyProjectCwdPreferenceKey } from "../../uiStateStore";
import { orderItemsByPreferredIds } from "../Sidebar.logic";

export function orderSidebarProjects(
  projects: readonly Project[],
  projectOrder: readonly string[],
  traditional: boolean,
) {
  // Give unranked projects a stable place after saved entries, even across reconnects.
  const items = traditional
    ? projects.toSorted(
        (a, b) =>
          a.createdAt.localeCompare(b.createdAt) ||
          getProjectOrderKey(a).localeCompare(getProjectOrderKey(b)),
      )
    : projects;
  return orderItemsByPreferredIds({
    items,
    preferredIds: projectOrder,
    getId: getProjectOrderKey,
    getPreferenceIds: (project) => [
      getProjectOrderKey(project),
      legacyProjectCwdPreferenceKey(project.workspaceRoot),
    ],
  });
}

export function sidebarProjectVisibility(
  projects: readonly SidebarProjectSnapshot[],
  hiddenKeys: readonly string[],
  traditional: boolean,
) {
  if (!traditional) return { availableProjects: projects, visibleProjects: projects };

  const availableProjects = projects
    .filter((project) => !project.archived)
    .map((project) => {
      const displayName = fileBasename(project.displayName);
      return displayName === project.displayName ? project : { ...project, displayName };
    });
  const hidden = new Set(hiddenKeys);
  const visibleProjects = hidden.size
    ? availableProjects.filter((project) => !hidden.has(project.projectKey))
    : availableProjects;
  return { availableProjects, visibleProjects };
}
