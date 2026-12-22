import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

/**
 * Inside Settings the accent is a fill: Home's deep green, the same in light
 * and dark. Words and icons in green stand on the page or a card, so they take
 * --sx-primary-ink, which is that same green in light and turns light in dark.
 */
const folder = join(process.cwd(), "app/settings");
const sheets = readdirSync(folder, { recursive: true, encoding: "utf8" })
  .filter((name) => name.endsWith(".css"))
  .sort();

it("writes green words and icons in Settings with the ink that turns light in dark", () => {
  expect(sheets.length).toBeGreaterThan(10);
  const dark = sheets.flatMap((name) =>
    readFileSync(join(folder, name), "utf8")
      .split("\n")
      .flatMap((line, index) =>
        /^\s+color:\s*var\(--sx-accent\)/.test(line)
          ? [`${name}:${index + 1}`]
          : [],
      ),
  );
  expect(dark).toEqual([]);
});
