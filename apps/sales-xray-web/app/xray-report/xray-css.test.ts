/**
 * A report on a computer says each thing once. A phone's report keeps every
 * line it has, so both rules stand from 900 px on.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const css = readFileSync(join(__dirname, "xray.module.css"), "utf8");

/** The rules inside each `min-width: 900px` block. */
const computer = css
  .split("@media (min-width: 900px) {")
  .slice(1)
  .map((block) => block.slice(0, block.indexOf("\n}\n")))
  .join("\n");

it.each([
  '.statMeter[data-kind="time"] + .statSub',
  '[data-xray-coach-score="pending"] > .scoreBadge',
])("leaves out %s on a computer only", (selector) => {
  expect(computer).toContain(selector);
  expect(css.split(selector)).toHaveLength(2);
});
