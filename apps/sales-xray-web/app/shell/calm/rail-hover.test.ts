import { afterEach, describe, expect, it, vi } from "vitest";

import {
  HOVER_CLOSE_MS,
  HOVER_OPEN_MS,
  hoverCapable,
  hoverIntent,
} from "./rail-hover";

describe("rail hover (from Vitals' sidebar-hover)", () => {
  afterEach(() => vi.useRealTimers());

  it("opens an area after a rest, and closes it after the pointer leaves", () => {
    vi.useFakeTimers();
    const seen: (string | null)[] = [];
    const intent = hoverIntent<string>({
      rank: () => 0,
      onChange: (open) => seen.push(open[0] ?? null),
    });
    intent.enter("leads", "rail");
    vi.advanceTimersByTime(HOVER_OPEN_MS - 1);
    expect(seen).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(seen).toEqual(["leads"]);
    intent.leave();
    intent.stay(); // onto the panel: it stays open
    vi.advanceTimersByTime(HOVER_CLOSE_MS * 2);
    expect(seen).toEqual(["leads"]);
    intent.leave();
    vi.advanceTimersByTime(HOVER_CLOSE_MS);
    expect(seen).toEqual(["leads", null]);
  });

  it("a pass over an icon opens nothing; a click clears it", () => {
    vi.useFakeTimers();
    const seen: (string | null)[] = [];
    const intent = hoverIntent<string>({
      rank: () => 0,
      onChange: (open) => seen.push(open[0] ?? null),
    });
    intent.enter("calls", "rail");
    intent.leave();
    vi.advanceTimersByTime(HOVER_OPEN_MS + HOVER_CLOSE_MS);
    expect(seen).toEqual([]);
    intent.show("tasks");
    intent.clear();
    expect(seen).toEqual(["tasks", null]);
  });

  it("only a mouse or pen on a hover-capable screen opens panels", () => {
    expect(hoverCapable("mouse", true)).toBe(true);
    expect(hoverCapable("pen", true)).toBe(true);
    expect(hoverCapable("touch", true)).toBe(false);
    expect(hoverCapable("mouse", false)).toBe(false);
  });
});
