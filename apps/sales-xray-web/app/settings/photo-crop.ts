/**
 * How a profile photo is cut square and scaled on the device before it is
 * sent (owner, 10 Dec 2026: profile pictures "don't show well").
 *
 * - Faces sit in the upper part of a portrait photo, so a tall photo keeps
 *   more of its top than its bottom; a centred cut took off foreheads and
 *   left faces low in the circle. Wide photos stay centred.
 * - A phone photo is 3,000-4,000 px across. One canvas step down to a few
 *   hundred pixels skips most of the pixels and leaves jagged, grainy faces,
 *   so the photo is halved step by step with high-quality smoothing.
 * - It is sent at 512 px; the server scales it once to its stored 256 px
 *   (enough for an 80 px avatar on a 3x screen).
 */

export type Crop = Readonly<{ x: number; y: number; side: number }>;

/** Share of a tall photo's extra height cut from the top (the rest from the bottom). */
export const PORTRAIT_TOP_SHARE = 0.3;

/** The square kept from a width x height photo. */
export function squareCrop(width: number, height: number): Crop {
  const side = Math.min(width, height);
  return {
    x: Math.round((width - side) / 2),
    y: Math.round(
      (height - side) * (height > width ? PORTRAIT_TOP_SHARE : 0.5),
    ),
    side,
  };
}

/** The sizes the square passes through: halving, never below the target. */
export function downscaleSteps(side: number, target: number): number[] {
  const steps: number[] = [];
  let size = side;
  while (size / 2 >= target) {
    size = Math.floor(size / 2);
    steps.push(size);
  }
  if (steps[steps.length - 1] !== target) steps.push(target);
  return steps;
}
