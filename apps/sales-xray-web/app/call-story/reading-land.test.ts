import { describe, expect, it } from "vitest";

import type { EarlyWords } from "../early-words";
import { CURVE, saidSoFar, soft, voicesOfCall } from "./reading-land";

const words: EarlyWords = {
  durationMs: 100_000,
  voices: 2,
  turns: [
    { voice: 0, from: 0, to: 0.5 },
    { voice: 1, from: 0.5, to: 1 },
  ],
  lines: [0, 1, 2, 3].map((n) => ({
    id: `s${n}:0`,
    voice: n % 2,
    startMs: n * 25_000,
    text: `A made-up line number ${n}`,
  })),
};

describe("what the wait shows", () => {
  it("shows no voices before anybody was heard", () => {
    expect(voicesOfCall(null)).toBeNull();
    expect(voicesOfCall({ ...words, turns: [] })).toBeNull();
    expect(saidSoFar(null, 0, 1)).toEqual([]);
  });

  it("has each side where it really spoke", () => {
    const voices = voicesOfCall(words)!;
    expect(voices.seller).toHaveLength(CURVE);
    expect(voices.seller[20]).toBeGreaterThan(0.5);
    expect(voices.customer[20]).toBe(0);
    expect(voices.customer[CURVE - 20]).toBeGreaterThan(0.5);
    expect(voices.seller[CURVE - 20]).toBe(0);
  });

  it("smooths without adding to the most that was said", () => {
    const row = soft([0, 0, 1, 1, 0, 0]);
    expect(Math.max(...row)).toBeLessThanOrEqual(1);
    expect(soft([0, 0, 0])).toEqual([0, 0, 0]);
  });

  it("stands only the lines quoted so far, where they were said, the present one last", () => {
    expect(saidSoFar(words, 0, 1)).toEqual([{ at: 0, side: "seller" }]);
    expect(saidSoFar(words, 2, 3)).toEqual([
      { at: 0, side: "seller" },
      { at: 0.25, side: "customer" },
      { at: 0.5, side: "seller" },
    ]);
    // Round again: all of them have been quoted, the first stands now.
    expect(saidSoFar(words, 0, 4).at(-1)?.at).toBe(0);
    expect(saidSoFar(words, 3, 4, 2)).toHaveLength(2);
  });
});
