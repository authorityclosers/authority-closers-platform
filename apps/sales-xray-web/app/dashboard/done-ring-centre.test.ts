import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

// Dipak, 18 Dec 2026: Home's Done today icons were not centred in their
// circles. The ring grows to 44 px on a phone; its 40 px svg must fill it,
// or the circle sits in the top-left corner and the icon 2 px off its middle.
const css = readFileSync(
  join(process.cwd(), "app/dashboard/smart-home.module.css"),
  "utf8",
);

it("draws the Done today ring's circle across its whole box", () => {
  expect(css).toMatch(
    /\.ring > svg \{[^}]*inset: 0;[^}]*width: 100%;[^}]*height: 100%;/,
  );
});
