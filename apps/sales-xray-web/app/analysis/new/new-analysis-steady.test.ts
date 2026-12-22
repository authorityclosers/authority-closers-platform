import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

// New analysis fits and holds still (the test robot, 1 Nov 2026): 42137527,
// at 200 % text an auto column grew to 400 px in a 328 px page and pushed the
// heading past its edge; 3c6e780e, on 3G the page moved as the phone header's
// bell came in and as the wave's light moved by left.
const app = join(dirname(fileURLToPath(import.meta.url)), "../..");
const css = (path: string) => readFileSync(join(app, path), "utf8");

function rule(source: string, selector: string): string {
  const escaped = selector.replace(/[.[\]"=]/g, (c) => `\\${c}`);
  const found = source.match(
    new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`),
  );
  expect(found, selector).not.toBeNull();
  return found![1];
}

it("keeps the upload column as wide as its box, and wraps the steps under it", () => {
  expect(rule(css("acquisition-studio.module.css"), ".primaryColumn")).toMatch(
    /grid-template-columns:\s*minmax\(0,\s*1fr\);/,
  );
  expect(rule(css("new-analysis-hero.module.css"), ".trail")).toMatch(
    /flex-wrap:\s*wrap;/,
  );
});

it("moves the wave's light by transform, never by left", () => {
  const wave = css("analysis-wave.module.css");
  expect(rule(wave, ".beamRail")).toMatch(/container-type:\s*inline-size;/);
  expect(rule(wave, ".beam")).toMatch(/transform:\s*translateX\(/);
  const frames = wave.match(/@keyframes beam-[\w-]+ \{[\s\S]*?\n\}/g) ?? [];
  expect(frames).toHaveLength(3);
  for (const frame of frames) {
    expect(frame).toMatch(/transform:\s*translateX\(/);
    expect(frame).not.toMatch(/(^|\s)left:/);
  }
});

it("draws the phone header's loaded lines from the first paint", () => {
  const shell = css("shell/lightbox-shell.module.css");
  // The workspace button keeps the span's line height: font resets it.
  const reset = [...shell.matchAll(/\n\.mobilePlace\s*\{([^}]*)\}/g)]
    .map((found) => found[1])
    .find((body) => body.includes("font: inherit"));
  expect(reset).toBeDefined();
  expect(reset!.indexOf("line-height: 1.15")).toBeGreaterThan(
    reset!.indexOf("font: inherit"),
  );
  expect(rule(shell, ".mobileWorkspace .contextRow")).toMatch(
    /min-height:\s*18px;/,
  );
  // The bell's place is kept while the session settles.
  const slot = rule(shell, ".barSlot");
  expect(slot).toMatch(/width:\s*44px;/);
  expect(slot).toMatch(/height:\s*44px;/);
});

it("on a phone keeps the room for the + inside what scrolls, so no card is cut above a blank strip", () => {
  const studio = css("acquisition-studio.module.css");
  const phone = studio.slice(
    studio.lastIndexOf("@media (max-width: 899.98px)"),
  );
  // The frame around it gives up its own room; the page's scroller has it.
  expect(phone).toMatch(/:global\(main\):has\([\s\S]*?\{\s*padding-bottom: 0;/);
  expect(phone).toMatch(
    /:global\(\.studio-main\)\s*\{[^}]*padding-bottom:\s*max\(\s*76px,/,
  );
});

it("keeps a recent call's name in a narrow card and leaves out its length", () => {
  const recent = css("dashboard/recent-calls.module.css");
  const narrow = recent.match(
    /@container recent \(max-width: 560px\) \{[\s\S]*?\n\}/,
  )?.[0];
  expect(narrow).toMatch(/grid-template-columns: minmax\(0, 1fr\)/);
  expect(narrow).toMatch(/\.length \{\s*display: none;/);
});

it("shows a chosen file's size, length and why it can't be sent whole at any text size", () => {
  const facts = rule(
    css("acquisition-file-stage.module.css"),
    ".fileCopy small",
  );
  expect(facts).not.toMatch(/nowrap|ellipsis/);
  expect(facts).toMatch(/overflow-wrap:\s*anywhere;/);
});

it("gives the second language its own line when its whole words don't fit beside English", () => {
  const selected = '.app.app[data-stage="upload"][data-selected="true"]';
  const studio = css("acquisition-studio.module.css");
  expect(rule(studio, `${selected} .languagePair`)).toMatch(
    /flex-wrap:\s*wrap;/,
  );
  // "No second language", its padding and its arrow take 196 px.
  const basis = rule(studio, `${selected} .languagePicker`).match(
    /flex:\s*1 1 ([\d.]+)rem;/,
  );
  expect(Number(basis?.[1]) * 16).toBeGreaterThanOrEqual(196);
});
