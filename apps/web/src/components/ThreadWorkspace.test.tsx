import { act } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { ThreadRouteTarget } from "../threadRoutes";
import { ThreadRouteView } from "./ThreadRouteView";
import { ThreadWorkspace } from "./ThreadWorkspace";
import { WorldHost } from "./world/WorldHost";
import { useWorldModeStore } from "./world/worldModeStore";

const route = vi.hoisted(() => ({
  params: {} as Record<string, string>,
  match: "",
  narrow: false,
}));

vi.mock("@tanstack/react-router", () => ({
  useParams: ({ select }: { select: (params: typeof route.params) => unknown }) =>
    select(route.params),
  useMatch: ({ from }: { from: string }) => route.match === from,
  Outlet: () => <main>landing</main>,
}));
vi.mock("../hooks/useMediaQuery", () => ({ useIsMobile: () => route.narrow }));
vi.mock("./world/WorldLayout", () => ({ WorldLayout: () => "map" }));
vi.mock("./world/WorldUsageBar", () => ({ WorldUsageBar: () => <output>usage</output> }));
vi.mock("./WorkspaceUtilityActions", () => ({ WorkspaceUtilityActions: () => null }));
vi.mock("./ThreadRouteView", () => ({
  ThreadRouteView: ({ target }: { target: ThreadRouteTarget }) =>
    target.kind === "server" ? target.threadRef.threadId : target.draftId,
}));

let renderer: ReactTestRenderer | undefined;

async function renderWorkspace() {
  await act(() => {
    const workspace = (
      <>
        <WorldHost />
        <ThreadWorkspace />
      </>
    );
    if (renderer) renderer.update(workspace);
    else renderer = create(workspace);
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  useWorldModeStore.setState(useWorldModeStore.getInitialState());
  route.narrow = false;
  route.match = "";
  route.params = { environmentId: "remote", threadId: "thread-a" };
});

afterEach(async () => {
  await act(() => renderer?.unmount());
  renderer = undefined;
  vi.unstubAllGlobals();
});

describe("thread workspace", () => {
  it("switches the open thread between the map and the workspace without visiting the landing page", async () => {
    await renderWorkspace();
    expect(renderer!.toJSON()).toBe("map");
    await act(() => useWorldModeStore.getState().setMode("traditional"));
    const sections = renderer!.root.findAll(
      (node) => node.type === "output" || node.type === ThreadRouteView,
    );
    expect(sections.map((section) => section.children)).toEqual([["usage"], ["thread-a"]]);
    expect(useWorldModeStore.getState().shown).toBe(false);
    await act(() => renderer!.root.findByType("button").props.onClick());
    expect(renderer!.toJSON()).toBe("map");
    expect(useWorldModeStore.getState().shown).toBe(true);
  });

  it("keeps a traditional draft mounted across narrow windows without changing the preference", async () => {
    route.params = { draftId: "draft-a" };
    useWorldModeStore.getState().setMode("traditional");
    await renderWorkspace();
    const draft = renderer!.root.findByType(ThreadRouteView);
    route.narrow = true;
    await renderWorkspace();
    expect(renderer!.root.findByType(ThreadRouteView)).toBe(draft);
    expect(renderer!.root.findAllByType("header")).toHaveLength(0);
    route.narrow = false;
    await renderWorkspace();
    expect(renderer!.root.findByType(ThreadRouteView)).toBe(draft);
    expect(renderer!.root.findByType("header").findByType("output").children).toEqual(["usage"]);
  });

  it("offers the switch on an empty landing page but leaves utility pages alone", async () => {
    route.params = {};
    route.match = "/_chat/";
    useWorldModeStore.getState().setMode("traditional");
    await renderWorkspace();
    expect(renderer!.root.findByType("main").children).toEqual(["landing"]);
    expect(renderer!.root.findAllByType("header")).toHaveLength(1);
    route.match = "/_chat/pull-requests";
    await renderWorkspace();
    expect(renderer!.root.findAllByType("header")).toHaveLength(0);
  });

  it("restores the layout on reload without reviving temporary map state", async () => {
    const { storage, name } = useWorldModeStore.persist.getOptions();
    useWorldModeStore.getState().setMode("traditional");
    useWorldModeStore.getState().setPickingProject(true);
    const saved = await storage!.getItem(name!);
    useWorldModeStore.setState(useWorldModeStore.getInitialState());
    await storage!.setItem(name!, saved!);
    await useWorldModeStore.persist.rehydrate();
    await renderWorkspace();
    expect(renderer!.root.findByType(ThreadRouteView).children).toEqual(["thread-a"]);
    expect(useWorldModeStore.getState().pickingProject).toBe(false);
  });

  it("does not mount the map on a direct Settings visit in Traditional mode", async () => {
    route.params = {};
    route.match = "/settings";
    useWorldModeStore.getState().setMode("traditional");
    await renderWorkspace();
    expect(useWorldModeStore.getState().shown).toBe(false);
  });
});
