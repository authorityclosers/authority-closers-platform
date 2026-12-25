/**
 * The one camera of the model world, as plain sums. The live scene, the still
 * pictures and the words laid over them all ask here, so a price typed over a
 * still stands exactly where the live plate stands.
 */
import type { World } from "./trades";

export type Point = readonly [x: number, y: number, z: number];
export type Spot = readonly [left: number, top: number];

/** Size of the table top and the height of the ground on it. */
export const TABLE = { width: 9, depth: 7.8, corner: 1.25, top: 0.55 } as const;

/** The soft shadow the table throws on the page, darkest in the middle. */
export const SHADOW = {
  width: TABLE.width * 1.5,
  depth: TABLE.depth * 1.55,
  middle: 0.2,
  strength: { dark: 0.85, light: 0.4 },
  /** How dark it is at `t` of the way from the middle to its end. */
  at: (t: number) => (1 - t) ** 2 * (1 + 2 * t),
} as const;

/** The picture's own shape; the scene is always seen whole inside its box. */
export const FRAME = { width: 360, height: 310 } as const;

export const CAMERA = {
  fov: 18,
  around: 0.5,
  above: 0.66,
  away: 37.4,
  target: [0, 1.78, 0] as Point,
} as const;

/** The six stones, from the first enquiry to the sale at the door. */
export const STONES: readonly (readonly [x: number, z: number])[] = [
  [3.2, 3.28],
  [1.97, 3.42],
  [0.93, 2.83],
  [1.83, 1.62],
  [2.03, 0.22],
  [1.28, -0.62],
];
/** The road runs in from the table's edge, over the stones, to the door. */
export const ROAD: readonly (readonly [x: number, z: number])[] = [
  [4.12, 3.0],
  ...STONES,
  [0.5, -1.15],
];
export const STONE_TOP = TABLE.top + 0.15;

/** A flat board with words on it: its middle, size and turn. */
export type Board = Readonly<{
  at: Point;
  width: number;
  height: number;
  /** Turn about the upright line, in radians. */
  turn: number;
  /** Lean back, in radians. */
  lean?: number;
}>;

export const PRICE_BOARD: Board = {
  at: [-1.55, TABLE.top + 0.98, 3.28],
  width: 3.1,
  height: 1.12,
  turn: 0.5,
};

/** Where each world carries the company's name. */
export const NAME_BOARDS: Readonly<Record<World, Board>> = {
  property: { at: [-1.5, 5.98, -0.06], width: 3.1, height: 0.74, turn: 0 },
  coaching: { at: [-1.5, 1.05, 0.2], width: 2.9, height: 0.62, turn: 0 },
  insurance: { at: [-1.5, 1.02, 0.42], width: 2.7, height: 0.62, turn: 0 },
  loans: { at: [-1.5, 3.17, 0.13], width: 3.1, height: 0.58, turn: 0 },
  solar: { at: [-1.5, 1.72, 0.14], width: 2.9, height: 0.62, turn: 0 },
  software: {
    at: [-1.5, 3.36, -2.6],
    width: 3.5,
    height: 0.58,
    turn: 0,
    lean: 0.2,
  },
  marketing: { at: [-1.5, 1.02, 0.28], width: 3.1, height: 0.62, turn: 0 },
  clinic: { at: [-1.5, 2.1, 0.2], width: 3.1, height: 0.62, turn: 0 },
  factory: { at: [-1.5, 1.86, 0.2], width: 3.0, height: 0.6, turn: 0 },
  neutral: { at: [-1.5, 3.02, 0.12], width: 3.1, height: 0.72, turn: 0 },
};

/** Where the camera stands. */
export function eye(): Point {
  const { around, above, away, target } = CAMERA;
  return [
    target[0] + Math.sin(around) * Math.cos(above) * away,
    target[1] + Math.sin(above) * away,
    target[2] + Math.cos(around) * Math.cos(above) * away,
  ];
}

