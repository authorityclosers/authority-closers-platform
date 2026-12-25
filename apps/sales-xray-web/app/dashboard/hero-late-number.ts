/**
 * The big number of "Call these first" and where it stands: one measure for the
 * flat drawing (layers of outline in CSS) and the 3D one (three.js), so the 3D
 * arrives over the flat number without it moving.
 */
import { GLYPHS } from "./hero-late-glyphs";

/** The figures' own height above the line, in the outlines' units. */
const TALL = 745;
/** How deep the figures are cut. */
export const DEPTH = 230;
/** A hair between two figures. */
const GAP = 6;

export type NumberGlyph = { d: string; x: number };

/** "1,284" as outlines side by side. */
export function numberGlyphs(count: number): {
  glyphs: NumberGlyph[];
  /** All of it, in the outlines' units. */
  width: number;
} {
  const text = new Intl.NumberFormat("en-IN").format(
    Math.max(0, Math.round(count)),
  );
  let x = 0;
  const glyphs = [...text].map((figure) => {
    const { d, w } = GLYPHS[figure];
    const at = { d, x };
    x += w + GAP;
    return at;
  });
  return { glyphs, width: x - GAP };
}

export type NumberLook = {
  /** Pixels for one unit of the outlines. */
  size: number;
  /** The eye's distance from the number's middle, in pixels. */
  far: number;
  /** Radians: leaning back a little and turned to the words. */
  rx: number;
  ry: number;
};

export function numberLook(
  width: number,
  height: number,
  units: number,
  wide: boolean,
): NumberLook {
  const ry = wide ? 0.36 : -0.42;
  const rx = wide ? 0.08 : 0.1;
  // Turned, it is as wide as its front and its side together.
  const across = units * Math.cos(ry) + DEPTH * Math.sin(Math.abs(ry));
  const up = TALL + DEPTH * 0.32;
  const size = Math.min(
    (height * (wide ? 0.78 : 0.8)) / up,
    (width * 0.82) / across,
  );
  return { size, far: Math.max(620, height * 2.1), rx, ry };
}

/** The number's middle, in the outlines' units. */
export const middleOf = (units: number) => ({ x: units / 2, y: TALL / 2 });
