/**
 * Spec section 33, mobile usability, as rules on the stylesheet (the
 * screenshots at 363 x 735, text x1.3, light and dark, check the rest): no
 * sideways scroll, words wrap instead of being cut, every tap target is at
 * least 44 px, focus shows, colour comes from the theme's tokens and text
 * scales with the phone's font size.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const css = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "ask-dipak.module.css"),
  "utf8",
).replace(/\/\*[\s\S]*?\*\//g, "");

/** The declarations of every rule whose selector list is exactly this, in order. */
function rule(selector: string): string {
  const found = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(
    ([, head]) => head.trim() === selector,
  );
  if (!found.length) throw new Error(`no rule ${selector}`);
  return found.map(([, , body]) => body).join(";");
}

const px = (body: string, property: string) => {
  const value = body.match(new RegExp(`(?:^|[;\\s])${property}:\\s*(\\d+)px`));
  return value ? Number(value[1]) : null;
};

it("cuts no words and never scrolls sideways", () => {
  expect(css).not.toMatch(
    /text-overflow|line-clamp|overflow-x:\s*(auto|scroll)/,
  );
  expect(rule(".root")).toMatch(/overflow-wrap:\s*anywhere/);
  // Full-width rows include their padding and border, as in the sample.
  expect(rule(".root,\n.root *,\n.root *::before,\n.root *::after")).toMatch(
    /box-sizing:\s*border-box/,
  );
  // Two columns that shrink with the phone, never a fixed width.
  expect(rule(".topicGrid")).toMatch(
    /grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/,
  );
  expect(css).not.toMatch(/(?:^|[;\s])(min-)?width:\s*(3\d\d|[4-9]\d\d)px/);
  expect(css).not.toMatch(/position:\s*fixed/);
});

it.each([
  [".tool", "height"],
  [".breadcrumb", "min-height"],
  [".see", "min-height"],
  [".searchHome,\n.searchField", "min-height"],
  [".topicCard", "min-height"],
  [".entry", "min-height"],
  [".questionRow", "min-height"],
  [".mcq", "min-height"],
  [".fold", "min-height"],
  [".mark", "height"],
  [".heroSaved", "height"],
  [".continueGo", "min-height"],
  [".root .missionAsk", "min-height"],
  [".situation", "min-height"],
  [".topicTile", "min-height"],
  [".introToggle", "min-height"],
  [".check", "height"],
  [".related", "min-height"],
  [".smallBtn", "min-height"],
])("gives %s a tap target of at least 44 px", (selector, property) => {
  const body = rule(selector);
  expect(px(body, property)).toBeGreaterThanOrEqual(44);
  if (property === "height")
    expect(px(body, "width")).toBeGreaterThanOrEqual(44);
});

it("shows where the keyboard is", () => {
  expect(rule(".root :where(a, button, input):focus-visible")).toMatch(
    /outline:\s*2px solid var\(--xr-green\)/,
  );
});

it("colours from the theme's tokens only, so light and dark both read", () => {
  expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|\b(rgb|rgba|hsl|hsla)\(/i);
  const used = new Set(
    [...css.matchAll(/var\((--[\w-]+)\)/g)].map(([, name]) => name),
  );
  // The page's own --ad-* only carry the theme's colours and Ask Dipak's
  // type steps (redesign, 17 Nov 2026), each set once on .root.
  for (const name of used)
    expect(name).toMatch(
      /^--(sx|xr)-|^--lx-leading-devanagari$|^--ad-(tone(-soft)?|mint|accent|memory|example|bar-top)$/,
    );
  const own = rule(".root").match(/--ad-[\w-]+:\s*[^;]+/g) ?? [];
  for (const set of own)
    expect(set).toMatch(
      /^--ad-(mint|accent|memory|example):\s*var\(--(sx|xr)-[\w-]+\)$/,
    );
  // The sample's green, as the app's green: selected, saved and done.
  expect(rule(".mcq.selected")).toContain("var(--xr-green)");
  expect(rule(".mark.active")).toContain("var(--xr-green)");
  expect(rule(".check.done::before")).toContain("var(--xr-green)");
});

it("colours a topic by its meaning, never by its place (Home's finish)", () => {
  expect(css).not.toMatch(/nth-child/);
  for (const tone of ["good", "info", "action", "calls"]) {
    expect(rule(`.${tone}`)).toContain(`var(--sx-tone-${tone})`);
    expect(rule(`.${tone}`)).toContain(`var(--sx-tone-${tone}-soft)`);
  }
  expect(css).toMatch(/\.topicIcon\s*\{[^}]*var\(--ad-tone-soft\)/);
});

