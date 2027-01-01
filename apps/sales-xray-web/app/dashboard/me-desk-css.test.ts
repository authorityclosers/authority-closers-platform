import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";

const sheet = (file: string) =>
  readFileSync(
    resolve(process.cwd(), `app/dashboard/${file}.module.css`),
    "utf8",
  ).replace(/\s+/g, " ");

// A day with one card, or only the quiet "No tasks today": it takes the row.
it("never leaves an empty half beside one card (team-floor)", () => {
  expect(sheet("team-floor")).toMatch(
    /\.mineBlock:not\( ?:has\(> section:not\(\[data-quiet\]\) ~ section:not\(\[data-quiet\]\)\) ?\) \{ --mine-span: 1 \/ -1; \} :global\(html\[data-ui="calm"\]\) \.mineBlock > :not\(dialog\) \{ grid-column: var\(--mine-span, auto\);/,
  );
});

// Home's plates (home-rail.tsx) on a computer: one alone has the whole row.
it("never leaves an empty half beside one plate", () => {
  expect(sheet("home-rail")).toContain(
    ".rail[data-one] .strip { grid-template-columns: minmax(0, 1fr); } .rail[data-one] .plate[data-plate] { grid-row: 1; grid-column: 1; }",
  );
});