/** The upright opening angle that shows the whole frame in a box of this
    shape, as `object-fit: contain` does for the still. */
export function fovFor(width: number, height: number): number {
  const half = Math.tan((CAMERA.fov * Math.PI) / 360);
  const frame = FRAME.width / FRAME.height;
  const box = width / Math.max(1, height);
  return (Math.atan(half * Math.max(1, frame / box)) * 360) / Math.PI;
}

/** A point of the scene in the box's own pixels. */
export function project(point: Point, width: number, height: number): Spot {
  const { around, above, away, target } = CAMERA;
  const x = point[0] - target[0];
  const y = point[1] - target[1];
  const z = point[2] - target[2];
  const flat = x * Math.sin(around) + z * Math.cos(around);
  const right = x * Math.cos(around) - z * Math.sin(around);
  const up = y * Math.cos(above) - flat * Math.sin(above);
  const deep = away - (y * Math.sin(above) + flat * Math.cos(above));
  const scale =
    height /
    (2 * Math.tan((fovFor(width, height) * Math.PI) / 360) * Math.max(1, deep));
  return [width / 2 + right * scale, height / 2 - up * scale];
}

/** The four corners of a board: top left, top right, bottom right, bottom
    left. */
export function boardCorners(board: Board): Point[] {
  const { at, width, height, turn, lean = 0 } = board;
  return [
    [-1, 1],
    [1, 1],
    [1, -1],
    [-1, -1],
  ].map(([sx, sy]) => {
    const x = (sx * width) / 2;
    const y = (sy * height) / 2;
    const back = -y * Math.sin(lean);
    return [
      at[0] + x * Math.cos(turn) + back * Math.sin(turn),
      at[1] + y * Math.cos(lean),
      at[2] - x * Math.sin(turn) + back * Math.cos(turn),
    ] as const;
  });
}

/** The stones in the box's pixels, for words laid beside them. */
export function stoneSpots(width: number, height: number): Spot[] {
  return STONES.map(([x, z]) => project([x, STONE_TOP, z], width, height));
}

/** The stone for step `index` of a path with `count` steps (six stones). */
export function stoneOf(index: number, count: number): number {
  if (count < 2) return 0;
  const at = Math.round((index / (count - 1)) * (STONES.length - 1));
  return Math.min(STONES.length - 1, Math.max(0, at));
}

/**
 * Lays a flat `width` x `height` drawing on a board, as an SVG `matrix(...)`
 * in the frame's own units. The lens is long, so a board is a leaning
 * rectangle to within a pixel.
 */
export function layOn(board: Board, width: number, height: number): string {
  return lay(boardCorners(board), width, height);
}

/** The same for the table's soft shadow, which lies flat. */
export function layShadow(size: number): string {
  const { width, depth, middle } = SHADOW;
  const corners = [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ].map(
    ([x, z]) => [middle + (x * width) / 2, -0.03, (z * depth) / 2] as const,
  );
  return lay(corners, size, size);
}

function lay(corners: readonly Point[], width: number, height: number): string {
  const [a, b, c, d] = corners.map((corner) =>
    project(corner, FRAME.width, FRAME.height),
  );
  const cells = [0, 1].map((axis) => ({
    // Both edges of a pair, so the small error is shared.
    across: (b[axis] - a[axis] + c[axis] - d[axis]) / (2 * width),
    down: (d[axis] - a[axis] + c[axis] - b[axis]) / (2 * height),
    middle: (a[axis] + b[axis] + c[axis] + d[axis]) / 4,
  }));
  const [x, y] = cells;
  const from = (cell: (typeof cells)[number]) =>
    cell.middle - (cell.across * width) / 2 - (cell.down * height) / 2;
  return `matrix(${[x.across, y.across, x.down, y.down, from(x), from(y)]
    .map((cell) => +cell.toFixed(5))
    .join(" ")})`;
}
