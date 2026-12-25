/**
 * Where the reception desk stands in the company's world, and the camera on
 * it, as plain sums. The object's top and the table's lower edge are always
 * inside the box: the size follows from the box, nothing is guessed.
 */
import type { World } from "../../welcome/model/trades";
import { CAMERA, TABLE, type Point } from "../../welcome/model/view";

/** The desk itself, in the scene's own measure. */
export const DESK = {
  width: 6.3,
  height: 2.5,
  depth: 1.15,
  at: [0.62, TABLE.top, 1.62] as Point,
  /** As the camera stands: its front is seen straight on. */
  turn: CAMERA.around,
} as const;
/** Two rows of four places in its front. */
export const CELL = {
  columns: 4,
  rows: 2,
  width: 1.36,
  height: 0.76,
  gap: 0.1,
} as const;
/** The lamp's light, the highest part on the desk. */
export const LAMP: Point = [-2.55, DESK.height + 1.12, -0.05];
export const LAMP_SIZE = 0.34;
/** The customer who asks, in front of the desk. */
export const CUSTOMER = [-0.35, 1.75] as const;

/** The company's own object steps back: the desk is the hero here. */
export const standsBack = (world: World | null) => ({
  share: world === "property" ? 0.66 : 0.8,
  by: 0.62,
});

/** wide: the whole table; desk: the desk large, the table may leave at the
 *  sides; far: between them, for a low box. */
export type Look = "wide" | "desk" | "far";
export type DeskShown = Readonly<{
  /** The eight places, in their order. */
  lit: readonly boolean[];
  /** The place that is asked for now. */
  here: number | null;
  /** The AI answers, or is being taught: the lamp is on. */
  lamp: boolean;
  /** Customers in front of the desk, 0 to 5. */
  people: number;
  /** New questions on the counter, 0 to 2. */
  asks: number;
  /** Things in the tray, 0 to 9. */
  papers: number;
  look: Look;
}>;

/** A point as the eye sees it: how far beside and above the middle. */
type Seen = readonly [beside: number, above: number];
export type Extent = Readonly<{
  top: number;
  bottom: number;
  left: number;
  right: number;
  deskLeft: number;
  deskRight: number;
}>;
/** One unit of `Seen` in pixels, and where the middle lies in the box. */
export type Framing = Readonly<{ scale: number; x: number; y: number }>;

export const EDGE = 8;
/** A box this wide has room for all of it (a computer). */
export const ROOMY = 560;
const LOW = 320;

export function seen([px, py, pz]: Point): Seen {
  const { around, above, away, target } = CAMERA;
  const x = px - target[0];
  const y = py - target[1];
  const z = pz - target[2];
  const flat = x * Math.sin(around) + z * Math.cos(around);
  const right = x * Math.cos(around) - z * Math.sin(around);
  const up = y * Math.cos(above) - flat * Math.sin(above);
  const deep = away - (y * Math.sin(above) + flat * Math.cos(above));
  return [right / deep, up / deep];
}

/** A point of the desk in the scene. */
export function onDesk([x, y, z]: Point): Point {
  const { at, turn } = DESK;
  return [
    at[0] + x * Math.cos(turn) + z * Math.sin(turn),
    at[1] + y,
    at[2] - x * Math.sin(turn) + z * Math.cos(turn),
  ];
}

/** The middle of a place in the desk's front, on the desk. */
export function cellAt(index: number): Point {
  const { columns, width, height, gap } = CELL;
  const column = index % columns;
  const row = Math.floor(index / columns);
  return [
    (column - (columns - 1) / 2) * (width + gap),
    1.02 + ((row ? -1 : 1) * (height + gap)) / 2,
    DESK.depth / 2 + 0.012,
  ];
}

/** The outline of the table's tray, where it stands on the page. */
function tray(): Point[] {
  const margin = 0.17;
  const r = TABLE.corner + margin;
  const x = TABLE.width / 2 + margin - r;
  const z = TABLE.depth / 2 + margin - r;
  return Array.from({ length: 48 }, (_, i) => {
    const turn = (i / 48) * Math.PI * 2;
    const [c, s] = [Math.cos(turn), Math.sin(turn)];
    return [Math.sign(c) * x + c * r, 0, Math.sign(s) * z + s * r] as const;
  });
}

/** Everything that has to be inside, with the object's own points. */
export function extentOf(object: Iterable<Point>): Extent {
  let top = seen(
    onDesk([LAMP[0], LAMP[1] + LAMP_SIZE, LAMP[2] - LAMP_SIZE]),
  )[1];
  for (const point of object) top = Math.max(top, seen(point)[1]);
  const table = tray().map(seen);
  const half = DESK.width / 2 + 0.17;
  const front = DESK.depth / 2 + 0.23;
  return {
    top,
    bottom: Math.min(...table.map(([, up]) => up)),
    left: Math.min(...table.map(([x]) => x)),
    right: Math.max(...table.map(([x]) => x)),
    deskLeft: seen(onDesk([-half, DESK.height + 0.12, front]))[0],
    deskRight: seen(onDesk([half, DESK.height + 0.12, front]))[0],
  };
}

export function frameFor(
  extent: Extent,
  width: number,
  height: number,
  look: Look,
): Framing {
  const { top, bottom, left, right, deskLeft, deskRight } = extent;
  const roomy = width > ROOMY;
  const whole = (width - EDGE * 2) / (right - left);
  const desk = (width * 0.76) / (deskRight - deskLeft);
  const near =
    roomy || look === "wide" ? 0 : look === "far" || height < LOW ? 0.5 : 1;
  const scale = Math.min(
    (height - EDGE * 2) / (top - bottom),
    whole + (Math.max(desk, whole) - whole) * near,
  );
  const table = (left + right) / 2;
  const middle = table + ((deskLeft + deskRight) / 2 - table) * near;
  const free = height - EDGE * 2 - (top - bottom) * scale;
  return {
    scale,
    x: width / 2 - middle * scale,
    // A tall screen: the desk stands low, near its question.
    y:
      height -
      EDGE -
      free * (roomy ? 0.5 : look === "wide" ? 0.2 : 0) +
      bottom * scale,
  };
}

/** A point of the scene in the box's own pixels. */
export function spotIn({ scale, x, y }: Framing, point: Point) {
  const [beside, above] = seen(point);
  return { x: x + beside * scale, y: y - above * scale };
}

/** Where a place of the desk stands, and how wide. */
export function cellIn(framing: Framing, index: number) {
  const [x, y, z] = cellAt(index);
  const half = CELL.width / 2;
  const a = spotIn(framing, onDesk([x - half, y, z]));
  const b = spotIn(framing, onDesk([x + half, y, z]));
  return {
    x: (a.x + b.x) / 2,
    y: (a.y + b.y) / 2,
    width: Math.hypot(b.x - a.x, b.y - a.y),
  };
}

/** Under whom the question's card has its tip. */
export const customerIn = (framing: Framing) =>
  spotIn(framing, onDesk([CUSTOMER[0], 0, CUSTOMER[1]]));
