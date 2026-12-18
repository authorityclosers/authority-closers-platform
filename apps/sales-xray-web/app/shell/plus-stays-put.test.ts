import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const css = readFileSync(
  join(process.cwd(), "app/shell/lightbox-shell.module.css"),
  "utf8",
);

/** The floating +'s own rule on a phone: the one that fixes it to the corner. */
const plus = [...css.matchAll(/\.barAdd\[data-float\] \{([^}]*)\}/g)]
  .map((match) => match[1].replace(/\/\*[\s\S]*?\*\//g, ""))
  .find((rule) => rule.includes("position: fixed"));

// Owner, 18 Dec 2026: "Something glitched on this screen" moved the + up by
// 130 px, then again as the card folded. The card stands clear of the + instead.
it("keeps the floating + in its corner when a notice card comes, folds or goes", () => {
  expect(plus).toBeDefined();
  expect(plus).toContain("var(--lx-bottom-nav-h)");
  expect(plus).not.toContain("--sx-corner-h");
});

it("stays a bar the corner cards rise above: fixed, with a bottom", () => {
  expect(plus).toMatch(/position: fixed;/);
  expect(plus).toMatch(/bottom: calc\(/);
});
