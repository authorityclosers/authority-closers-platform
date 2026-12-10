import { describe, expect, it } from "vitest";

import { downscaleSteps, PORTRAIT_TOP_SHARE, squareCrop } from "./photo-crop";

describe("squareCrop", () => {
  it("keeps more of a tall photo's top, where the face is", () => {
    // A 3:4 phone portrait: 1,000 px of extra height, 300 cut from the top.
    const crop = squareCrop(3000, 4000);
    expect(crop).toEqual({ x: 0, y: 300, side: 3000 });
    expect(crop.y).toBe(Math.round(1000 * PORTRAIT_TOP_SHARE));
    expect(crop.y).toBeLessThan((4000 - 3000) / 2);
  });

  it("centres a wide photo", () => {
    expect(squareCrop(4000, 3000)).toEqual({ x: 500, y: 0, side: 3000 });
  });

  it("leaves a square photo whole", () => {
    expect(squareCrop(512, 512)).toEqual({ x: 0, y: 0, side: 512 });
  });

  it("stays inside the photo", () => {
    for (const [w, h] of [
      [1, 2],
      [720, 1600],
      [1080, 2400],
      [999, 1001],
    ]) {
      const { x, y, side } = squareCrop(w, h);
      expect(x).toBeGreaterThanOrEqual(0);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(x + side).toBeLessThanOrEqual(w);
      expect(y + side).toBeLessThanOrEqual(h);
    }
  });
});

describe("downscaleSteps", () => {
  it("halves a phone photo before the last step, never below the target", () => {
    expect(downscaleSteps(3000, 512)).toEqual([1500, 750, 512]);
    expect(downscaleSteps(4032, 512)).toEqual([2016, 1008, 512]);
  });

  it("goes straight to the target when the photo is less than twice it", () => {
    expect(downscaleSteps(900, 512)).toEqual([512]);
    expect(downscaleSteps(512, 512)).toEqual([512]);
  });

  it("ends exactly on the target after halving", () => {
    expect(downscaleSteps(2048, 512)).toEqual([1024, 512]);
  });
});
