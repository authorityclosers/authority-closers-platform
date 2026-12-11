// Ported from Vitals OS (Vitals Technology Pvt Ltd) ui-shell/kit, eb359fae4, for Authority Closers Sales X-Ray under the owner's instruction of 11 Dec 2026.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clickOpens,
  flyoutPlace,
  foldMs,
  headKey,
  hoverCapable,
  hoverIntent,
  itemKey,
  railKey,
} from "./sidebar-hover";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function setup() {
  return hoverIntent<"top" | "middle" | "bottom">({
    rank: (key) => ["top", "middle", "bottom"].indexOf(key),
    onChange: vi.fn(),
  });
}

describe("Vitals sidebar hover intent", () => {
  it("waits 120 ms to open and 250 ms to close across a gap", () => {
    const engine = setup();
    engine.enter("top", "rail");
    vi.advanceTimersByTime(119);
    expect(engine.open).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(engine.open).toEqual(["top"]);
    engine.leave();
    vi.advanceTimersByTime(249);
    engine.stay();
    vi.advanceTimersByTime(250);
    expect(engine.open).toEqual(["top"]);
    engine.leave();
    vi.advanceTimersByTime(250);
    expect(engine.open).toEqual([]);
  });

  it("ignores an icon the pointer crosses without resting", () => {
    const engine = setup();
    engine.enter("top", "rail");
    vi.advanceTimersByTime(100);
    engine.leave();
    vi.advanceTimersByTime(300);
    expect(engine.open).toEqual([]);
    expect(engine.pending).toBeNull();
  });

  it("only closes panel peeks below a new peek, preserving focus", () => {
    const engine = setup();
    for (const key of ["top", "bottom"] as const) {
      engine.enter(key, "panel");
      vi.advanceTimersByTime(120);
    }
    engine.hold("bottom");
    engine.enter("middle", "panel");
    vi.advanceTimersByTime(120);
    expect(engine.open).toEqual(["top", "middle", "bottom"]);
    engine.hold(null);
    engine.enter("top", "panel");
    engine.leave();
    vi.advanceTimersByTime(250);
    expect(engine.open).toEqual([]);
    engine.enter("bottom", "panel");
    vi.advanceTimersByTime(120);
    engine.enter("middle", "panel");
    vi.advanceTimersByTime(120);
    expect(engine.open).toEqual(["middle"]);
  });

  it("replaces a rail flyout and cancels timers when a link is opened", () => {
    const engine = setup();
    engine.show("bottom");
    engine.hold("bottom");
    engine.enter("top", "rail");
    vi.advanceTimersByTime(120);
    expect(engine.open).toEqual(["top"]);
    engine.enter("middle", "rail");
    engine.clear();
    vi.advanceTimersByTime(300);
    expect(engine.open).toEqual([]);
  });

  it("uses the mouse click to pin a peek and the keyboard to toggle", () => {
    expect(clickOpens(true, true, true)).toBe(true);
    expect(clickOpens(true, true, false)).toBe(false);
    expect(clickOpens(true, false, true)).toBe(false);
    expect(clickOpens(false, false, true)).toBe(true);
    expect(headKey("ArrowRight", false)).toBe("open");
    expect(headKey("ArrowDown", true)).toBe("first");
    expect(headKey("ArrowLeft", true)).toBe("close");
    expect(itemKey("Escape", true)).toBe("head");
    expect(itemKey("ArrowDown", false)).toBe("next");
    expect(railKey(" ")).toBe("open");
    expect(railKey("Enter")).toBeNull();
  });

  it("gates pointer hover and removes fold motion when requested", () => {
    expect(hoverCapable("mouse", true)).toBe(true);
    expect(hoverCapable("pen", true)).toBe(true);
    expect(hoverCapable("touch", true)).toBe(false);
    expect(hoverCapable("mouse", false)).toBe(false);
    expect(foldMs(false)).toBe(200);
    expect(foldMs(true)).toBe(0);
  });

  it("aligns the card to the head or the foot of its rail icon", () => {
    expect(flyoutPlace({ top: 100, height: 40 }, 69, 900, 180)).toEqual({
      left: 79,
      top: 94,
      arrow: 26,
    });
    expect(flyoutPlace({ top: 820, height: 40 }, 69, 900, 180)).toEqual({
      left: 79,
      top: 686,
      arrow: 154,
    });
  });
});
