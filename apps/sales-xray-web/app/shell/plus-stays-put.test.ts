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
  expect(plus).not.toContain("--sx-corner-top");
});

it("stays a bar the corner cards rise above: fixed, with a bottom", () => {
  expect(plus).toMatch(/position: fixed;/);
  expect(plus).toMatch(/bottom: calc\(/);
});

// Owner, 18 Dec 2026: on a phone no notice moves or grows the page, so the room
// a page keeps (--sx-corner-h) is never set there. What floats above a card
// reads where the card reaches instead (--sx-corner-top).
it.each([
  ["the slow-network line", "app/shell/slow-network.module.css"],
  ["the first-call guide", "app/guide.module.css"],
])("keeps %s above a notice card on a phone", (_, file) => {
  const words = readFileSync(join(process.cwd(), file), "utf8").replace(
    /\/\*[\s\S]*?\*\//g,
    "",
  );
  expect(words).toContain("var(--sx-corner-top, 0px)");
  expect(words).not.toContain("--sx-corner-h");
});
