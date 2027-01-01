/**
 * Where everything on the board stands and where the eye sees it. One set of
 * sums for the 3D (board-scene.ts), the drawing without 3D and the prices over
 * both, so nothing moves when the one takes the other's place.
 *
 * You stand in the middle. Where the distance is known, a company stands that
 * far and that way (north is away from you); two that would stand in each other
 * are moved apart, which is why the words say "about". One without a distance
 * stands at the rim, outside every ring. Where hardly any is known, they stand
 * in a bow by price. As tall as the price, counted from nothing.
 */
import type { MarketOn, Rival } from "./market-client";
import {
  against,
  byPrice,
  countedBy,
  middle,
  type Against,
} from "./market-words";

export const DISC = 10;
export const HALF = 0.8;
const TALLEST = 6.4;
const FLAT = 0.42;
const EDGE = 8.5;
/** How far the rings go where one without a distance stands outside them. */
const INNER = 6.9;
const RIM = 9;
const APART = 2.9;
const VIEW = 24;
const PITCH = (36 * Math.PI) / 180;
const LOOK_Y = 1.2;

export type Stand = Readonly<{
  id: string;
  x: number;
  z: number;
  tall: number;
  kind: "you" | Against;
}>;
export type Board = Readonly<{
  stands: readonly Stand[];
  rings: readonly Readonly<{ radius: number; km: number }>[];
}>;
export type Point = Readonly<{ x: number; y: number; far: number }>;

/** With more than this on the board, a price stands right over its own or not. */
const FULL = 8;

const RINGS = [2, 5, 10, 20, 40, 60];

export function boardOf(market: MarketOn): Board {
  const ours = market.asks?.price ?? null;
  const rivals = byPrice(market.rivals, ours);
  const unit = countedBy(rivals, ours);
  const holds = (rival: Rival) => rival.price?.unit === unit;
  const most = Math.max(
    ours ? middle(ours) : 0,
    ...rivals.map((rival) =>
      holds(rival) && rival.price ? middle(rival.price) : 0,
    ),
    1,
  );
  const tall = (price: number) => Math.max(FLAT, (price / most) * TALLEST);
  const placed = rivals.filter((rival) => rival.at);
  const map = placed.length > 0 && placed.length * 2 >= rivals.length;
  const farthest = Math.max(...placed.map((rival) => rival.at?.km ?? 0), 0);
  const outer = RINGS.find((km) => km >= farthest) ?? 60;
  const reach = map && placed.length < rivals.length ? INNER : EDGE;
  const spots: (Spot & { rival: Rival; from: number; to: number })[] =
    rivals.map((rival, at) => {
      if (map && rival.at) {
        const way = (rival.at.turn * Math.PI) / 180;
        const out = Math.max(APART, (rival.at.km / outer) * reach);
        const [x, z] = [out * Math.sin(way), -out * Math.cos(way)];
        return { rival, x, z, from: APART, to: reach };
      }
      // A bow behind you, from the lowest price on the left to the highest.
      const step = rivals.length > 1 ? at / (rivals.length - 1) : 0.5;
      const way = Math.PI * (1.16 - 1.32 * step);
      const [x, z] = [7 * Math.cos(way), 1.6 - 6.6 * Math.sin(way)];
      return map
        ? { rival, x, z, from: RIM, to: RIM }
        : { rival, x, z, from: APART, to: EDGE };
    });
  // Never two in one place, nor on top of you.
  for (let round = 0; round < 40; round += 1)
    for (let one = 0; one < spots.length; one += 1) {
      for (let two = one + 1; two < spots.length; two += 1)
        push(spots[one], spots[two]);
      const { x, z, from, to } = spots[one];
      const out = Math.hypot(x, z) || 0.01;
      const want = Math.min(to, Math.max(from, out));
      spots[one].x = (x / out) * want;
      spots[one].z = (z / out) * want;
    }
  return {
    stands: [
      {
        id: "you",
        x: 0,
        z: 0,
        tall: ours ? tall(middle(ours)) : 3,
        kind: "you",
      },
      ...spots.map(({ rival, x, z }) => ({
        id: rival.id,
        x,
        z,
        tall: holds(rival) && rival.price ? tall(middle(rival.price)) : FLAT,
        kind: against(rival, ours),
      })),
    ],
    rings: map
      ? [outer / 2, outer].map((km) => ({ km, radius: (km / outer) * reach }))
      : [],
  };
}

type Spot = { x: number; z: number };
function push(one: Spot, two: Spot) {
  const [x, z] = [two.x - one.x || 0.01, two.z - one.z];
  const apart = Math.hypot(x, z);
  if (apart >= APART) return;
  const by = (APART - apart) / 2 / apart;
  one.x -= x * by;
  one.z -= z * by;
  two.x += x * by;
  two.z += z * by;
}

