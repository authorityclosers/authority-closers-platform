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

it("keeps the upload column as wide as its box, at any text size", () => {
  expect(rule(css("acquisition-studio.module.css"), ".primaryColumn")).toMatch(
    /grid-template-columns:\s*minmax\(0,\s*1fr\);/,
  );
  expect(rule(css("acquisition-file-stage.module.css"), ".stage")).toMatch(
    /grid-template-columns:\s*minmax\(0,\s*1fr\);/,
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

it("on a phone is one screen from edge to edge: the voice takes what is left, and nothing floats on it", () => {
  const studio = css("acquisition-studio.module.css");
  const phone = studio.slice(
    studio.lastIndexOf("@media (max-width: 899.98px)"),
  );
  // The frame around it gives up its own room; the page's scroller has it, so
  // the voice can run past the gutter without being cut.
  expect(phone).toMatch(/:global\(main\):has\([\s\S]*?\{\s*padding: 0;/);
  expect(phone).toMatch(
    /:global\(\.studio-main\)\s*\{[^}]*--call-gutter:\s*16px;/,
  );
  // The + and the page's name step aside: the page's one button is there.
  expect(phone).toMatch(
    /button\[data-float\][\s\S]*p\[data-page-title\][\s\S]*display:\s*none;/,
  );
  const stage = rule(css("acquisition-file-stage.module.css"), ".stage");
  expect(stage).toMatch(
    /grid-template-rows:\s*auto minmax\(220px, 1fr\) auto;/,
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

it("shows a chosen file's length, size and why it can't be sent whole at any text size", () => {
  const facts = rule(css("acquisition-file-stage.module.css"), ".facts");
  expect(facts).not.toMatch(/nowrap|ellipsis/);
});

it("gives the languages a second line when they don't fit in one, and never cuts a word", () => {
  const choices = css("new-analysis/call-choices.module.css");
  expect(rule(choices, ".languages")).toMatch(/flex-wrap:\s*wrap;/);
  expect(rule(choices, ".always,\n.second")).toMatch(/min-height:\s*44px;/);
});

it("keeps Analyse on the screen when the privacy details are open", () => {
  const choices = css("new-analysis/call-choices.module.css");
  expect(rule(choices, ".go")).toMatch(/position:\s*sticky;/);
});
