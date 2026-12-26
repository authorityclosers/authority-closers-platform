/**
 * The glass box behind the two sums of "Money in your leads" (money-coins.tsx)
 * and what happens in it, as plain numbers: no drawing and no three.js here.
 *
 * One box for every phone: 3.24 wide, measured up from its foot, and drawn as
 * wide as the card is. So a pile lies the same everywhere, and its fall is a
 * recording (public/home-fx/coins, made by scripts/money-coins), not a sum the
 * phone has to work out: it ends when it should, lying down.
 */

/** The box: its width, its depth, and the height its curve runs over. */
export const WIDE = 3.24;
export const DEEP = 0.56;
const CURVE = 1.32;
/** A coin: its radius and half its thickness. */
export const R = 0.215;
export const T = 0.034;
/** The right part's floor, a slab of glass. */
export const FLOOR = 0.1;
/** Half the thickness of the glass between the two parts. */
export const PART = 0.03;
/** Coins and their shadows stay under this; the words stand above it. */
export const ROOM = 0.68;
/** The middle of a coin that lies is never above this. Up to here it is solid;
 *  higher, on its way past the words, it is faint. */
export const SOLID = 0.52;

/** The card's own curve, M.544 0 C .544 .46 .456 .54 .456 1, by height. */
const BY_HEIGHT = (() => {
  const steps = 48;
  const at = (s: number) => {
    const a = 1 - s;
    return [
      0.544 * (a * a * a + 3 * a * a * s) + 0.456 * (3 * a * s * s + s * s * s),
      3 * a * a * s * 0.46 + 3 * a * s * s * 0.54 + s * s * s,
    ];
  };
  return Float32Array.from({ length: steps + 1 }, (_, i) => {
    const down = 1 - i / steps;
    let [low, high] = [0, 1];
    for (let k = 0; k < 24; k += 1) {
      const middle = (low + high) / 2;
      if (at(middle)[1]! < down) low = middle;
      else high = middle;
    }
    return (at(low)[0]! - 0.5) * WIDE;
  });
})();

/** Where the glass between the two parts stands, at this height. */
export function parting(y: number): number {
  const last = BY_HEIGHT.length - 1;
  const u = Math.max(0, Math.min(last - 1e-4, (y / CURVE) * last));
  const i = Math.floor(u);
  return BY_HEIGHT[i]! + (BY_HEIGHT[i + 1]! - BY_HEIGHT[i]!) * (u - i);
}

const LEFT = -WIDE / 2;
const FOOT = parting(0);
const MIDDLE = (LEFT + FOOT) / 2;
const GAP = 0.6;
/** What gave way in the left part: from here to there the floor is gone. */
export const HOLE = {
  x: MIDDLE,
  from: MIDDLE - GAP / 2,
  to: MIDDLE + GAP / 2,
};
/** The two ledges that are left of it, falling a little toward the opening. */
export const LEDGES = [
  { x0: LEFT, y0: 0.265, x1: HOLE.from, y1: 0.225 },
  { x0: parting(0.26) + 0.02, y0: 0.265, x1: HOLE.to, y1: 0.225 },
] as const;
export const LEDGE = 0.03;

/* ---------- How many coins ---------- */

export type Piles = {
  /** Coins that fall into the left part: `stay` + `slip` + `go`. */
  left: number;
  right: number;
  /** Late is not gone yet: these lie on the ledges at the end, against `right`
   *  as the two sums stand to each other. */
  stay: number;
  /** These lie there first, and then slide off. */
  slip: number;
  /** These fall straight through. */
  go: number;
};

/** The right part holds this many under its words. */
export const RIGHT_MOST = 14;
export const STAY_MOST = 8;
/** A full ledge lets go of one, a lighter one of two. */
export const slipOf = (stay: number) => (stay > 6 ? 1 : 2);

/** Coins for the two amounts. What lies there at the end stands in the ratio of
 *  the two sums: that picture stays, and on a computer it is the only one. So
 *  the bigger sum never has the smaller pile. A bigger total is more coins, and
 *  the more of it is slipping, the more fall through besides. */
