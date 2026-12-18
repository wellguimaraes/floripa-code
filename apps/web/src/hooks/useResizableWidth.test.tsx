import { act, useLayoutEffect, type PointerEvent } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  usePreviewPanelInlineSize,
  type PreviewPanelInlineSize,
} from "./usePreviewPanelInlineSize";
import {
  RESIZABLE_WIDTH_PROPERTY,
  type ResizeFollower,
  useResizableWidth,
} from "./useResizableWidth";

let renderer: ReactTestRenderer;
let result: ReturnType<typeof useResizableWidth>;
let captured = false;
const hostStyle = new Map<string, string>();
const target = {
  parentElement: {
    style: {
      setProperty: (property: string, value: string) => hostStyle.set(property, value),
      removeProperty: (property: string) => hostStyle.delete(property),
    },
  },
  setPointerCapture: () => {
    captured = true;
  },
  hasPointerCapture: () => captured,
  releasePointerCapture: () => {
    captured = false;
  },
};
const style = {
  cursor: "",
  userSelect: "",
  removeProperty(property: string) {
    if (property === "cursor") this.cursor = "";
    if (property === "user-select") this.userSelect = "";
  },
};
const savedWidths = new Map<string, string>();
const setItem = vi.fn((key: string, value: string) => savedWidths.set(key, value));
const cancelAnimationFrame = vi.fn();
let events: EventTarget;
let frame: FrameRequestCallback | undefined;

function pointer(clientX = 100, metaKey = false) {
  return {
    button: 0,
    pointerId: 1,
    clientX,
    metaKey,
    ctrlKey: false,
    currentTarget: target,
    preventDefault() {},
    stopPropagation() {},
  } as unknown as PointerEvent<HTMLElement>;
}

function Panel({
  edge = "left",
  maxWidth = 800,
  storageKey = "test-panel-width",
  follow,
}: {
  edge?: "left" | "right";
  maxWidth?: number;
  storageKey?: string;
  follow?: (width: number) => ResizeFollower | null;
}) {
  const resize = useResizableWidth({
    storageKey,
    defaultWidth: 400,
    minWidth: 200,
    maxWidth,
    edge,
    follow,
  });
  useLayoutEffect(() => {
    result = resize;
  });
  return null;
}

beforeEach(async () => {
  savedWidths.clear();
  hostStyle.clear();
  captured = false;
  frame = undefined;
  style.cursor = "";
  style.userSelect = "";
  events = new EventTarget();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("window", {
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    localStorage: { getItem: (key: string) => savedWidths.get(key) ?? null, setItem },
  });
  vi.stubGlobal("document", { body: { style } });
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frame = callback;
    return 42;
  });
  vi.stubGlobal("cancelAnimationFrame", cancelAnimationFrame);
  await act(() => {
    renderer = create(<Panel />);
  });
});

