/**
 * Where each person of "Six closest people" stands: the one measure for the
 * flat cards (CSS) and the 3D ones (three.js), so the 3D arrives over the flat
 * cards without anything moving. The eye looks straight ahead from a little
 * above, so upright edges stay upright and the front card's words stay sharp.
 *
 * `pos` is how far the arc is turned, in people: 0 has the first in front, 1.5
 * is between the second and the third. From three people on it goes round.
 */
export type ArcLook = {
  /** A card in CSS pixels. */
  card: { w: number; h: number };
  /** The middle of the front card, and the point the eye looks at. */
  front: { x: number; y: number };
  eye: { x: number; y: number };
  /** The eye's distance from the front card, in pixels. */
  far: number;
  /** The arc: its radius, a person's share of it, how much a card turns. */
  radius: number;
  step: number;
  turn: number;
  wide: boolean;
  /** How many places right of the front stand whole; the next one waits unseen. */
  room: number;
};

const SHAPE = 0.766;
/** A card's height in the drawing's units, how far the third one reaches, and
 *  the second. */
const TALL = 2.35;
const THREE_WIDE = 5;
const TWO_WIDE = 3.8;
/** The smallest card whose words are still read across a desk, of three, and
 *  of two. */
const READ = 300;
const READ_TWO = 250;

export function arcLook(width: number, height: number, wide: boolean): ArcLook {
  // On a computer three people stand whole. Where they would be too small to
  // read, two take the width, or one; the next comes when it is turned to:
  // nobody is cut by the page's edge.
  const fits = (reach: number) => ((width - 44) / reach) * TALL;
  const room =
    !wide || fits(THREE_WIDE) >= READ
      ? Infinity
      : fits(TWO_WIDE) >= READ_TWO
        ? 1
        : 0;
  const h = wide
    ? Math.min(
        height * 0.8,
        400,
        room ? (width * 0.44) / SHAPE : (width - 60) / SHAPE,
        room ? fits(room === 1 ? TWO_WIDE : THREE_WIDE) : READ,
      )
    : Math.min(height * 0.9, (width * 0.6) / SHAPE);
  const w = h * SHAPE;
  // One of the drawing's units: a card is 2.35 of them high.
  const unit = h / TALL;
  const front = {
    x: wide ? w / 2 + Math.min(28, width * 0.03) : width / 2,
    y: height / 2,
  };
  return {
    card: { w, h },
    front,
    eye: { x: front.x + (wide ? unit * 1.5 : 0), y: front.y - unit * 0.5 },
    far: unit * (wide ? 7.9 : 7),
    radius: unit * (wide ? 6.4 : 3.4),
    step: wide ? 0.325 : 0.62,
    turn: 0.8,
    wide,
    room,
  };
}

/** From this many on, the arc has no end. */
const ROUND = 3;
/** On a computer who has had their turn leaves by the left, this far out. */
const LEFT = 0.75;

const modulo = (value: number, by: number) => ((value % by) + by) % by;

/** Places from the front: 0 in front, 1 next to the right, -1 to the left. */
export function placeOf(
  index: number,
  pos: number,
  people: number,
  wide: boolean,
): number {
  if (people < ROUND) return index - pos;
  const back = wide ? LEFT : people / 2;
  return modulo(index - pos + back, people) - back;
}

/** Where an open arc may stop: one with ends stops at them. */
export const heldPos = (pos: number, people: number): number =>
  people < ROUND ? Math.min(people - 1, Math.max(0, pos)) : pos;

/** Who is in front when it rests there. */
export const frontAt = (pos: number, people: number): number =>
  people ? modulo(Math.round(pos), people) : 0;

/** The nearest way round from `pos` to a person. */
export function wayTo(index: number, pos: number, people: number): number {
  if (people < ROUND) return index;
  const from = Math.round(pos);
  let by = modulo(index - from, people);
  if (by > people / 2) by -= people;
  return from + by;
}

export type ArcSpot = {
  x: number;
  z: number;
  /** Radians. */
  ry: number;
  /** 1 seen, 0 gone: at the arc's two open ends. */
  seen: number;
  /** 1 in front, 0 from the next place on. */
  lit: number;
};

const part = (value: number) => Math.min(1, Math.max(0, value));

export function spotOf(
  place: number,
  people: number,
  { radius, step, turn, wide, room }: ArcLook,
): ArcSpot {
  const angle = place * step;
  const seen = wide
    ? part((place + LEFT) / 0.6) *
      part((room + 0.4 - place) / 0.4) *
      (people < ROUND ? 1 : part((people - LEFT - place) / 0.6))
    : people < ROUND
      ? 1
      : part((people / 2 - Math.abs(place)) / 0.3);
  return {
    x: Math.sin(angle) * radius,
    z: Math.cos(angle) * radius - radius,
    ry: angle * turn,
    seen,
    lit: part(1 - Math.abs(place)),
  };
}

/** How far a finger goes, in pixels, for one person. */
export function dragOf(look: ArcLook): number {
  const next = spotOf(1, 9, look);
  return (next.x * look.far) / (look.far - next.z);
}

/** Where the arc settles once let go at `pos` with that speed (people a
 *  second): on a person, at most one further than the finger brought it. */
export function settleAt(pos: number, speed: number, people: number): number {
  const flung = Math.max(-1, Math.min(1, speed * 0.18));
  return heldPos(Math.round(pos + flung), people);
}
