/**
 * The call as a street of voices: a row of slabs for each side, one slab for
 * each short stretch of time, as tall as the words that side said in it. Counted
 * from the transcript; nothing is smoothed into place or made up.
 */
import type { Transcript } from "../report-contract";

export type Land = Readonly<{
  /** 0 to 1 for each stretch, in call order. */
  seller: readonly number[];
  customer: readonly number[];
  durationMs: number;
}>;

export const STRETCHES = 48;

type Turn = Readonly<{
  startMs: number;
  endMs: number;
  words: number;
  row: "seller" | "customer";
}>;

export function landOf(
  transcript: Transcript | null | undefined,
  roles: Readonly<{ seller: string; prospect: string }> | null,
): Land | null {
  if (!transcript?.segments.length) return null;
  const first = transcript.segments.find((row) => row.speaker_id)?.speaker_id;
  const turns: Turn[] = [];
  for (const row of transcript.segments) {
    const words = row.text.trim().split(/\s+/).filter(Boolean).length;
    if (!words || row.end_ms <= row.start_ms) continue;
    turns.push({
      startMs: row.start_ms,
      endMs: row.end_ms,
      words,
      // Without names for the voices, the one who spoke first is one row and
      // everybody else the other.
      row: roles
        ? row.speaker_id === roles.prospect
          ? "customer"
          : "seller"
        : row.speaker_id === first
          ? "seller"
          : "customer",
    });
  }
  return landFrom(
    turns,
    Math.max(transcript.duration_ms, ...turns.map((turn) => turn.endMs)),
  );
}

export function landFrom(
  turns: readonly Turn[],
  durationMs: number,
  stretches = STRETCHES,
): Land | null {
  if (!turns.length || !(durationMs > 0)) return null;
  const size = durationMs / stretches;
  const rows = {
    seller: new Array<number>(stretches).fill(0),
    customer: new Array<number>(stretches).fill(0),
  };
  for (const turn of turns) {
    const pace = turn.words / (turn.endMs - turn.startMs);
    const from = Math.max(0, Math.floor(turn.startMs / size));
    const to = Math.min(stretches - 1, Math.floor((turn.endMs - 1) / size));
    for (let at = from; at <= to; at += 1)
      rows[turn.row][at] +=
        pace *
        Math.max(
          0,
          Math.min(turn.endMs, (at + 1) * size) -
            Math.max(turn.startMs, at * size),
        );
  }
  // One very dense stretch must not flatten all the others.
  const all = [...rows.seller, ...rows.customer]
    .filter((words) => words > 0)
    .sort((a, b) => a - b);
  const tall = all[Math.ceil((all.length - 1) * 0.95)] || 1;
  const height = (words: number) =>
    words > 0 ? Math.min(1, 0.1 + 0.9 * Math.pow(words / tall, 0.8)) : 0;
  return {
    seller: rows.seller.map(height),
    customer: rows.customer.map(height),
    durationMs,
  };
}

/** The stretch a moment of the call stands in. */
export const stretchAt = (land: Land, ms: number): number =>
  Math.max(
    0,
    Math.min(
      land.seller.length - 1,
      Math.floor((ms / land.durationMs) * land.seller.length),
    ),
  );

export type Look =
  /** Down the whole street, its end lit by how the call ended. */
  | Readonly<{ at: "whole"; tone: "good" | "open" | "bad" }>
  /** One moment, close. */
  | Readonly<{ at: "moment"; from: number; to: number; side: Side | null }>
  /** One side of the street, its own moments brightest. */
  | Readonly<{ at: "side"; side: Side; marks: readonly number[] }>
  /** Past the last word: what comes next stands there. */
  | Readonly<{ at: "after" }>
  /** While the call is still worked on; `rests`: nothing is going on. */
  | Readonly<{ at: "waiting"; rests?: boolean }>;
type Side = "seller" | "customer";

/** How bright each slab stands, 0 to 1, for one look at the street. */
export function lightOf(
  land: Land,
  look: Look,
): { seller: number[]; customer: number[] } {
  const count = land.seller.length;
  const row = (side: Side) =>
    Array.from({ length: count }, (_, index) => {
      if (look.at === "whole") return 0.5;
      if (look.at === "waiting") return 0.36;
      if (look.at === "after") return 0.12 + 0.4 * (index / count) ** 3;
      if (look.at === "side") {
        if (side !== look.side) return 0.04;
        const near = Math.min(
          ...look.marks.map((mark) => Math.abs(mark - index)),
          99,
        );
        return near === 0 ? 1 : look.marks.length ? 0.3 : 0.55;
      }
      const inside = index >= look.from && index <= look.to;
      if (inside) return look.side && look.side !== side ? 0.2 : 1;
      const away = index < look.from ? look.from - index : index - look.to;
      return Math.max(0.04, 0.16 - away * 0.02);
    });
  return { seller: row("seller"), customer: row("customer") };
}
