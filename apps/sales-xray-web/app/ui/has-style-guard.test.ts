import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { expect, it } from "vitest";

/* A rule that looks at [style] inside :has() makes the browser style the whole
   page again on every inline style written anywhere: each row's depth, each
   frame of a scroll. On a small phone that takes the frames a scroll needs (24 Dec
   2026). Say the state in an attribute of its own instead. */

const APP = join(__dirname, "..");
const KIT = join(APP, "../../../packages/typescript/ui/src");

function sheets(folder: string): string[] {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    if (statSync(path).isDirectory())
      return name === "node_modules" ? [] : sheets(path);
    return name.endsWith(".css") ? [path] : [];
  });
}

/** What stands inside every :has( … ) of a stylesheet, nested ones too. */
function insideHas(css: string): string[] {
  const found: string[] = [];
  for (let at = css.indexOf(":has("); at >= 0; at = css.indexOf(":has(", at)) {
    at += 5;
    let depth = 1;
    let end = at;
    while (depth > 0 && end < css.length) {
      if (css[end] === "(") depth += 1;
      if (css[end] === ")") depth -= 1;
      end += 1;
    }
    found.push(css.slice(at, end - 1));
  }
  return found;
}

it("reads the inside of a :has(), nested too", () => {
  expect(insideHas("a:has(b):not(:has([c][style*='d'])) e {}")).toEqual([
    "b",
    "[c][style*='d']",
  ]);
});

it("no rule asks for an inline style inside :has()", () => {
  const files = [...sheets(APP), ...sheets(KIT)];
  expect(files.length).toBeGreaterThan(50);
  const wrong = files.flatMap((file) =>
    insideHas(readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, ""))
      .filter((inside) => inside.includes("[style"))
      .map((inside) => `${relative(APP, file)}: ${inside}`),
  );
  expect(wrong).toEqual([]);
});
