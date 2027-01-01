import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const read = (path: string) =>
  readFileSync(join(process.cwd(), "app", path), "utf8");

it("gives everything one taps in the company app 48, and only there", () => {
  const css = read("styles.css");
  const rule = /html\[data-sx-company\] button \{([^}]*)\}/.exec(css)?.[1];
  expect(rule).toMatch(/min-width: 48px/);
  expect(rule).toMatch(/min-height: 48px/);
});
it.each(["company-door.module.css", "calls/company-calls.module.css"])(
  "keeps no smaller height of its own in %s",
  (path) => {
    const heights = [...read(path).matchAll(/min-height: (\d+)px/g)].map(
      ([, px]) => Number(px),
    );
    expect(heights.length).toBeGreaterThan(0);
    expect(Math.min(...heights)).toBeGreaterThanOrEqual(48);
  },
);
