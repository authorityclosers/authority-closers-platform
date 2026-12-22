import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

import { depthFor } from "./lead-depth";

const css = readFileSync(
  join(process.cwd(), "app/leads/leads.module.css"),
  "utf8",
);
/** The @media a rule stands in: the last one opened before it. */
const mediaOf = (rule: string) => {
  const at = css.indexOf(rule);
  expect(at).toBeGreaterThan(-1);
  const start = css.lastIndexOf("@media", at);
  return css.slice(start, css.indexOf("{", start));
};

it("keeps the leads in the middle of the screen at full size, the edges a little smaller", () => {
  expect(depthFor(0).scale).toBe(1);
  expect(depthFor(0.4).scale).toBe(1);
  expect(depthFor(1).scale).toBeCloseTo(0.94);
  expect(depthFor(-1).scale).toBeCloseTo(0.94);
});

// 900 px, 22 Dec 2026: the last rows of a computer's list stood 6 and 12 px to
// the right of the others. Its rows share one card; a phone's are cards.
it("gives that depth to a phone's cards only, and to nobody who turned motion off", () => {
  const media = mediaOf("scale: var(--lead-scale, 1)");
  expect(media).toContain("(max-width: 899.98px)");
  expect(media).toContain("(prefers-reduced-motion: no-preference)");
});
