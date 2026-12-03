import { describe, expect, it } from "vite-plus/test";

import {
  STROKE_SEGMENTS_PER_PATH,
  addStrokePoint,
  arrowPath,
  openStrokePath,
  startStroke,
  strokeBounds,
} from "./annotationStroke";

describe("stroke geometry", () => {
  it("smooths through midpoints and leaves the newest segment open", () => {
    const geometry = startStroke({ x: 0, y: 0 });
    expect(addStrokePoint(geometry, { x: 10, y: 0 })).toBeNull();
    expect(addStrokePoint(geometry, { x: 10, y: 10 })).toBeNull();
    expect(openStrokePath(geometry)).toBe("M 0 0 Q 10 0 10 5 L 10 10");
  });

  it("splits a long stroke into paths so only the last one is rewritten per move", () => {
    const geometry = startStroke({ x: 0, y: 0 });
    let closed: string | null = null;
    // The first point adds no segment, so the path fills on the next one.
    for (let step = 1; step <= STROKE_SEGMENTS_PER_PATH + 1; step += 1) {
      closed = addStrokePoint(geometry, { x: step, y: 0 }) ?? closed;
    }
    expect(closed?.startsWith("M 0 0")).toBe(true);
    expect(closed?.match(/ Q /g)).toHaveLength(STROKE_SEGMENTS_PER_PATH);
    expect(geometry.openSegments).toBe(0);
    expect(openStrokePath(geometry).startsWith("M ")).toBe(true);
    expect(openStrokePath(geometry).match(/ Q /g)).toBeNull();
  });

  it("pads the bounds by the stroke width so a click near a stroke erases it", () => {
    const geometry = startStroke({ x: 10, y: 20 });
    addStrokePoint(geometry, { x: 30, y: 60 });
    expect(strokeBounds(geometry, 4)).toEqual({ x: 3, y: 13, width: 34, height: 54 });
  });
});

describe("arrowPath", () => {
  const image = { width: 100, height: 100 };

  it("draws a shaft and a two-sided head ending at the pointer", () => {
    const path = arrowPath({ x: 10, y: 50 }, { x: 60, y: 50 }, 4, image);
    expect(path).toMatch(/^M 10 50 L 60 50 M [\d.-]+ [\d.-]+ L 60 50 L [\d.-]+ [\d.-]+$/);
  });

  it("stops at the image edge when dragged outside", () => {
    const path = arrowPath({ x: 50, y: 50 }, { x: 300, y: 50 }, 4, image);
    expect(path?.startsWith("M 50 50 L 100 50")).toBe(true);
  });

  it("draws nothing for a click or a drag shorter than the stroke width", () => {
    expect(arrowPath({ x: 10, y: 10 }, { x: 10, y: 10 }, 4, image)).toBeNull();
    expect(arrowPath({ x: 10, y: 10 }, { x: 12, y: 10 }, 4, image)).toBeNull();
  });

  it("draws nothing when the pointer left the image from its edge", () => {
    expect(arrowPath({ x: 100, y: 50 }, { x: 150, y: 50 }, 4, image)).toBeNull();
  });
});