afterEach(async () => {
  await act(() => renderer.unmount());
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("panel resize cleanup", () => {
  it.each(["unmount", "lost capture", "blur", "cancel"])(
    "clears the cursor and pending resize after %s",
    async (reason) => {
      await act(() => {
        result.handlers.onPointerDown(pointer());
        result.handlers.onPointerMove(pointer(50));
      });
      await act(() => frame?.(0));
      expect(hostStyle.get(RESIZABLE_WIDTH_PROPERTY)).toBe("450px");
      expect(hostStyle.get("transition-property")).toBe("none");
      expect(result.width).toBe(400);
      // Queue another move to check that interruption cancels pending work too.
      await act(() => result.handlers.onPointerMove(pointer(25)));
      expect(style.cursor).toBe("col-resize");
      expect(style.userSelect).toBe("none");
      await act(() => {
        if (reason === "unmount") renderer.unmount();
        if (reason === "lost capture") result.handlers.onLostPointerCapture(pointer());
        if (reason === "blur") events.dispatchEvent(new Event("blur"));
        if (reason === "cancel") result.handlers.onPointerCancel(pointer());
      });
      expect(style.cursor).toBe("");
      expect(style.userSelect).toBe("");
      expect(captured).toBe(false);
      expect(hostStyle.has("transition-property")).toBe(false);
      expect(cancelAnimationFrame).toHaveBeenCalledWith(42);
      if (reason === "unmount") {
        expect(setItem).not.toHaveBeenCalled();
      } else {
        expect(result.width).toBe(475);
        expect(setItem).toHaveBeenCalledExactlyOnceWith("test-panel-width", "475");
      }
    },
  );

  it.each(["left", "right"] as const)(
    "uses the release position for a fast %s-edge drag",
    async (edge) => {
      await act(() => renderer.update(<Panel edge={edge} />));
      await act(() => {
        result.handlers.onPointerDown(pointer());
        result.handlers.onPointerMove(pointer(edge === "left" ? 50 : 150));
        result.handlers.onPointerUp(pointer(edge === "left" ? 25 : 175));
      });
      expect(result.width).toBe(475);
      expect(setItem).toHaveBeenCalledExactlyOnceWith("test-panel-width", "475");
      expect(cancelAnimationFrame).toHaveBeenCalledWith(42);
    },
  );

  it.each([
    [800, 450],
    [450, 800],
  ])("uses updated bounds during a drag from max %s to %s", async (initialMax, nextMax) => {
    await act(() => renderer.update(<Panel maxWidth={initialMax} />));
    await act(() => {
      result.handlers.onPointerDown(pointer());
      result.handlers.onPointerMove(pointer(-200));
    });
    await act(() => frame?.(0));
    expect(hostStyle.get(RESIZABLE_WIDTH_PROPERTY)).toBe(`${Math.min(700, initialMax)}px`);
    await act(() => renderer.update(<Panel maxWidth={nextMax} />));
    await act(() => result.handlers.onPointerMove(pointer(-250)));
    await act(() => frame?.(0));
    expect(hostStyle.get(RESIZABLE_WIDTH_PROPERTY)).toBe(`${Math.min(750, nextMax)}px`);
    await act(() => result.handlers.onPointerUp(pointer(-300)));
    expect(result.width).toBe(nextMax);
    expect(setItem).toHaveBeenCalledExactlyOnceWith("test-panel-width", String(nextMax));
  });

  it("handles release before any move event", async () => {
    await act(() => {
      result.handlers.onPointerDown(pointer());
      result.handlers.onPointerUp(pointer(25));
    });
    expect(result.width).toBe(475);
    expect(setItem).toHaveBeenCalledExactlyOnceWith("test-panel-width", "475");
  });

  it("clamps the release position to the panel bounds", async () => {
    await act(() => {
      result.handlers.onPointerDown(pointer());
      result.handlers.onPointerUp(pointer(-1000));
    });
    expect(result.width).toBe(800);
    expect(setItem).toHaveBeenCalledExactlyOnceWith("test-panel-width", "800");
  });

  it("recovers when a drag never sees its end", async () => {
    await act(() => {
      result.handlers.onPointerDown(pointer());
      result.handlers.onPointerMove(pointer(50));
    });
    await act(() => frame?.(0));
    expect(hostStyle.get(RESIZABLE_WIDTH_PROPERTY)).toBe("450px");
    // The release is lost, so the next press starts over from the committed width.
    await act(() => {
      result.handlers.onPointerDown(pointer(200));
      result.handlers.onPointerUp(pointer(150));
    });
    expect(result.width).toBe(450);
    expect(setItem).toHaveBeenCalledExactlyOnceWith("test-panel-width", "450");
    expect(style.cursor).toBe("");
    expect(captured).toBe(false);
  });

  it("saves the final width when release is followed by lost capture", async () => {
    await act(() => {
      result.handlers.onPointerDown(pointer());
      result.handlers.onPointerMove(pointer(50));
      result.handlers.onPointerUp(pointer(50));
      result.handlers.onLostPointerCapture(pointer(50));
    });
    expect(result.width).toBe(450);
    expect(setItem).toHaveBeenCalledExactlyOnceWith("test-panel-width", "450");
    expect(style.cursor).toBe("");
    expect(captured).toBe(false);
  });
});

describe("inline surfaces resize", () => {
  it.each([
    [1_943, 3_000, 2_100],
    [3_000, 1_943, 1_360],
  ])("uses the new drag limit after the window changes from %i to %i", async (from, to, limit) => {
    Object.assign(window, { innerWidth: from, requestAnimationFrame, cancelAnimationFrame });
    let panel: PreviewPanelInlineSize;
    function Surfaces() {
      const size = usePreviewPanelInlineSize();
      useLayoutEffect(() => {
        panel = size;
      });
      return null;
    }
    await act(() => renderer.update(<Surfaces />));
    window.innerWidth = to;
    events.dispatchEvent(new Event("resize"));
    await act(() => frame?.(0));
    await act(() => {
      panel.handlers.onPointerDown(pointer(2_000));
      panel.handlers.onPointerMove(pointer(0));
    });
    await act(() => frame?.(0));
    expect(hostStyle.get(RESIZABLE_WIDTH_PROPERTY)).toBe(`${limit}px`);
    await act(() => panel.handlers.onPointerUp(pointer(0)));
    expect(panel!.width).toBe(limit);
    expect(setItem).toHaveBeenCalledExactlyOnceWith(
      "floripacode:preview-panel-width",
      String(limit),
    );
  });
});

describe("panel resize followers", () => {
  function follower() {
    const resized: number[] = [];
    const ended: string[] = [];
    let startWidth: number | undefined;
    const follow = (width: number): ResizeFollower => {
      startWidth = width;
      return {
        bounds: () => ({ minWidth: 100 }),
        resize: (next) => resized.push(next),
        finish: () => ended.push("finish"),
        cancel: () => ended.push("cancel"),
      };
    };
    return { follow, resized, ended, startWidth: () => startWidth };
  }

  it("lets the follower lower the floor and finishes it with the drag", async () => {
    const tracked = follower();
    await act(() => renderer.update(<Panel follow={tracked.follow} />));
    await act(() => {
      result.handlers.onPointerDown(pointer());
      result.handlers.onPointerMove(pointer(300));
    });
    await act(() => frame?.(0));
    expect(tracked.startWidth()).toBe(400);
    expect(hostStyle.get(RESIZABLE_WIDTH_PROPERTY)).toBe("200px");
    await act(() => result.handlers.onPointerUp(pointer(500)));
    expect(tracked.resized).toEqual([200, 100]);
    expect(tracked.ended).toEqual(["finish"]);
    expect(setItem).toHaveBeenCalledExactlyOnceWith("test-panel-width", "100");
  });

  it("lets the follower lower the ceiling", async () => {
    await act(() =>
      renderer.update(<Panel follow={() => ({ bounds: () => ({ maxWidth: 500 }) })} />),
    );
    await act(() => {
      result.handlers.onPointerDown(pointer());
      result.handlers.onPointerUp(pointer(-200));
    });
    expect(result.width).toBe(500);
    expect(setItem).toHaveBeenCalledExactlyOnceWith("test-panel-width", "500");
  });

  it("switches bounds while Command is held, including when pressed mid-drag", async () => {
    const resized: [number, boolean][] = [];
    const follow = (): ResizeFollower => ({
      bounds: (modified) => ({ maxWidth: modified ? 700 : 500 }),
      resize: (width, modified) => resized.push([width, modified]),
    });
    await act(() => renderer.update(<Panel follow={follow} />));
    await act(() => {
      result.handlers.onPointerDown(pointer());
      result.handlers.onPointerMove(pointer(-300));
    });
    await act(() => frame?.(0));
    await act(() => {
      events.dispatchEvent(Object.assign(new Event("keydown"), { metaKey: true, ctrlKey: false }));
    });
    expect(hostStyle.get(RESIZABLE_WIDTH_PROPERTY)).toBe("700px");
    await act(() => result.handlers.onPointerUp(pointer(-300, true)));
    expect(resized).toEqual([
      [500, false],
      [700, true],
      [700, true],
    ]);
    expect(setItem).toHaveBeenCalledExactlyOnceWith("test-panel-width", "700");
  });

  it("cancels the follower when the drag is abandoned", async () => {
    const tracked = follower();
    await act(() => renderer.update(<Panel follow={tracked.follow} />));
    await act(() => {
      result.handlers.onPointerDown(pointer());
      result.handlers.onPointerMove(pointer(50));
    });
    await act(() => frame?.(0));
    await act(() => renderer.unmount());
    expect(tracked.ended).toEqual(["cancel"]);
    expect(setItem).not.toHaveBeenCalled();
  });
});

describe("panel width storage changes", () => {
  it("restores separate thread widths without remounting and retains them after reload", async () => {
    await act(() => {
      result.handlers.onPointerDown(pointer());
      result.handlers.onPointerMove(pointer(50));
      result.handlers.onPointerUp(pointer(50));
    });
    expect(result.width).toBe(450);
    await act(() => renderer.update(<Panel storageKey="thread-b" />));
    expect(result.width).toBe(400);
    await act(() => {
      result.handlers.onPointerDown(pointer());
      result.handlers.onPointerMove(pointer(-100));
      result.handlers.onPointerUp(pointer(-100));
    });
    expect(result.width).toBe(600);
    await act(() => renderer.update(<Panel />));
    expect(result.width).toBe(450);
    await act(() => renderer.unmount());
    await act(() => {
      renderer = create(<Panel storageKey="thread-b" />);
    });
    expect(result.width).toBe(600);
  });

  it("cancels an unfinished drag on a thread switch without saving it to either thread", async () => {
    savedWidths.set("thread-b", "650");
    await act(() => {
      result.handlers.onPointerDown(pointer());
      result.handlers.onPointerMove(pointer(50));
    });
    await act(() => frame?.(0));
    expect(hostStyle.get(RESIZABLE_WIDTH_PROPERTY)).toBe("450px");
    await act(() => result.handlers.onPointerMove(pointer(25)));
    await act(() => renderer.update(<Panel storageKey="thread-b" />));
    expect(result.width).toBe(650);
    expect(hostStyle.get(RESIZABLE_WIDTH_PROPERTY)).toBe("650px");
    expect(captured).toBe(false);
    expect(style.cursor).toBe("");
    await act(() => {
      frame?.(0);
      result.handlers.onPointerUp(pointer(25));
    });
    expect(result.width).toBe(650);
    expect(setItem).not.toHaveBeenCalled();
    await act(() => renderer.update(<Panel />));
    expect(result.width).toBe(400);
  });
});
