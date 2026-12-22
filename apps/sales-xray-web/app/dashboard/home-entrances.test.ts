import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

// 22 Dec 2026: what Home has read is on screen within 300 ms, never dim or
// half faded for longer. Each entrance that starts unseen is timed here, its
// own wait included.
const FILES = [
  "smart-home.module.css",
  "seller-home.module.css",
  "my-past-day.module.css",
  "home-lead.module.css",
  "lead-meta.module.css",
  "team-floor.module.css",
];
const LIMIT = 300;

const css = (file: string) =>
  readFileSync(join(process.cwd(), "app/dashboard", file), "utf8").replace(
    /\/\*[\s\S]*?\*\//g,
    "",
  );

/** The entrances (keyframes whose first frame is unseen) of one file. */
const entrances = (text: string) =>
  [...text.matchAll(/@keyframes\s+([\w-]+)\s*\{\s*from\s*\{([^}]*)\}/g)]
    .filter(([, , from]) => /opacity:\s*0\s*;/.test(from))
    .map(([, name]) => name);

it.each(FILES)("shows everything within 300 ms: %s", (file) => {
  const text = css(file);
  const names = entrances(text);
  const slow: string[] = [];
  for (const [, name, ms, wait = "0"] of text.matchAll(
    /animation:\s*([\w-]+)\s+(\d+)ms(?:\s+(\d+)ms)?/g,
  ))
    if (names.includes(name) && Number(ms) + Number(wait) > LIMIT)
      slow.push(`${name} ${ms}ms after ${wait}ms`);
  expect(slow).toEqual([]);
});
