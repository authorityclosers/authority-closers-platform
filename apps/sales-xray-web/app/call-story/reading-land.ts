/**
 * What the wait for a report shows, worked out from what the server has said so
 * far: its step, who speaks when, and the lines the screen has quoted. Before
 * the words are there the two voices are one calm thread; nothing is made up.
 */
import type { EarlyWords } from "../early-words";
import { landFrom } from "./voice-land";

export const CURVE = 192;

/** rest: nothing runs. The others are the server's own three steps. */
export type ReadingStep = "rest" | "listening" | "finding" | "writing";
export type Said = Readonly<{
  /** Where in the call, 0 to 1. */
  at: number;
  side: "seller" | "customer";
}>;
export type Reading = Readonly<{
  step: ReadingStep;
  /** How much each side says along the call, 0 to 1; null: not heard yet. */
  voices: Readonly<{
    seller: readonly number[];
    customer: readonly number[];
  }> | null;
  /** The lines quoted so far, the one that stands now last. */
  said: readonly Said[];
}>;

/** The counted stretches as one line without corners. */
export function soft(row: readonly number[], reach = 6): number[] {
  return row.map((_, at) => {
    let sum = 0;
    let weight = 0;
    for (let by = -reach; by <= reach; by += 1) {
      const value = row[at + by];
      if (value === undefined) continue;
      const part = Math.exp(-(by * by) / (reach * 0.9));
      sum += value * part;
      weight += part;
    }
    return sum / weight;
  });
}

export function voicesOfCall(words: EarlyWords | null): Reading["voices"] {
  if (!words) return null;
  const land = landFrom(
    words.turns.map((turn) => ({
      startMs: turn.from * words.durationMs,
      endMs: turn.to * words.durationMs,
      words: (turn.to - turn.from) * words.durationMs,
      row: turn.voice === 0 ? "seller" : "customer",
    })),
    words.durationMs,
    CURVE,
  );
  return land && { seller: soft(land.seller), customer: soft(land.customer) };
}

/** The lines up to the one that stands now, each where it was said. */
export function saidSoFar(
  words: EarlyWords | null,
  now: number,
  seen: number,
  most = 7,
): Said[] {
  if (!words?.lines.length) return [];
  const at = (index: number): Said => {
    const line = words.lines[index];
    return {
      at: Math.min(
        1,
        Math.max(0, line.startMs / Math.max(1, words.durationMs)),
      ),
      side: line.voice === 0 ? "seller" : "customer",
    };
  };
  const before = Array.from({ length: Math.min(seen, words.lines.length) })
    .map((_, index) => index)
    .filter((index) => index !== now)
    .slice(-(most - 1));
  return [...before, now].map(at);
}
