import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const css = readFileSync(
  join(process.cwd(), "app/shell/settings-menu.module.css"),
  "utf8",
);

// Staging, 18 Dec 2026: the three buttons are as wide as their own words, so an
// email of 40 letters above them widened the sheet and pushed Sign out away.
it("never lets a long email or name widen the You sheet", () => {
  const top = css.match(/\.who\[data-quick\] > \.whoTop \{([^}]*)\}/)?.[1];
  expect(top).toMatch(/[^-]width: 0;/);
  expect(top).toMatch(/min-width: 100%;/);
});
