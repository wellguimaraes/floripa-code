// @vitest-environment jsdom

import type { ThreadPullRequestLink } from "@t3tools/contracts";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { ProjectThreadDetails } from "./ProjectThreadDetails";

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

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("uses the branch, then the worktree name, when no linked PRs are visible", async () => {
  const render = async (branch: string | null, worktreePath: string | null) => {
    await act(async () =>
      root.render(
        <ProjectThreadDetails
          thread={{
            branch,
            worktreePath,
            pullRequests: [{ ...link(123), source: "stack-dismissed" }],
          }}
          onOpen={vi.fn()}
        />,
      ),
    );
    return container.textContent;
  };
  expect(await render("feature/accounts", "/tmp/wt-1")).toBe("feature/accounts");
  expect(await render(null, "/tmp/wt-1")).toBe("wt-1");
  expect(await render(null, null)).toBe("Main worktree");
});

it("keeps whole links inline, opens only the overflow and restores links on resize", async () => {
  let resize: () => void = () => {};
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private callback: ResizeObserverCallback) {}
      observe(target: Element) {
        if (target === container.firstElementChild?.firstElementChild) {
          resize = () =>
            this.callback(
              [{ target, contentRect: target.getBoundingClientRect() } as ResizeObserverEntry],
              this,
            );
        }
      }
      unobserve() {}
      disconnect() {}
    },
  );
  // jsdom has no layout. Each PR takes 60px plus an 8px gap, the trigger takes 40px.
  let width = 176;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    const row = container.firstElementChild?.firstElementChild;
    if (this === row) return new DOMRect(0, 0, width, 16);
    const strip = row?.firstElementChild;
    if (strip && this.parentElement === strip) {
      const index = [...strip.children].indexOf(this);
      return new DOMRect(index * 68, 0, this === strip.lastElementChild ? 40 : 60, 16);
    }
    return new DOMRect();
  });
  const links = [123, 456, 789, 901, 902].map(link);
  const selected = vi.fn();
  const opened: string[] = [];
  await act(async () =>
    root.render(
      <div onClick={selected}>
        <ProjectThreadDetails
          thread={{
            branch: null,
            worktreePath: null,
            pullRequests: [...links, { ...link(999), source: "stack-dismissed" }],
          }}
          onOpen={(event) => {
            event.preventDefault();
            opened.push(event.currentTarget.href);
          }}
        />
      </div>,
    ),
  );
  const inline = () => [...container.querySelectorAll("a")].map((a) => [a.textContent, a.href]);
  const expected = links.map((pr) => ["#" + pr.number, pr.url]);
  expect(inline()).toEqual(expected.slice(0, 2));
  const trigger = container.querySelector("button")!;
  expect(trigger.textContent).toBe("3 more");
  await act(async () => trigger.click());
  const overflow = [...document.querySelectorAll<HTMLAnchorElement>('[role="dialog"] a')];
  expect(overflow.map((a) => a.href)).toEqual(links.slice(2).map((pr) => pr.url));
  await act(async () => overflow[1]!.click());
  expect(opened).toEqual([links[3]!.url]);
  expect(selected).not.toHaveBeenCalled();
  width = 50;
  await act(async () => resize());
  expect(inline()).toEqual([]);
  expect(container.querySelector("button")?.textContent).toBe("5 more");
  width = 332;
  await act(async () => resize());
  expect(inline()).toEqual(expected);
  expect(container.querySelector("button")).toBeNull();
});
