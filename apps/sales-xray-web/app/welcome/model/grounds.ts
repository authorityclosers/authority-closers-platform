/**
 * The ground of each trade: what is drawn on the table top and what grows on
 * it. The drawing is made on the phone, so no picture is loaded for it.
 */
import { INK, type Kit } from "./kit";
import type { Theme, World } from "./trades";
import { ROAD, TABLE } from "./view";

type Draw = CanvasRenderingContext2D;
type Paint = (c: Draw, w: number, h: number, dark: boolean) => void;

/** Drawing size for one unit of the table. */
export const PAINT_SCALE = 104;

function dice(seed: number): (from: number, to: number) => number {
  let at = seed;
  return (from, to) => {
    at = (at * 16807) % 2147483647;
    return from + ((to - from) * at) / 2147483647;
  };
}

/** Short strokes of close colours: grass, straw, sand, worn stone. */
const strokes = (
  c: Draw,
  w: number,
  h: number,
  colours: readonly string[],
  count: number,
  [short, long]: readonly [number, number],
  thick = 1.6,
) => {
  const roll = dice(11);
  c.lineCap = "round";
  c.lineWidth = thick;
  const each = Math.ceil(count / colours.length);
  for (const colour of colours) {
    c.strokeStyle = colour;
    c.beginPath();
    for (let i = 0; i < each; i++) {
      const x = roll(0, w);
      const y = roll(0, h);
      const l = roll(short, long);
      const a = roll(0, Math.PI);
      c.moveTo(x, y);
      c.lineTo(x + Math.cos(a) * l, y - Math.sin(a) * l);
    }
    c.stroke();
  }
};

const fill = (c: Draw, w: number, h: number, colour: string) => {
  c.fillStyle = colour;
  c.fillRect(0, 0, w, h);
};

const tiles = (
  c: Draw,
  w: number,
  h: number,
  size: number,
  colours: readonly string[],
  gap: string,
) => {
  const roll = dice(23);
  fill(c, w, h, gap);
  for (let y = 0, row = 0; y < h; y += size, row++)
    for (let x = row % 2 ? -size / 2 : 0; x < w; x += size) {
      c.fillStyle = colours[Math.floor(roll(0, colours.length - 0.001))];
      c.fillRect(x + 1.5, y + 1.5, size - 3, size - 3);
    }
};

const grass: Paint = (c, w, h) => {
  fill(c, w, h, "#5a8f3d");
  strokes(
    c,
    w,
    h,
    ["#4a7d31", "#6ea64a", "#5f9840", "#83b85a", "#527f38"],
    15000,
    [5, 12],
  );
};

