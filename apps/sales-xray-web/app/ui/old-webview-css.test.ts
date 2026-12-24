import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { expect, it } from "vitest";

/* An Android phone can keep a WebView from before Chrome 111 for years. There a
   colour made with color-mix() of a token is lost whole (it falls to nothing,
   not to the rule before it), so a plain one must stand in an @supports not
   block: sheets were see-through and white words stood on no fill (Dec 2026). */

const APP = join(__dirname, "..");
const KIT = join(APP, "../../../packages/typescript/ui/src/kit");
const MISSING = "not (color: color-mix(in oklab, red, blue))";

type Rule = { at: string[]; selectors: string[]; body: string };

const flat = (text: string) => text.replace(/\s+/g, " ").trim();

/** Every rule of a stylesheet with the at-rules around it. */
function rules(css: string): Rule[] {
  const found: Rule[] = [];
  const open: string[] = [];
  let from = 0;
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (let at = 0; at < text.length; at += 1) {
    if (text[at] === ";" && !/[({][^)}]*$/.test(text.slice(from, at)))
      from = text.slice(from, at).includes(":") ? from : at + 1;
    if (text[at] === "{") {
      open.push(flat(text.slice(from, at)));
      from = at + 1;
    }
    if (text[at] === "}") {
      const head = open.pop() ?? "";
      const body = flat(text.slice(from, at));
      if (!head.startsWith("@") && body)
        found.push({
          at: [...open],
          selectors: head.split(/,(?![^(]*\))/).map(flat),
          body,
        });
      from = at + 1;
    }
  }
  return found;
}

const read = (path: string) => rules(readFileSync(path, "utf8"));
const plain = (rule: Rule) =>
  rule.at.some((at) => at === `@supports ${MISSING}`);

function sheets(folder: string): string[] {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    if (statSync(path).isDirectory())
      return /^(node_modules|classic|.*-fixture|xray-report)$/.test(name)
        ? []
        : sheets(path);
    return name.endsWith(".css") ? [path] : [];
  });
}

const value = (body: string, name: string) =>
  body
    .split(";")
    .map((line) => line.trim())
    .filter((line) => line.startsWith(`${name}:`))
    .at(-1)
    ?.slice(name.length + 1)
    .trim();

it("reads a rule, its selectors and the block around it", () => {
  expect(
    rules(
      `.a, .b:not(.c, .d) { color: white; } @supports ${MISSING} { .a { color: red } }`,
    ),
  ).toEqual([
    { at: [], selectors: [".a", ".b:not(.c, .d)"], body: "color: white;" },
    { at: [`@supports ${MISSING}`], selectors: [".a"], body: "color: red" },
  ]);
});

it("every token made with color-mix() has a plain one for an old WebView", () => {
  const all = read(join(KIT, "tokens/screen.css"));
  const names = (some: Rule[]) =>
    new Set(
      some.flatMap(({ body }) =>
        [...body.matchAll(/(--sx-[\w-]+):([^;]*)/g)]
          .filter(([, , of]) => of.includes("color-mix("))
          .map(([, name]) => name),
      ),
    );
  const mixed = names(all.filter((rule) => !plain(rule)));
  expect(mixed.size).toBeGreaterThan(20);
  const given = all.filter(plain).map(({ body }) => body);
  expect(given.join()).not.toContain("color-mix(");
  // A dimmed page behind a sheet is a nicety; the sheet itself is solid.
  mixed.delete("--sx-scrim");
  expect(
    [...mixed].filter(
      (name) => !given.some((body) => body.includes(`${name}:`)),
    ),
  ).toEqual([]);
});

it("the springs are a plain curve where linear() is not known", () => {
  const plainCurve = read(join(KIT, "tokens/screen.css")).find(({ at }) =>
    at.includes("@supports not (transition-timing-function: linear(0, 1))"),
  );
  expect(plainCurve?.body).toContain("--sx-spring: var(--sx-ease-out)");
  expect(plainCurve?.body).toContain("--sx-spring-calm: var(--sx-ease-out)");
});

it("light words never stand on a fill an old WebView has lost", () => {
  const LIGHT =
    /^(white|var\(--(sx-gloss-ink|sx-accent-ink|lx-on-teal|lx-film-text)\))( !important)?$/;
  const wrong = [...sheets(APP), ...sheets(KIT)]
    // The call report's own sheets are left as they are.
    .filter(
      (path) => !/^(report-|acquisition-|call-)/.test(relative(APP, path)),
    )
    .flatMap((path) => {
      const all = read(path);
      const kept = new Set(
        all
          .filter((rule) => plain(rule) && rule.body.includes("background"))
          .flatMap(({ selectors }) => selectors),
      );
      return (
        all
          .filter((rule) => !rule.at.some((at) => at.startsWith("@supports")))
          .filter(({ body }) => {
            const ground = value(body, "background");
            const ink = value(body, "color");
            // A tint of nothing leaves what is under it; only a fill is lost.
            const fill = ground?.replace(
              /color-mix\([^()]*(\([^()]*\)[^()]*)*transparent \)|color-mix\([^()]*(\([^()]*\)[^()]*)*transparent\)/g,
              "",
            );
            return (
              !!ink &&
              LIGHT.test(ink) &&
              !!ground?.includes("color-mix(") &&
              /color-mix\(|var\(/.test(fill ?? "")
            );
          })
          .flatMap(({ selectors }) => selectors)
          .filter((selector) => !kept.has(selector))
          // A later rule of the same selector may have taken the fill away.
          .filter((selector) =>
            all
              .filter(
                (rule) =>
                  !plain(rule) &&
                  rule.selectors.includes(selector) &&
                  value(rule.body, "background"),
              )
              .at(-1)
              ?.body.includes("color-mix("),
          )
          .map((selector) => `${relative(APP, path)}: ${selector}`)
      );
    });
  expect(wrong).toEqual([]);
});

it.each([
  ["leads/work-views.module.css", ".head", "background-color"],
  ["leads/app-card.module.css", ".saveBar", "background"],
  [
    "shell/lightbox-shell.module.css",
    ".barAdd[data-float]::before",
    "background",
  ],
  [
    "ui/side-selector.module.css",
    '.selector[data-tone="home"]::before',
    "background",
  ],
  ["dashboard/floor-sides.module.css", ".sides::before", "background"],
  [
    "dashboard/outcome-tiles.module.css",
    '.periods > [role="group"] > span',
    "background",
  ],
  ["ui/sx-tokens.css", ':root:root[data-theme="dark"]', "--lx-paper"],
])("%s: %s keeps a plain ground", (file, selector, name) => {
  const rule = read(join(APP, file)).find(
    (one) => plain(one) && one.selectors.includes(selector),
  );
  expect(value(rule?.body ?? "", name)).toBeTruthy();
  expect(rule?.body).not.toContain("color-mix(");
});
