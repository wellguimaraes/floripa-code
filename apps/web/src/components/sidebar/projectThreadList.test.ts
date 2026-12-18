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
  it.each([true, false])(
    "keeps saved pin order ahead of newer threads (traditional: %s)",
    (traditional) => {
      const first = { ...root, id: ThreadId.make("a"), pinnedAt: root.createdAt, pinOrderKey: "b" };
      const second = {
        ...root,
        id: ThreadId.make("b"),
        pinnedAt: root.createdAt,
        pinOrderKey: "m",
      };
      const threads = [
        { ...root, createdAt: "2099-01-01T00:00:00.000Z" },
        second,
        { ...first, id: ThreadId.make("archived"), archivedAt: root.createdAt },
        first,
      ];
      const result = projectThreadList({ ...base, traditional, threads, previewCount: 1 });
      expect(result.renderedThreads.map((row) => row.thread.id)).toEqual(["a", "b"]);
      expect(result.hiddenThreads.map((row) => row.thread.id)).toEqual(["root"]);
      expect(result.hasOverflowingThreads).toBe(true);
      const expanded = projectThreadList({ ...base, traditional, threads, listExpanded: true });
      expect(expanded.renderedThreads.map((row) => row.thread.id)).toEqual(["a", "b", "root"]);
      expect(expanded.orderedProjectThreadKeys).toEqual(
        expanded.renderedThreads.map((row) => row.key),
      );
      expect(
        projectThreadList({ ...base, traditional, threads, projectExpanded: false })
          .renderedThreads,
      ).toEqual([]);
    },
  );

  it("moves a pinned fork and its children together, then restores the original hierarchy on unpin", () => {
    const pinned = { ...fork, pinnedAt: root.createdAt };
    const threads = [root, pinned, nested, sibling];
    const result = projectThreadList({ ...base, threads });
    expect(result.renderedThreads.map((row) => [row.thread.id, row.lines.length])).toEqual([
      ["fork", 0],
      ["nested", 1],
      ["root", 0],
      ["agent", 1],
    ]);
    const unpinned = projectThreadList({
      ...base,
      threads: [root, { ...pinned, pinnedAt: null }, nested, sibling],
    });
    expect(unpinned.renderedThreads.map((row) => [row.thread.id, row.lines.length])).toEqual([
      ["root", 0],
      ["fork", 1],
      ["nested", 2],
      ["agent", 1],
    ]);
  });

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
    const input = {
      ...base,
      threads: [root, fork, nested, child("agent", root, "fork")],
      previewCount: 1,
      activeKey: "environment-test:nested",
    };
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

describe("subagent groups", () => {
  const agents = ["d", "c", "b", "a"].map((id) => child(id));
  const input = { ...base, threads: [root, ...agents] };
  const groupKey = "environment-test:root";
  const expandedSubagents = new Set([groupKey]);
  const labels = (list: ReturnType<typeof projectThreadList>) =>
    list.items.map((item) => ("thread" in item ? item.thread.id : item.expanded ? "less" : "more"));

  it("shows a toggle only above three direct subagents and ends the tree at the toggle", () => {
    const three = projectThreadList({ ...input, threads: [root, ...agents.slice(0, 3)] });
    expect(labels(three)).toEqual(["root", "d", "c", "b"]);
    expect(three.items.at(-1)?.lines.at(-1)?.continues).toBe(false);
    const folded = projectThreadList(input);
    expect(labels(folded)).toEqual(["root", "d", "c", "b", "more"]);
    expect(folded.items[3]?.lines.at(-1)?.continues).toBe(true);
    expect(folded.items.at(-1)).toMatchObject({
      parentKey: groupKey,
      hidden: [agents[3]],
      lines: [{ parentKey: groupKey, continues: false }],
    });
    expect(folded.hasOverflowingThreads).toBe(false);
    expect(folded.orderedProjectThreadKeys).toEqual(folded.renderedThreads.map((row) => row.key));
    expect(labels(projectThreadList({ ...input, expandedSubagents }))).toEqual([
      "root",
      "d",
      "c",
      "b",
      "a",
      "less",
    ]);
  });

  it("keeps controls independent from project previews and other parents", () => {
    const other = makeThreadFixture({ id: ThreadId.make("other") });
    const threads = [
      ...input.threads,
      other,
      ...["4", "3", "2", "1"].map((id) => child(id, other)),
    ];
    const preview = { ...base, threads, previewCount: 1 };
    const expanded = projectThreadList({ ...preview, expandedSubagents });
    expect(labels(expanded)).toEqual(["root", "d", "c", "b", "a", "less"]);
    expect(expanded.hasOverflowingThreads).toBe(true);
    expect(
      labels(projectThreadList({ ...preview, listExpanded: true, expandedSubagents })),
    ).toEqual(["root", "d", "c", "b", "a", "less", "other", "4", "3", "2", "more"]);
    expect(labels(projectThreadList({ ...preview, listExpanded: true }))).toEqual([
      "root",
      "d",
      "c",
      "b",
      "more",
      "other",
      "4",
      "3",
      "2",
      "more",
    ]);
  });

  it("folds descendants with their parent and reserves a slot for the active path", () => {
    const threads = [...input.threads, ...["4", "3", "2", "1"].map((id) => child(id, agents[3]))];
    expect(labels(projectThreadList({ ...base, threads }))).toEqual([
      "root",
      "d",
      "c",
      "b",
      "more",
    ]);
    const active = { ...base, threads, activeKey: "environment-test:1" };
    const list = projectThreadList(active);
    expect(labels(list)).toEqual(["root", "d", "c", "a", "4", "3", "1", "more", "more"]);
    expect(list.items.slice(-2).map((item) => item.lines.length)).toEqual([2, 1]);
    expect(labels(projectThreadList({ ...active, projectExpanded: false }))).toEqual(["1"]);
  });

  it("leaves forks, pinned children and the compact flat list outside the limit", () => {
    const threads = [root, fork, ...agents, { ...child("pinned"), pinnedAt: root.createdAt }];
    expect(labels(projectThreadList({ ...base, threads }))).toEqual([
      "pinned",
      "root",
      "fork",
      "d",
      "c",
      "b",
      "more",
    ]);
    expect(
      projectThreadList({ ...base, threads, traditional: false, listExpanded: true }).items,
    ).toHaveLength(threads.length);
  });
});
