/*
 * Where every grain of light sits in the pictures a call goes through while its
 * report is made: its voice (the recording's measured loudness), its voices (the
 * same loudness, given to whoever speaks), its moments (gathered at the loudest passages) and a report's page. Plain
 * numbers for a given size, the same every time, so two screens that show the
 * same call draw the same picture and one can carry on from the other.
 */
import { loudReference } from "../analysis-wave";
import type { SpokenTurn } from "../early-words";
import { waveformBins, type WaveformEnvelope } from "../source-waveform";

/** How finely the call's loudness is followed. */
export const LEVELS = 180;
/** The fine threads the voice is woven from. */
export const STRANDS = 9;
/** Numbers kept for each grain, see `voiceGrains`. */
export const GRAIN = 17;

/** A small repeatable random source (mulberry32). */
export function repeatable(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The call's loudness along its length, 0-1, softened so the threads flow.
 * Without a measurement it is an even, quiet hum: never an invented call.
 */
export function voiceLevels(envelope: WaveformEnvelope | null): number[] {
  if (!envelope) return Array.from({ length: LEVELS }, () => 0.3);
  const bins = waveformBins(envelope, 0, envelope.duration_ms, LEVELS);
  const reference = loudReference(bins);
  const raw = bins.map((level) =>
    level === null ? 0 : Math.min(1, level / reference),
  );
  // A bell around each point makes threads, not teeth; the loudest part of
  // the softened voice then stands at full height again.
  const soft = raw.map((_, index) => {
    let sum = 0;
    let weight = 0;
    for (let step = -6; step <= 6; step += 1) {
      const value = raw[index + step];
      if (value === undefined) continue;
      const part = Math.exp(-(step * step) / 7);
      sum += value * part;
      weight += part;
    }
    return sum / weight;
  });
  const top = Math.max(0.05, ...soft);
  return soft.map((level) => 0.07 + 0.93 * (level / top) ** 0.9);
}

/**
 * How much of each stretch of the call the first voice speaks, and how much all
 * the others do (0-1 each). Null while nobody knows who speaks when.
 */
export function speaking(
  turns: readonly SpokenTurn[] | null | undefined,
): [number[], number[]] | null {
  if (!turns?.length) return null;
  const rows = [0, 1].map((row) => {
    const bins = Array.from({ length: LEVELS }, () => 0);
    for (const turn of turns) {
      if ((turn.voice === 0) !== (row === 0)) continue;
      const from = turn.from * LEVELS;
      const to = turn.to * LEVELS;
      for (let bin = Math.floor(from); bin < Math.min(LEVELS, to); bin += 1)
        bins[bin] += Math.min(to, bin + 1) - Math.max(from, bin);
    }
    // A voice comes and goes softly: a thread, not a switch.
    return bins.map((_, at) => {
      let sum = 0;
      let weight = 0;
      for (let step = -7; step <= 7; step += 1) {
        const part = Math.exp(-(step * step) / 14);
        sum += Math.min(1, bins[at + step] ?? 0) * part;
        weight += part;
      }
      return sum / weight;
    });
  });
  // The one who speaks less is still a voice: each row fills its own height.
  return rows.map((row) => {
    const top = Math.max(...row);
    return top > 0 ? row.map((share) => share / top) : row;
  }) as [number[], number[]];
}

export type Moment = { x: number; y: number; r: number };

/**
 * The call's moments as round bodies: its loudest passages in call order, a
 * louder one larger. Drawn from the recording only; what was said there is for
 * the report to tell.
 */
export function voiceMoments(
  levels: readonly number[],
  width: number,
  height: number,
): Moment[] {
  const count = width < 520 ? 5 : 7;
  const apart = Math.floor(levels.length / (count + 1.6));
  const order = levels
    .map((level, at) => ({ level, at }))
    .sort((a, b) => b.level - a.level || a.at - b.at);
  const picked: { level: number; at: number }[] = [];
  for (const point of order) {
    if (picked.length === count) break;
    if (picked.every((other) => Math.abs(other.at - point.at) >= apart))
      picked.push(point);
  }
  picked.sort((a, b) => a.at - b.at);
  const small = Math.min(width, height * 1.5);
  const loud = picked.map((point) => point.level);
  const low = Math.min(...loud);
  const high = Math.max(...loud);
  // One size in the middle, a clear step up and down from it.
  const bodies = picked.map((point, index) => {
    const share = high > low ? (point.level - low) / (high - low) : 0.5;
    const turn = [0.35, 0.9, 0.55, 1, 0.45, 0.8, 0.3][index % 7];
    return { r: small * (0.042 + 0.062 * (0.55 * share + 0.45 * turn)) };
  });
  const room = bodies.reduce((sum, body) => sum + body.r * 2, 0);
  const gap = Math.max(4, (width * 0.9 - room) / Math.max(1, picked.length));
  let x = (width - (room + gap * (picked.length - 1))) / 2;
  return bodies.map((body, index) => {
    const at = x + body.r;
    x += body.r * 2 + gap;
    const lift = (index % 2 === 0 ? 1 : -1) * height * 0.105;
    return { x: at, y: height / 2 + lift, r: body.r };
  });
}

/** One stroke of the page: a line, a ring or a rounded outline. */
type Stroke = {
  length: number;
  tone: number;
  at: (t: number, across: number) => [number, number];
};

const TAU = Math.PI * 2;

function line(
  x: number,
  y: number,
  length: number,
  thick: number,
  tone: number,
): Stroke {
  return {
    length: length * Math.max(1, thick / 5),
    tone,
    at: (t, across) => [x + t * length, y + (across - 0.5) * thick],
  };
}

function ring(
  x: number,
  y: number,
  r: number,
  thick: number,
  share: number,
  tone: number,
): Stroke {
  return {
    length: TAU * r * share * Math.max(1, thick / 4),
    tone,
    at: (t, across) => {
      const angle = -Math.PI / 2 + t * share * TAU;
      const radius = r + (across - 0.5) * thick;
      return [x + Math.cos(angle) * radius, y + Math.sin(angle) * radius];
    },
  };
}

function outline(
  x: number,
  y: number,
  width: number,
  height: number,
  r: number,
  tone: number,
): Stroke {
  const straightX = width - 2 * r;
  const straightY = height - 2 * r;
  const corner = (Math.PI / 2) * r;
  const parts: [number, (t: number) => [number, number]][] = [
    [straightX, (t) => [x + r + t * straightX, y]],
    [
      corner,
      (t) => [
        x + width - r + Math.sin((t * Math.PI) / 2) * r,
        y + r - Math.cos((t * Math.PI) / 2) * r,
      ],
    ],
    [straightY, (t) => [x + width, y + r + t * straightY]],
    [
      corner,
      (t) => [
        x + width - r + Math.cos((t * Math.PI) / 2) * r,
        y + height - r + Math.sin((t * Math.PI) / 2) * r,
      ],
    ],
    [straightX, (t) => [x + width - r - t * straightX, y + height]],
    [
      corner,
      (t) => [
        x + r - Math.sin((t * Math.PI) / 2) * r,
        y + height - r + Math.cos((t * Math.PI) / 2) * r,
      ],
    ],
    [straightY, (t) => [x, y + height - r - t * straightY]],
    [
      corner,
      (t) => [
        x + r - Math.cos((t * Math.PI) / 2) * r,
        y + r - Math.sin((t * Math.PI) / 2) * r,
      ],
    ],
  ];
  const length = parts.reduce((sum, [size]) => sum + size, 0);
  return {
    length,
    tone,
    at: (t, across) => {
      let left = t * length;
      for (const [size, place] of parts) {
        if (left <= size) {
          const [px, py] = place(size > 0 ? left / size : 0);
          return [px + (across - 0.5) * 2, py + (across - 0.5) * 2];
        }
        left -= size;
      }
      return [x, y + r];
    },
  };
}

/** The box a report's page is drawn in, centred. */
export function pageBox(width: number, height: number) {
  const h = Math.min(height * 0.88, 330);
  const w = Math.min(width * 0.76, h * 1.28, 380);
  return { x: (width - w) / 2, y: (height - h) / 2, w, h };
}

/** A report's page in light: the score, what was said of it, three figures,
 *  the moments under each other. A shape, with no figures of its own. */
export function pageStrokes(width: number, height: number): Stroke[] {
  const { x, y, w, h } = pageBox(width, height);
  const R = Math.min(w * 0.13, h * 0.15);
  const thick = Math.max(4, R * 0.2);
  const cx = x + R + thick / 2;
  const cy = y + R + thick / 2;
  const left = cx + R + w * 0.085;
  const wide = x + w - left;
  const bar = Math.max(4, h * 0.02);
  const tileY = y + h * 0.42;
  const tileH = h * 0.19;
  const gap = w * 0.035;
  const tileW = (w - gap * 2) / 3;
  const rows = [0.73, 0.85, 0.97].map((part) => y + h * part);
  const dot = Math.max(3.5, h * 0.018);
  return [
    ring(cx, cy, R, thick, 0.78, 0),
    line(left, cy - R * 0.72, wide * 0.94, bar * 1.45, 4),
    line(left, cy, wide * 0.78, bar, 4),
    line(left, cy + R * 0.68, wide * 0.58, bar, 4),
    ...[0, 1, 2].flatMap((index): Stroke[] => {
      const tx = x + index * (tileW + gap);
      return [
        outline(tx, tileY, tileW, tileH, Math.min(12, tileH * 0.28), 1 + index),
        line(
          tx + tileW * 0.2,
          tileY + tileH * 0.5,
          tileW * 0.6,
          bar,
          1 + index,
        ),
      ];
    }),
    ...rows.flatMap((rowY, index): Stroke[] => [
      ring(x + dot, rowY, dot * 0.7, dot, 1, index),
      line(x + w * 0.1, rowY, w * [0.86, 0.7, 0.78][index], bar, 4),
    ]),
  ];
}

/** The outer threads and the middle one first: fewer of them stay balanced. */
const THREAD_ORDER = [0, 8, 4, 2, 6, 1, 7, 3, 5];

/** The part of the grains that lie on the threads; the rest is dust. */
const ON_THREADS = 0.8;

/**
 * How many of `count` grains to draw when a phone can only do `share` of them:
 * whole threads, so a picture gets calmer and no thread ends in the middle.
 */
export function fewerGrains(count: number, share: number) {
  if (share >= 1) return count;
  const each = Math.floor((count * ON_THREADS) / STRANDS);
  return Math.max(3, Math.round((share * count) / each)) * each;
}

/**
 * Every grain, GRAIN numbers each:
 *  0 x in the voice · 1 loudness there · 2 its thread (-1 to 1) · 3 what it is:
 *  0 on a thread, 1 dust around them, 2 the glow of a moment (one each)
 *  4 moment x · 5 moment y · 6 moment radius (0 on the thread between) · 7 tone
 *  8 page x · 9 page y · 10 how far down the page (0-1) · 11 tone
 *  12-15 four random numbers
 *  16 how loud its own voice is there (0-1): threads above the middle belong to
 *  the first voice, the others to everybody else
 */
export function voiceGrains(
  levels: readonly number[],
  width: number,
  height: number,
  count: number,
  turns?: readonly SpokenTurn[] | null,
): Float32Array<ArrayBuffer> {
  const spoken = speaking(turns);
  const random = repeatable(20261222);
  const grains = new Float32Array(count * GRAIN);
  const moments = voiceMoments(levels, width, height);
  const strokes = pageStrokes(width, height);
  const { y: top, h: tall } = pageBox(width, height);
  const inkLength = strokes.reduce((sum, stroke) => sum + stroke.length, 0);
  const areas = moments.map((moment) => moment.r ** 1.7);
  const area = areas.reduce((sum, value) => sum + value, 0);
  const perStrand = Math.floor((count * ON_THREADS) / STRANDS);
  for (let index = 0; index < count; index += 1) {
    const at = index * GRAIN;
    const turn = Math.floor(index / perStrand);
    const dust = turn >= STRANDS;
    const strand = THREAD_ORDER[turn] ?? 0;
    const along = dust
      ? random()
      : ((index % perStrand) + random() * 0.6) / perStrand;
    const place = along * (levels.length - 1);
    const from = Math.floor(place);
    const level =
      levels[from] +
      (levels[Math.min(levels.length - 1, from + 1)] - levels[from]) *
        (place - from);
    // The voice opens and closes softly at the two ends of the call.
    const edge = Math.min(1, Math.min(along, 1 - along) / 0.07);
    grains[at] = along * width;
    grains[at + 1] = level * (0.28 + 0.72 * edge * edge * (3 - 2 * edge));
    grains[at + 2] = dust
      ? (random() + random() + random() - 1.5) / 1.1
      : (strand / (STRANDS - 1)) * 2 - 1;
    grains[at + 3] = dust ? 1 : 0;
    const said = spoken?.[grains[at + 2] < 0 ? 0 : 1][Math.round(place)] ?? 1;
    grains[at + 16] = (0.04 + 0.96 * said) * (0.3 + 0.7 * grains[at + 1]);

    if (random() < 0.13 && moments.length > 1) {
      // The thread of the conversation, from one moment to the next.
      const pair = Math.min(
        moments.length - 2,
        Math.floor(random() * (moments.length - 1)),
      );
      const a = moments[pair];
      const b = moments[pair + 1];
      const t = random();
      const sag = Math.sin(t * Math.PI) * height * 0.05 * (pair % 2 ? -1 : 1);
      grains[at + 4] = a.x + (b.x - a.x) * t;
      grains[at + 5] = a.y + (b.y - a.y) * (t * t * (3 - 2 * t)) + sag;
      grains[at + 6] = 0;
      grains[at + 7] = 4;
    } else {
      let pick = random() * area;
      let body = 0;
      while (body < areas.length - 1 && pick > areas[body]) {
        pick -= areas[body];
        body += 1;
      }
      grains[at + 4] = moments[body].x;
      grains[at + 5] = moments[body].y;
      grains[at + 6] = moments[body].r;
      grains[at + 7] = body % 4;
    }

    let ink = random() * inkLength;
    let part = 0;
    while (part < strokes.length - 1 && ink > strokes[part].length) {
      ink -= strokes[part].length;
      part += 1;
    }
    const stroke = strokes[part];
    const [px, py] = stroke.at(Math.min(1, ink / stroke.length), random());
    grains[at + 8] = px;
    grains[at + 9] = py;
    grains[at + 10] = Math.min(1, Math.max(0, (py - top) / tall));
    grains[at + 11] = stroke.tone;

    grains[at + 12] = random();
    grains[at + 13] = random();
    grains[at + 14] = random();
    grains[at + 15] = random();
  }
  // The first grains of all are the moments' own glow, behind everything.
  moments.forEach((moment, index) => {
    const at = index * GRAIN;
    grains[at + 3] = 2;
    grains[at + 4] = moment.x;
    grains[at + 5] = moment.y;
    grains[at + 6] = moment.r;
    grains[at + 7] = index % 4;
  });
  return grains;
}