const PAINTS: Readonly<Record<World, Paint>> = {
  property: grass,
  // An exercise book: blue lines and the red margin.
  coaching: (c, w, h) => {
    fill(c, w, h, "#fbf3df");
    c.fillStyle = "#8fbbe8";
    for (let y = 46; y < h; y += 46) c.fillRect(0, y, w, 4);
    c.fillStyle = "#ee7a6c";
    c.fillRect(w * 0.088, 0, 5, h);
    c.fillRect(w * 0.088 + 12, 0, 5, h);
  },
  // Wet stone after the rain: the umbrella has a reason.
  insurance: (c, w, h) => {
    tiles(c, w, h, 78, ["#8fa6cf", "#9ab0d6", "#869dc7"], "#7389b4");
    const roll = dice(5);
    for (let i = 0; i < 16; i++) {
      const x = roll(0.06, 0.96) * w;
      const y = roll(0.45, 0.96) * h;
      const r = roll(14, 34);
      c.fillStyle = "rgba(214,230,255,0.55)";
      c.beginPath();
      c.ellipse(x, y, r, r * 0.62, 0, 0, 7);
      c.fill();
      c.strokeStyle = "rgba(255,255,255,0.8)";
      c.lineWidth = 2.5;
      c.beginPath();
      c.ellipse(x, y, r * 0.55, r * 0.33, 0, 0, 7);
      c.stroke();
    }
  },
  // A bank's court: deep green marble with a gold line.
  loans: (c, w, h) => {
    tiles(c, w, h, 104, ["#1f6f62", "#247a6c", "#1b6559"], "#15574d");
    c.strokeStyle = "#e9b652";
    c.lineWidth = 7;
    c.beginPath();
    c.roundRect(38, 38, w - 76, h - 76, 96);
    c.stroke();
  },
  // Dry, bright land.
  solar: (c, w, h) => {
    fill(c, w, h, "#e0b565");
    strokes(
      c,
      w,
      h,
      ["#d3a552", "#ecc67c", "#c99a49", "#f3d594"],
      9000,
      [3, 9],
    );
  },
  // A circuit board.
  software: (c, w, h, dark) => {
    fill(c, w, h, dark ? "#10283a" : "#274a68");
    const roll = dice(41);
    c.lineWidth = 5;
    c.lineCap = "round";
    c.lineJoin = "round";
    for (let i = 0; i < 46; i++) {
      const colour = ["#2dd4bf", "#4f9be8", "#2aa9b8"][i % 3];
      let x = Math.round(roll(0, 26)) * 36;
      let y = Math.round(roll(0, 22)) * 36;
      c.strokeStyle = colour;
      c.globalAlpha = 0.8;
      c.beginPath();
      c.moveTo(x, y);
      for (let k = 0; k < 3; k++) {
        const long = Math.round(roll(1, 4)) * 36;
        if (k % 2) y += roll(0, 1) < 0.5 ? long : -long;
        else x += roll(0, 1) < 0.5 ? long : -long;
        c.lineTo(x, y);
      }
      c.stroke();
      c.fillStyle = "#ffc65c";
      c.globalAlpha = 1;
      c.beginPath();
      c.arc(x, y, 9, 0, 7);
      c.fill();
    }
  },
  // The sound runs out over the ground in rings.
  marketing: (c, w, h) => {
    const colours = ["#ff8a5c", "#ffa06f", "#ffb685", "#ffcb9e", "#ffdcb8"];
    fill(c, w, h, colours[4]);
    for (let i = 13; i >= 0; i--) {
      c.fillStyle = colours[i % 5];
      c.beginPath();
      c.arc(w * 0.33, h * 0.33, 70 + i * 62, 0, 7);
      c.fill();
    }
  },
  // Clean mint tiles.
  clinic: (c, w, h) =>
    tiles(c, w, h, 62, ["#bfe6d9", "#cceee3", "#b4dfd1"], "#a5d3c4"),
  // A works yard: concrete and a yellow line.
  factory: (c, w, h) => {
    tiles(c, w, h, 156, ["#a3a9a8", "#abb1b0", "#9ca3a2"], "#8d9493");
    strokes(c, w, h, ["#959c9b", "#b5bbb9"], 2600, [2, 6]);
    const band = 34;
    c.save();
    c.beginPath();
    c.roundRect(26, 26, w - 52, h - 52, 108);
    c.roundRect(26 + band, 26 + band, w - 52 - 2 * band, h - 52 - 2 * band, 82);
    c.clip("evenodd");
    fill(c, w, h, "#ffc12e");
    c.strokeStyle = "#2a2f31";
    c.lineWidth = 22;
    for (let x = -h; x < w + h; x += 62) {
      c.beginPath();
      c.moveTo(x, 0);
      c.lineTo(x + h, h);
      c.stroke();
    }
    c.restore();
  },
  neutral: (c, w, h) =>
    tiles(c, w, h, 92, ["#d6d1c5", "#dedacf", "#cec9bc"], "#bdb7a9"),
};

/** Draws a world's ground on a canvas of its own. */
export function paintGround(world: World | null, theme: Theme) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(TABLE.width * PAINT_SCALE);
  canvas.height = Math.round(TABLE.depth * PAINT_SCALE);
  const c = canvas.getContext("2d");
  if (c)
    (world ? PAINTS[world] : grass)(
      c,
      canvas.width,
      canvas.height,
      theme === "dark",
    );
  return canvas;
}

