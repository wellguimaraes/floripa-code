import type { ThreadPullRequestLink } from "@t3tools/contracts";
import { act, type ReactElement, type ReactNode } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { ProjectThreadPullRequests } from "./ProjectThreadDetails";

vi.mock("../ui/tooltip", async () => {
  const { cloneElement } = await import("react");
  return {
    Tooltip: ({ children }: { children: ReactNode }) => children,
    TooltipTrigger: ({ render, children }: { render: ReactElement; children: ReactNode }) =>
      cloneElement(render, undefined, children),
    TooltipPopup: () => null,
  };
});

function link(number: number): ThreadPullRequestLink {
  return {
    host: "github.com",
    repository: "example/project",
    url: `https://github.com/example/project/pull/${number}`,
    number,
    source: "manual",
    linkedAt: "2026-01-01T00:00:00Z",
    snapshot: null,
    stack: null,
  };
}

let renderer: ReactTestRenderer | undefined;
afterEach(async () => {
  await act(() => renderer?.unmount());
  renderer = undefined;
  vi.unstubAllGlobals();
});

it("keeps each pending PR number with its own URL and removes dismissed stack entries", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const first = link(123);
  const second = link(456);
  const render = async (links: ThreadPullRequestLink[]) => {
    await act(() => {
      const element = <ProjectThreadPullRequests links={links} onOpen={() => {}} />;
      if (renderer) renderer.update(element);
      else renderer = create(element);
    });
    return renderer!.root
      .findAllByType("a")
      .map((anchor) => [anchor.findByType("span").children.join(""), anchor.props.href]);
  };

  expect(await render([first, second])).toEqual([
    ["#123", first.url],
    ["#456", second.url],
  ]);
  expect(await render([{ ...first, source: "stack-dismissed" }, second])).toEqual([
    ["#456", second.url],
  ]);
  expect(await render([])).toEqual([]);
});
