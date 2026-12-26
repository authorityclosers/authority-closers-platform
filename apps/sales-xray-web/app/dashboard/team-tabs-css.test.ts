import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const css = readFileSync(
  join(process.cwd(), "app/dashboard/team-floor.module.css"),
  "utf8",
);
/** What the plain rules for a class say of its layer; the last one wins. */
const layer = (name: string) =>
  Number(
    [...css.matchAll(new RegExp(`\\n\\.${name} \\{([^}]*)\\}`, "g"))]
      .map((rule) => /z-index:\s*(-?\d+)/.exec(rule[1])?.[1])
      .filter(Boolean)
      .at(-1) ?? 0,
  );

// 26 Dec 2026: the deck's room for its cards' shadow lay over the upper half
// of "Today" and "Calls" and took their taps. They come after it on the page,
// so the same layer is enough to stand above it.
it("keeps the deck's tabs above the deck, so they take the tap", () => {
  expect(layer("topTrack")).toBe(1);
  expect(layer("topDots")).toBeGreaterThanOrEqual(layer("topTrack"));
});