it("takes text from the app's one type scale, which grows with the phone's text size", () => {
  const sizes = [...css.matchAll(/font-size:\s*([^;]+);/g)].map(([, v]) =>
    v.trim(),
  );
  expect(sizes.length).toBeGreaterThan(20);
  for (const size of sizes) expect(size).toMatch(/^var\(--sx-text-[\w-]+\)$/);
  // Hindi-English lines keep the Devanagari lift; the rest the scale's steps.
  for (const [, height] of css.matchAll(/line-height:\s*([^;]+);/g))
    expect(height.trim()).toMatch(
      /^var\(--(sx-leading-(16|20|24|28|36)|lx-leading-devanagari)\)$/,
    );
});

/** The stylesheet without its reduced-motion-safe blocks, and those blocks. */
function motionSplit(): { outside: string; inside: string } {
  const head = "@media (prefers-reduced-motion: no-preference)";
  let outside = "";
  let inside = "";
  let at = 0;
  for (
    let start = css.indexOf(head);
    start >= 0;
    start = css.indexOf(head, at)
  ) {
    outside += css.slice(at, start);
    let depth = 0;
    let end = css.indexOf("{", start);
    do {
      if (css[end] === "{") depth += 1;
      if (css[end] === "}") depth -= 1;
      end += 1;
    } while (depth > 0 && end < css.length);
    inside += css.slice(start, end);
    at = end;
  }
  return { outside: outside + css.slice(at), inside };
}

it("moves only the Deep lesson's arrow and the greeting, and nothing for reduced motion", () => {
  const { outside, inside } = motionSplit();
  expect(outside).not.toMatch(/transition|animation|@keyframes/);
  expect(inside).toMatch(/\.foldArrow\s*\{\s*transition/);
  // The greeting arrives and its intro folds with a fade and a lift, 200-250 ms
  // (owner, 16 Nov 2026).
  const fold =
    inside.match(/\.introMore\s*\{\s*transition:([^}]*)\}/)?.[1] ?? "";
  expect(fold).toMatch(/opacity/);
  expect(fold).toMatch(/transform/);
  const greet = inside.match(/\.hero\s*\{\s*animation:([^;]*);/)?.[1] ?? "";
  expect(greet).toMatch(/greet/);
  const times = [...`${fold} ${greet}`.matchAll(/(\d+)ms/g)].map(([, ms]) =>
    Number(ms),
  );
  expect(times.length).toBeGreaterThan(0);
  for (const ms of times) {
    expect(ms).toBeGreaterThanOrEqual(200);
    expect(ms).toBeLessThanOrEqual(250);
  }
});

it("sets Ask Dipak in one self-hosted family for Hindi and English (owner's pick, 17 Nov 2026)", () => {
  const faces = [...css.matchAll(/@font-face\s*\{([^}]*)\}/g)].map(
    ([, body]) => body,
  );
  expect(faces).toHaveLength(8);
  for (const face of faces) {
    expect(face).toMatch(/font-family:\s*"Ask Dipak Mukta"/);
    expect(face).toMatch(
      /src:\s*url\("\.\/fonts\/mukta-(latin|devanagari)-[4-7]00-normal\.woff2"\)/,
    );
    expect(face).toMatch(/font-display:\s*swap/);
    expect(face).not.toMatch(/https?:/);
  }
  expect(rule(".root")).toMatch(/font-family:\s*"Ask Dipak Mukta"/);
});

it("keeps every word of a Mentor tile's title at the title's size", () => {
  const chat = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "chat.module.css"),
    "utf8",
  );
  // Only the line under a title is small and quiet, never a word inside it.
  expect(chat).toMatch(/\.mentorTopicWords > span \{[^}]*--sx-text-xs/);
  expect(chat).not.toMatch(/\.mentorTopicWords span/);
});

it("keeps New chat on the screen: a chat's Back gives up its word, whole, when the row is full", () => {
  const chat = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "chat.module.css"),
    "utf8",
  );
  const back = chat.match(/\.chat \.header \.homeBack \{([^}]*)\}/)?.[1] ?? "";
  // The word falls to a second line, and only the first one shows.
  expect(back).toMatch(/flex:\s*0 1 auto/);
  expect(back).toMatch(/flex-wrap:\s*wrap/);
  expect(back).toMatch(/height:\s*44px/);
  expect(back).toMatch(/overflow:\s*hidden/);
  // The switch and New chat never shrink for it.
  expect(chat).toMatch(
    /\.header > \.modeSwitch,\s*\.header > button:last-child \{\s*flex:\s*none/,
  );
});
