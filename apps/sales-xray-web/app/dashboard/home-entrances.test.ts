import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

// 22 Dec 2026: what Home has read is on screen within 300 ms, never dim or
// half faded for longer. Each entrance that starts unseen is timed here, its
// own wait included, and the waits of the rules after it that let its parts in
// one by one (`animation-delay`).
const FILES = [
  "smart-home.module.css",
  "seller-home.module.css",
  "my-past-day.module.css",
  "home-lead.module.css",
  "lead-meta.module.css",
  "team-floor.module.css",
  "sales-home.module.css",
  "revenue.module.css",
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

/** The shared durations ("--sx-dur-page: 280ms"), as first set. */
const tokens = new Map<string, string>();
for (const [, name, ms] of readFileSync(
  join(process.cwd(), "../../packages/typescript/ui/src/kit/tokens/screen.css"),
  "utf8",
).matchAll(/(--sx-dur-[\w-]+):\s*(\d+ms)/g))
  if (!tokens.has(name)) tokens.set(name, ms);

/** Each entrance of the file that is not over in time. */
function slow(text: string): string[] {
  const names = entrances(text);
  const late: string[] = [];
  let last: { name: string; ms: number } | null = null;
  for (const [, name, timing, wait] of text
    .replace(/var\((--sx-dur-[\w-]+)\)/g, (all, key) => tokens.get(key) ?? all)
    .matchAll(/animation:\s*([\w-]+)([^;]*);|animation-delay:\s*(\d+)ms/g)) {
    if (name) {
      const [ms = 0, own = 0] = [...timing.matchAll(/(?<![\w.])(\d+)ms/g)].map(
        ([, value]) => Number(value),
      );
      last = names.includes(name) ? { name, ms } : null;
      if (last && ms + own > LIMIT) late.push(`${name} ${ms}ms after ${own}ms`);
    } else if (last && last.ms + Number(wait) > LIMIT)
      late.push(`${last.name} ${last.ms}ms after ${wait}ms`);
  }
  return late;
}

it("counts a shared duration and a later rule's wait", () => {
  const rise = "@keyframes rise { from { opacity: 0; } }";
  expect(slow(`${rise} .a { animation: rise 280ms ease both; }`)).toEqual([]);
  expect(
    slow(
      `${rise} .a { animation: rise var(--sx-dur-page) both; } .b { animation-delay: 50ms; }`,
    ),
  ).toEqual(["rise 280ms after 50ms"]);
  expect(
    slow(
      `${rise} .a { animation: rise 240ms cubic-bezier(0, 1, 0, 1) 120ms; }`,
    ),
  ).toEqual(["rise 240ms after 120ms"]);
});

it.each(FILES)("shows everything within 300 ms: %s", (file) => {
  expect(slow(css(file))).toEqual([]);
});
