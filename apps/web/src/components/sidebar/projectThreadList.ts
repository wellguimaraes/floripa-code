import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { SidebarThreadSortOrder } from "@t3tools/contracts/settings";

import { sortThreads } from "../../lib/threadSort";
import type { SidebarThreadSummary } from "../../types";
import { getSidebarForkParentThreadId } from "../Sidebar.logic";

export interface ProjectThreadRow {
  readonly thread: SidebarThreadSummary;
  readonly key: string;
  parent?: ProjectThreadRow;
  /** At each indent, whether the vertical line continues to another sibling. */
  lines: readonly { parentKey: string; continues: boolean }[];
}

function nestThreads(rows: ProjectThreadRow[]) {
  const byKey = new Map(rows.map((row) => [row.key, row]));
  const children = new Map<ProjectThreadRow, ProjectThreadRow[]>();
  const roots: ProjectThreadRow[] = [];
  for (const row of rows) {
    const { thread } = row;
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
}) {
  const sorted = sortThreads(
    input.threads.filter((t) => t.archivedAt === null),
    input.sortOrder,
  );
  const rows: ProjectThreadRow[] = sorted.map((thread) => ({
    thread,
    key: scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
    lines: [],
  }));
  const ordered = input.traditional ? nestThreads(rows) : rows;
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

  const lastChild = new Map<ProjectThreadRow, ProjectThreadRow>();
  for (const [index, row] of ordered.entries()) {
    const visible = input.projectExpanded && (input.listExpanded || index < input.previewCount);
    if (!visible && !selected.has(row)) {
      hiddenThreads.push(row);
      continue;
    }
    renderedThreads.push(row);
    if (row.parent && input.projectExpanded) lastChild.set(row.parent, row);
  }
  // End each connector at its last visible child, even in a shortened list.
  for (const row of renderedThreads) {
    if (row.parent && input.projectExpanded) {
      row.lines = [
        ...row.parent.lines.slice(-2),
        { parentKey: row.parent.key, continues: lastChild.get(row.parent) !== row },
      ];
    }
  }
  return {
    orderedProjectThreadKeys: ordered.map((row) => row.key),
    renderedThreads,
    hiddenThreads,
    hasOverflowingThreads: input.listExpanded
      ? ordered.length > input.previewCount
      : hiddenThreads.length > 0,
  };
}
