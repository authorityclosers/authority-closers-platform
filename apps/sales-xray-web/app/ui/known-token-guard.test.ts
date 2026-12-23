import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

/**
 * A colour, a shadow or a size asked for by a name that nobody gives is no
 * colour at all: the browser drops the whole line without a word. On 23 Dec
 * 2026 twenty lines were like that (menus without a shadow, yesterday's grey
 * drawn green). Every `var(--name)` without a fallback must have its name set
 * somewhere: in a stylesheet, or by the code that draws the page.
 */
const APP = join(dirname(fileURLToPath(import.meta.url)), "..");
const KIT = join(APP, "../../../packages/typescript/ui/src");
const ROOT = join(APP, "../../..");

/** Set by the Academy's own pages, which draw these pieces too. */
const ELSEWHERE = new Set(["--theme-success-text"]);

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory())
      return name === "node_modules" ? [] : files(path);
    return /\.(css|tsx?)$/.test(name) && !/\.test\.tsx?$/.test(name)
      ? [path]
      : [];
  });
}

it("asks for no colour, shadow or size by a name nobody sets", () => {
  const given = new Set(ELSEWHERE);
  const asked: { name: string; where: string }[] = [];
  for (const path of [...files(APP), ...files(KIT)]) {
    const text = readFileSync(path, "utf8").replace(
      /\/\*[\s\S]*?\*\//g,
      (note) => note.replace(/[^\n]/g, " "),
    );
    for (const [, name] of text.matchAll(/(--[a-zA-Z][\w-]*)\s*:/g))
      given.add(name);
    if (!path.endsWith(".css")) {
      // Set by the code: a style object's key, setProperty, a font's variable.
      for (const [, name] of text.matchAll(/["'`](--[a-zA-Z][\w-]*)["'`]/g))
        given.add(name);
      continue;
    }
    for (const match of text.matchAll(/@property\s+(--[\w-]+)/g))
      given.add(match[1]);
    for (const match of text.matchAll(/var\(\s*(--[a-zA-Z][\w-]*)\s*\)/g))
      asked.push({
        name: match[1],
        where: `${relative(ROOT, path).split(sep).join("/")}:${
          text.slice(0, match.index).split("\n").length
        }`,
      });
  }
  expect(asked.length).toBeGreaterThan(1000);
  expect(
    asked
      .filter(({ name }) => !given.has(name))
      .map(({ name, where }) => `${where} asks for ${name}`),
  ).toEqual([]);
  // Every file of the app is read: slow where the whole suite runs at once.
}, 30_000);