export function pilesFor(slipping: number, coming: number): Piles {
  const late = Math.max(0, slipping);
  const open = Math.max(0, coming);
  const total = late + open;
  if (total <= 0) return { left: 0, right: 0, stay: 0, slip: 0, go: 0 };
  const size = Math.max(0, Math.min(1, Math.log10(total / 5_000) / 4.4));
  const share = late / total;
  let lie = !late ? 10 + size * 8 : !open ? 6 + size * 4 : 14 + size * 8;
  // Neither part may be cut short alone: both give way alike.
  if (open) lie = Math.min(lie, (RIGHT_MOST * total) / open);
  if (late) lie = Math.min(lie, (STAY_MOST * total) / late);
  // A side with any money in it is never empty.
  const right = open ? Math.max(3, Math.round(lie * (1 - share))) : 0;
  if (!late) return { left: 0, right, stay: 0, slip: 0, go: 0 };
  const stay = Math.max(2, Math.round(lie * share));
  const slip = slipOf(stay);
  const go = Math.round(stay * Math.max(0, share - 0.35) * 2.2);
  return { left: stay + slip + go, right, stay, slip, go };
}

/* ---------- The recorded falls ---------- */

/** From the first coin to the last picture. */
export const FALL_S = 2.4;
export const RATE = 30;
/** A tap on the left sends a few more through, one on the right lights the
 *  pile for a moment: so long. */
export const TAP_S = 1.15;
export const LIT_S = 1;
const LENGTH = 1 / 8192;
const TURN = 1 / 32767;
/** Numbers a coin has in one picture: where it is, and how it is turned. */
const PER = 7;

export type Fall = {
  coins: number;
  /** For each coin: its first picture and how many it has. */
  spans: Int16Array;
  samples: Int16Array;
};

/** Reads a recording. Throws when it is not one. */
export function readFall(file: ArrayBuffer): Fall {
  const all = new Int16Array(file, 0, file.byteLength >> 1);
  const coins = all[0] ?? 0;
  const spans = all.subarray(1, 1 + coins * 2);
  const samples = all.subarray(1 + coins * 2);
  let needed = 0;
  for (let i = 0; i < coins; i += 1) needed += spans[i * 2 + 1]! * PER;
  if (coins < 1 || spans.length !== coins * 2 || samples.length !== needed)
    throw new Error("not a recording");
  return { coins, spans, samples };
}

/** Puts every coin of a recording where it is `at` seconds in: seven numbers
 *  each, place then turn. A coin that is not in the box is far below it. */
export function stand(fall: Fall, at: number, out: Float32Array): void {
  const { coins, spans, samples } = fall;
  const frame = Math.max(0, at) * RATE;
  let from = 0;
  for (let i = 0; i < coins; i += 1) {
    const first = spans[i * 2]!;
    const count = spans[i * 2 + 1]!;
    const o = i * PER;
    const u = frame - first;
    if (u < 0 || !count) {
      out.fill(0, o, o + PER);
      out[o + 1] = -9;
      out[o + 6] = 1;
    } else {
      const a = Math.min(count - 1, Math.floor(u));
      const b = Math.min(count - 1, a + 1);
      const part = Math.min(1, u - a);
      const p = (from + a) * PER;
      const q = (from + b) * PER;
      for (let k = 0; k < 3; k += 1)
        out[o + k] =
          (samples[p + k]! + (samples[q + k]! - samples[p + k]!) * part) *
          LENGTH;
      let dot = 0;
      for (let k = 3; k < PER; k += 1)
        dot += samples[p + k]! * TURN * (samples[q + k]! * TURN);
      const way = dot < 0 ? -1 : 1;
      let long = 0;
      for (let k = 3; k < PER; k += 1) {
        const value =
          samples[p + k]! * (1 - part) + samples[q + k]! * way * part;
        out[o + k] = value;
        long += value * value;
      }
      long = 1 / Math.sqrt(long || 1);
      for (let k = 3; k < PER; k += 1) out[o + k]! *= long;
    }
    from += count;
  }
}

/** The files the two parts need. */
export function fallsFor({ stay, right }: Piles): {
  ledges: string | null;
  through: string | null;
  pile: string | null;
} {
  return {
    ledges: stay ? `left-${stay}` : null,
    // A tap sends a few through, whether any fell by themselves or not.
    through: stay ? "through" : null,
    pile: right ? `right-${right}` : null,
  };
}