/** Side of the ground under its edge. */
export const EDGES: Readonly<Record<World, string>> = {
  property: "#4e6f3c",
  coaching: "#e9dcc0",
  insurance: "#6d83ad",
  loans: "#144f46",
  solar: "#b98d43",
  software: "#0e2231",
  marketing: "#e87748",
  clinic: "#93c4b4",
  factory: "#858c8b",
  neutral: "#aea899",
};

/** The road has to stand out from its ground. */
export const ROADS: Readonly<Record<World, string>> = {
  property: "#efe4cd",
  coaching: "#ffb463",
  insurance: "#f4ead6",
  loans: "#efdcae",
  solar: "#fbf3df",
  software: "#d9ecf2",
  marketing: "#fffaf0",
  clinic: "#ffffff",
  factory: "#ece5d6",
  neutral: "#93a9a3",
};

const insideTable = (x: number, z: number, margin: number) => {
  const { width, depth, corner } = TABLE;
  const ax = Math.abs(x) - (width / 2 - corner);
  const az = Math.abs(z) - (depth / 2 - corner);
  const reach = corner - margin;
  if (ax < 0 || az < 0)
    return Math.abs(x) < width / 2 - margin && Math.abs(z) < depth / 2 - margin;
  return ax * ax + az * az < reach * reach;
};

const nearPath = (x: number, z: number) =>
  ROAD.some(([sx, sz], i) => {
    const [nx, nz] = ROAD[Math.min(i + 1, ROAD.length - 1)];
    for (let t = 0; t <= 1; t += 0.125)
      if (Math.hypot(sx + (nx - sx) * t - x, sz + (nz - sz) * t - z) < 0.5)
        return true;
    return false;
  });

const grows = (x: number, z: number) =>
  insideTable(x, z, 0.08) &&
  !(x > -3.5 && x < 0.5 && z > -3 && z < 0.4) &&
  !nearPath(x, z);

type Tree = readonly [x: number, z: number, size: number, colour: string];
const PLANTS: Readonly<Record<World, readonly Tree[]>> = {
  property: [
    [-3.9, 1.75, 0.92, INK.leaf],
    [-3.72, 0.65, 0.68, INK.leafLight],
    [3.75, -2.95, 1.12, INK.leaf],
    [2.55, -3.1, 0.82, INK.leafLight],
  ],
  coaching: [
    [3.75, -2.9, 1.0, INK.leaf],
    [-3.95, 1.4, 0.75, INK.leafLight],
  ],
  insurance: [
    [3.75, -2.95, 1.05, INK.leaf],
    [-3.95, 1.6, 0.8, INK.leafLight],
  ],
  loans: [[3.8, -2.95, 0.9, INK.leafLight]],
  solar: [
    [3.85, -2.95, 0.8, "#8aa04a"],
    [-3.95, 1.5, 0.62, "#8aa04a"],
  ],
  software: [],
  marketing: [[3.8, -2.95, 0.85, INK.leafLight]],
  clinic: [
    [3.75, -2.95, 1.0, INK.leaf],
    [-3.95, 1.1, 0.78, INK.leafLight],
  ],
  factory: [[3.75, -2.95, 0.85, INK.leaf]],
  neutral: [
    [3.75, -2.95, 1.0, INK.leaf],
    [-3.95, 1.3, 0.78, INK.leafLight],
  ],
};

export function buildPlants(kit: Kit, world: World | null): void {
  const y = TABLE.top - 0.01;
  if (!world || world === "property")
    kit.tufts("#6fa24a", 1100, grows, y, [TABLE.width, TABLE.depth]);
  if (world === "solar")
    kit.tufts("#d9ad55", 420, grows, y, [TABLE.width, TABLE.depth]);
  for (const [x, z, size, colour] of PLANTS[world ?? "property"])
    kit.tree(x, z, size, colour);
}