/** The camera for a box of this size: the whole disc and the tallest on it. */
export function cameraFor(width: number, height: number) {
  const half = Math.tan((VIEW / 2) * (Math.PI / 180));
  const aspect = width / Math.max(1, height);
  const far = Math.max((DISC + 0.7) / (half * aspect), 9.7 / half);
  return {
    view: VIEW,
    far,
    y: LOOK_Y + far * Math.sin(PITCH),
    z: far * Math.cos(PITCH),
    lookY: LOOK_Y,
  };
}

/** Where a point of the turned board lies in the box, in pixels. */
export function project(
  [x, y, z]: readonly [number, number, number],
  turn: number,
  width: number,
  height: number,
): Point {
  const { far } = cameraFor(width, height);
  const across = x * Math.cos(turn) + z * Math.sin(turn);
  const near = -x * Math.sin(turn) + z * Math.cos(turn);
  const up = y - LOOK_Y;
  const depth = far - near * Math.cos(PITCH) - up * Math.sin(PITCH);
  const rise = up * Math.cos(PITCH) - near * Math.sin(PITCH);
  const scale = height / 2 / Math.tan((VIEW / 2) * (Math.PI / 180)) / depth;
  return {
    x: width / 2 + across * scale,
    y: height / 2 - rise * scale,
    far: depth,
  };
}

/** How the board lies at first: the turn that hides the fewest pillars and
 *  prices behind each other. A bow by price only sways: its order is what it
 *  says. */
export function restOf({ stands, rings }: Board): number {
  const [wide, high] = [390, 330];
  let best = { turn: 0, over: Infinity };
  const most = rings.length ? 34 : 6;
  for (let step = 0; step <= most; step += 1)
    for (const turn of step ? [step * 0.09, -step * 0.09] : [0]) {
      const labels = labelsOf(stands, turn, wide, high);
      const seen = stands.map((stand) => ({
        foot: project([stand.x, 0, stand.z], turn, wide, high),
        top: project([stand.x, stand.tall, stand.z], turn, wide, high),
        price: labels.get(stand.id),
      }));
      let over = step * 0.3;
      // Straight over its pillar is best; moved up it needs a second look.
      for (const { top, price } of seen)
        if (price) over += Math.max(0, top.y - 14 - price.y) * 0.4;
      for (const one of seen)
        for (const two of seen) {
          if (one === two) continue;
          const across = Math.abs(one.foot.x - two.foot.x);
          // One pillar stands behind another.
          if (one.foot.far > two.foot.far) {
            const down = one.foot.y - (two.top.y - 22);
            if (across < 36 && down > 0)
              over += ((36 - across) * Math.min(down, 60)) / 60;
          }
          // One price finds no room, or lies on another's pillar.
          if (!one.price) {
            over += 400 / seen.length;
            continue;
          }
          const beside = Math.abs(one.price.x - two.foot.x);
          if (
            beside < 44 &&
            one.price.y > two.top.y - 6 &&
            one.price.y - 14 < two.foot.y
          )
            // On one behind it, it is still read as its own.
            over += (44 - beside) * (two.foot.far > one.foot.far ? 0.35 : 0.7);
        }
      if (over < best.over) best = { turn, over };
    }
  return best.turn;
}

/** The prices over the pillars. The one in front and you always have theirs; of
 *  the others the nearest first, and one that finds no room of its own is left
 *  out: a tap or the list says it. `wide` is how much room a price needs. */
export function labelsOf(
  stands: readonly Stand[],
  turn: number,
  width: number,
  height: number,
  {
    chosen = null,
    wide = () => 59,
  }: { chosen?: string | null; wide?: (id: string) => number } = {},
): Map<string, Point> {
  const high = 19;
  const kept = new Map<string, Point>();
  const rank = (id: string) => (id === chosen ? 0 : id === "you" ? 1 : 2);
  const top = stands
    .map((stand) => ({
      id: stand.id,
      at: project([stand.x, stand.tall + 0.35, stand.z], turn, width, height),
    }))
    .sort((one, two) => rank(one.id) - rank(two.id) || two.at.y - one.at.y);
  for (const { id, at } of top) {
    const half = wide(id) / 2;
    const x = Math.min(width - half, Math.max(half, at.x));
    const hit = (y: number) =>
      [...kept].find(
        ([other, { x: there, y: line }]) =>
          Math.abs(there - x) < half + wide(other) / 2 + 3 &&
          Math.abs(line - y) < high,
      )?.[1];
    let y = Math.max(high, at.y - 4);
    // Once a line higher; further up it would stand over somebody else, and on a
    // full board even that reads as another one's price.
    const over = hit(y);
    const always = rank(id) < 2;
    if (over && (always || stands.length <= FULL))
      y = over.y - high < high ? over.y + high : over.y - high;
    if (!always && (hit(y) || Math.abs(at.y - y) > 2 * high)) continue;
    kept.set(id, { ...at, x, y });
  }
  return kept;
}
