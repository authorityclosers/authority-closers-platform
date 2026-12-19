import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, it } from "vitest";

const read = (file: string) => readFileSync(join(__dirname, file), "utf8");

// 19 Dec 2026: on a computer the Inbound | Cold switch was an 11 px strip, so an
// owner with everyone on Cold saw an empty desk. The box around the switch is
// display: contents, so the row must size the switch itself, at every width.
it("gives the Inbound | Cold switch the row's width on every screen", () => {
  const css = read("leads.module.css");
  const rule = css.indexOf(
    '.sideRow > [data-sx-feature="leads_mode"] > * {\n  flex: 1;',
  );
  expect(rule).toBeGreaterThan(-1);
  // Not inside a media query: the line starts at the margin.
  expect(css[rule - 1]).toBe("\n");
  expect(read("leads-page.tsx")).toMatch(
    /data-sx-feature="leads_mode"\s+style=\{\{ display: "contents" \}\}/,
  );
});
