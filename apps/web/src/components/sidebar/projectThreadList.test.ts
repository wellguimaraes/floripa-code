import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadFixture } from "../../test-fixtures";
import { projectThreadList } from "./projectThreadList";

const root = makeThreadFixture({ id: ThreadId.make("root") });
function child(id: string, parent = root, kind: "fork" | "subagent" = "subagent") {
  return makeThreadFixture({
    id: ThreadId.make(id),
    lineage: { rootThreadId: root.id, parentThreadId: parent.id, relationshipToParent: kind },
  });
}

const fork = child("fork", root, "fork");
const nested = child("nested", fork);
const sibling = child("agent");
const base = {
  threads: [sibling, nested, root, fork],
  sortOrder: "created_at",
  traditional: true,
  projectExpanded: true,
  previewCount: 6,
  listExpanded: false,
  activeKey: null,
} as const;

describe("projectThreadList", () => {
  it("keeps forks and agents beneath their parents in shortcut order", () => {
    const { renderedThreads, orderedProjectThreadKeys } = projectThreadList(base);
    expect(
      renderedThreads.map(({ thread, lines }) => [thread.id, lines.map((line) => line.continues)]),
    ).toEqual([
      ["root", []],
      ["fork", [true]],
      ["nested", [true, false]],
      ["agent", [false]],
    ]);
    expect(orderedProjectThreadKeys).toEqual(renderedThreads.map((row) => row.key));
  });

  it("keeps the active path visible and ends connectors at the preview boundary", () => {
    const input = { ...base, previewCount: 1, activeKey: "environment-test:nested" };
    const preview = projectThreadList(input);
    expect(
      preview.renderedThreads.map(({ thread, lines }) => [
        thread.id,
        lines.map((line) => line.continues),
      ]),
    ).toEqual([
      ["root", []],
      ["fork", [false]],
      ["nested", [false, false]],
    ]);
    expect(preview.hiddenThreads.map((row) => row.thread.id)).toEqual(["agent"]);
    const collapsed = projectThreadList({ ...input, projectExpanded: false });
    expect(
      collapsed.renderedThreads.map(({ thread, lines }) => [
        thread.id,
        lines.map((line) => line.continues),
      ]),
    ).toEqual([["nested", []]]);
    expect(projectThreadList({ ...input, listExpanded: true }).renderedThreads).toHaveLength(4);
  });

  it("keeps orphans at the top level when the parent is archived or in another checkout or environment", () => {
    const threads = [
      { ...root, archivedAt: root.createdAt },
      { ...root, environmentId: EnvironmentId.make("remote") },
      { ...fork, projectId: ProjectId.make("other") },
      sibling,
      nested,
    ];
    const result = projectThreadList({ ...base, threads });
    expect(result.renderedThreads).toHaveLength(4);
    expect(result.renderedThreads.every((row) => row.lines.length === 0)).toBe(true);
  });

  it("keeps cyclic lineage reachable without visiting a thread twice", () => {
    const rows = projectThreadList({ ...base, threads: [child("root", fork), fork] });
    expect(rows.renderedThreads.map((row) => row.thread.id)).toEqual(["root", "fork"]);
  });

  it("preserves the compact legacy list's flat sort order", () => {
    const rows = projectThreadList({ ...base, traditional: false });
    expect(rows.renderedThreads.map((row) => row.thread.id)).toEqual([
      "root",
      "nested",
      "fork",
      "agent",
    ]);
  });
});
