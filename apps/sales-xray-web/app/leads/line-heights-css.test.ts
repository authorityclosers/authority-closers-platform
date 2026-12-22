import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, it } from "vitest";

const root = join(process.cwd(), "app/leads");

// A line-height token is a plain number (20 / 14), so "height: var(--sx-
// leading-20)" is no height at all: the browser drops it without a word. The
// size of a line is the text's size times the token, or 1lh.
it("never uses a line-height token alone as a height", () => {
  const sheets = readdirSync(root, { recursive: true })
    .map(String)
    .filter((file) => file.endsWith(".module.css"));
  expect(sheets.length).toBeGreaterThan(10);
  const dead = sheets.flatMap((file) =>
    readFileSync(join(root, file), "utf8")
      .split("\n")
      .flatMap((line, index) =>
        /^\s*(?:min-|max-)?(?:height|block-size): var\(--sx-leading-/.test(line)
          ? [`${file}:${index + 1}`]
          : [],
      ),
  );
  expect(dead).toEqual([]);
});
