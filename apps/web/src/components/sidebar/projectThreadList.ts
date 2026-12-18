import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { SidebarThreadSortOrder } from "@t3tools/contracts/settings";

import { sortThreads } from "../../lib/threadSort";
import type { SidebarThreadSummary } from "../../types";
import { getSidebarForkParentThreadId, sortPinnedThreadsForSidebar } from "../Sidebar.logic";

const SUBAGENT_LIMIT = 3;

export interface ProjectThreadRow {
  readonly thread: SidebarThreadSummary;
  readonly key: string;
  parent?: ProjectThreadRow;
  /** At each indent, whether the vertical line continues to another sibling. */
  lines: readonly { parentKey: string; continues: boolean }[];
}

interface SubagentToggle {
  parentKey: string;
  title: string;
  expanded: boolean;
  hidden: SidebarThreadSummary[];
  lines: ProjectThreadRow["lines"];
}

function nestThreads(rows: ProjectThreadRow[], groups: Map<ProjectThreadRow, ProjectThreadRow[]>) {
  const byKey = new Map(rows.map((row) => [row.key, row]));
  const children = new Map<ProjectThreadRow, ProjectThreadRow[]>();
  const roots: ProjectThreadRow[] = [];
  for (const row of rows) {
    const { thread } = row;
    // A pinned child becomes a project root until unpinned. Its own children still follow it.
    if (thread.pinnedAt != null) {
      roots.push(row);
      continue;
    }
    const parentId = getSidebarForkParentThreadId(thread) ?? thread.lineage.parentThreadId;
    const parent =
      parentId && byKey.get(scopedThreadKey(scopeThreadRef(thread.environmentId, parentId)));
    if (!parent || parent.thread.projectId !== thread.projectId) {
      roots.push(row);
      continue;
    }
    const siblings = children.get(parent);
    if (siblings) siblings.push(row);
    else children.set(parent, [row]);
  }

  const ordered: ProjectThreadRow[] = [];
  const stack = roots.toReversed();
  while (stack.length > 0) {
    const row = stack.pop()!;
    ordered.push(row);
    byKey.delete(row.key);
    const nested = children.get(row);
    if (!nested) continue;
    if (nested.length > SUBAGENT_LIMIT) {
      const agents = nested.filter(
        (child) => child.thread.lineage.relationshipToParent === "subagent",
      );
      if (agents.length > SUBAGENT_LIMIT) groups.set(row, agents);
    }
    for (let i = nested.length - 1; i >= 0; i--) {
      const child = nested[i]!;
      child.parent = row;
      stack.push(child);
    }
  }
  // A malformed cycle has no root. Keep those threads reachable as ordinary rows.
  return ordered.concat([...byKey.values()]);
}

/** Navigation and range selection follow the same order as the project list. */
export function projectThreadList(input: {
  threads: readonly SidebarThreadSummary[];
  sortOrder: SidebarThreadSortOrder;
  traditional: boolean;
  projectExpanded: boolean;
  previewCount: number;
  listExpanded: boolean;
  activeKey: string | null;
  expandedSubagents?: ReadonlySet<string> | undefined;
}) {
  const pinned: SidebarThreadSummary[] = [];
  const unpinned: SidebarThreadSummary[] = [];
  for (const thread of input.threads) {
    if (thread.archivedAt !== null) continue;
    if (thread.pinnedAt != null) pinned.push(thread);
    else unpinned.push(thread);
  }
  const sorted = sortPinnedThreadsForSidebar(pinned).concat(sortThreads(unpinned, input.sortOrder));
  const rows: ProjectThreadRow[] = sorted.map((thread) => ({
    thread,
    key: scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
    lines: [],
  }));
  const groups = new Map<ProjectThreadRow, ProjectThreadRow[]>();
  const ordered = input.traditional ? nestThreads(rows, groups) : rows;
  const renderedThreads: ProjectThreadRow[] = [];
  const hiddenThreads: ProjectThreadRow[] = [];
  const selected = new Set<ProjectThreadRow>();
  if (input.activeKey && (!input.projectExpanded || input.traditional)) {
    let row = ordered.find((item) => item.key === input.activeKey);
    while (row) {
      selected.add(row);
      row = input.projectExpanded ? row.parent : undefined;
    }
  }

  const rendered = new Set<ProjectThreadRow>();
  const toggles = new Map<ProjectThreadRow, SubagentToggle>();
  const folded = new Map<ProjectThreadRow, SubagentToggle>();
  const lastChild = new Map<ProjectThreadRow, ProjectThreadRow>();
  let hasOverflowingThreads = false;
  let projectIndex = 0;
  for (const row of ordered) {
    // A folded branch includes all its descendants, including any forks.
    const hiddenBy = folded.get(row) ?? (row.parent && folded.get(row.parent));
    if (hiddenBy) {
      folded.set(row, hiddenBy);
      hiddenBy.hidden.push(row.thread);
      continue;
    }

    // Attached subagents share their parent's project slot. Expanding them must
    // neither evict other threads nor depend on the project's Show more button.
    const inPreview =
      row.parent && row.thread.lineage.relationshipToParent === "subagent"
        ? rendered.has(row.parent)
        : projectIndex++ < input.previewCount || row.thread.pinnedAt != null;
    if (!inPreview && !selected.has(row)) hasOverflowingThreads = true;
    if (!(input.projectExpanded && (input.listExpanded || inPreview)) && !selected.has(row)) {
      hiddenThreads.push(row);
      continue;
    }
    renderedThreads.push(row);
    rendered.add(row);
    if (row.parent && input.projectExpanded) lastChild.set(row.parent, row);

    const agents = groups.get(row);
    if (!agents || !input.projectExpanded) continue;
    const toggle: SubagentToggle = {
      parentKey: row.key,
      title: row.thread.title,
      expanded: input.expandedSubagents?.has(row.key) ?? false,
      hidden: [],
      lines: [],
    };
    toggles.set(row, toggle);
    if (toggle.expanded) continue;
    // Reserve a slot for the open thread (or its ancestor) when it falls below the cut.
    const keepActive = agents.some(
      (agent, index) => index >= SUBAGENT_LIMIT && selected.has(agent),
    );
    for (let i = SUBAGENT_LIMIT - Number(keepActive); i < agents.length; i++) {
      const agent = agents[i]!;
      if (!selected.has(agent)) folded.set(agent, toggle);
    }
  }

  // A toggle is the final child of its parent, after any nested groups.
  const items: (ProjectThreadRow | SubagentToggle)[] = [];
  for (const row of renderedThreads) {
    if (row.parent && input.projectExpanded) {
      row.lines = [
        ...row.parent.lines.slice(-2),
        {
          parentKey: row.parent.key,
          continues: toggles.has(row.parent) || lastChild.get(row.parent) !== row,
        },
      ];
    }
    items.push(row);
    if (lastChild.has(row)) continue;
    let child = row;
    while (child.parent && lastChild.get(child.parent) === child) {
      const toggle = toggles.get(child.parent);
      if (toggle) {
        toggle.lines = [
          ...child.parent.lines.slice(-2),
          { parentKey: child.parent.key, continues: false },
        ];
        items.push(toggle);
      }
      child = child.parent;
    }
  }
  return {
    threadCount: ordered.length,
    orderedProjectThreadKeys: renderedThreads.map((row) => row.key),
    renderedThreads,
    items,
    hiddenThreads,
    hasOverflowingThreads,
  };
}
