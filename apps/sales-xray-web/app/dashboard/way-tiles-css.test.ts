import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";

const rule = (file: string, selector: string) => {
  const css = readFileSync(resolve(process.cwd(), file), "utf8");
  const start = css.indexOf(`\n${selector} {`);
  return css.slice(start, css.indexOf("}", start));
};

// 26 Dec 2026, on a computer: "Performance" ran out of its tile.
it("gives each Go deeper tile at least the width of its longest word", () => {
  expect(rule("app/dashboard/sales-home.module.css", ".wayTiles")).toContain(
    "flex-wrap: wrap",
  );
  expect(
    rule("app/dashboard/sales-home.module.css", ".wayTiles > li"),
  ).toContain("min-width: min-content");
  // A size container would make that width nought.
  expect(
    rule("app/dashboard/sales-home.module.css", ".wayTiles > li"),
  ).not.toContain("container-type");
});

// A company's trade and city ran into the next column.
it("keeps a company's second line inside its column", () => {
  const file = "app/prospects/prospects.module.css";
  expect(rule(file, ".companyOpen > *")).toContain("max-width: 100%");
  expect(rule(file, ".companyOpen .prospectSub")).toContain(
    "white-space: normal",
  );
});
