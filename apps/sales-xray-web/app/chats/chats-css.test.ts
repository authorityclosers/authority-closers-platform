import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const css = readFileSync(
  join(process.cwd(), "app/chats/chats.module.css"),
  "utf8",
).replace(/\/\*[\s\S]*?\*\//g, "");

/** What a rule says inside the media query that starts with `media`. */
function rule(media: string, selector: string): string {
  const found: string[] = [];
  for (const block of css.split("@media ").slice(1)) {
    if (!block.startsWith(media)) continue;
    // The media block ends at the first line that closes in column 0.
    const body = block.slice(block.indexOf("{") + 1, block.indexOf("\n}"));
    for (const part of body.split("}"))
      if (part.split("{")[0].trim().endsWith(selector))
        found.push(part.split("{")[1] ?? "");
  }
  return found.join("\n");
}

it("a phone's open chat is held to the visible screen, keyboard open or not", () => {
  const open = rule("(max-width: 899.98px)", '.root[data-open="thread"]');
  expect(open).toContain("position: fixed");
  // Short screens (a phone with its keyboard open) never let it grow again.
  expect(open).toContain("min-height: 0");
});

it("list, chat and lead share a small computer's width", () => {
  const columns = rule("(min-width: 1200px)", '.root[data-panel="open"]');
  const [list, lead] = [...columns.matchAll(/clamp\((\d+)px, (\d+)%/g)].map(
    (match) => ({ least: Number(match[1]), share: Number(match[2]) }),
  );
  // About 820 px of room at a 1211 px window: the chat keeps over a third.
  const room = 820;
  const width = (side: { least: number; share: number }) =>
    Math.max(side.least, (room * side.share) / 100);
  expect(room - width(list) - width(lead)).toBeGreaterThan(300);
});

/** Everything the rules for exactly this selector say, outside media queries. */
function plain(selector: string): string {
  return css
    .split("}")
    .filter((part) => part.split("{")[0].trim() === selector)
    .map((part) => part.split("{")[1] ?? "")
    .join("\n");
}

it("shows the whole picture in its fixed place, and holds its words to its width", () => {
  expect(plain(".mediaPhoto")).toContain("aspect-ratio: 4 / 3");
  expect(plain(".mediaPhoto img")).toContain("object-fit: contain");
  const words = css.slice(css.indexOf(".bubble[data-pictured] >"));
  expect(words.slice(0, words.indexOf("}"))).toMatch(
    /width: 0;\s+min-width: 100%;/,
  );
});

it("keeps a long name on a contact card inside the bubble", () => {
  expect(plain(".contact > strong")).toContain("overflow-wrap: anywhere");
  expect(plain(".contact > strong")).toContain("min-width: 0");
});

it("a phone's chat header grows with larger text, and is as it was at normal size", () => {
  const phones = css
    .split("@media ")
    .filter((block) => block.startsWith("(max-width: 899.98px)"))
    .map((block) => block.slice(block.indexOf("{") + 1, block.indexOf("\n}")))
    .join("\n");
  const heads = phones
    .split("}")
    .filter((part) => part.split("{")[0].trim() === ".threadHead")
    .map((part) => part.split("{")[1] ?? "")
    .join("\n");
  expect(heads).toContain("min-height: 60px");
  expect(heads).not.toMatch(/(^|\s)height:/);
});

it("a long name in a phone's chat header has two soft edges, beside its room and never on a letter at rest", () => {
  const phone = "(max-width: 899.98px)";
  // The edges lie in room of the line's own, outside the words' place: what
  // cuts the words is that line, so an edge further in is never seen.
  const line = rule(phone, ".threadTitle .headSlides");
  expect(line).toContain("margin: 0 -8px 0 -4px");
  expect(line).toContain("padding: 0 8px 0 4px");
  expect(line).toMatch(
    /mask-image: linear-gradient\(\s*to right,\s*transparent,\s*black 4px,\s*black calc\(100% - 8px\),\s*transparent\s*\)/,
  );
  // The words themselves add none, and measure as they did before they slid.
  const words = rule(phone, ".threadTitle .headSlides > [data-sliding]");
  expect(words).toContain("overflow: visible");
  expect(words).toContain("mask-image: none");
  expect(words).not.toMatch(/margin|padding/);
});

it("a long name in a phone's chat header rests at its start for most of the time", () => {
  const moves = rule(
    "(max-width: 899.98px) and (prefers-reduced-motion: no-preference)",
    ".threadTitle .headSlides > [data-sliding] > span",
  );
  expect(moves).toContain(
    "animation: head-name calc(var(--slide-time, 6s) * 2)",
  );
  expect(css).toMatch(
    /@keyframes head-name \{\s*0%,\s*55% \{\s*transform: translateX\(0\)/,
  );
});

it("shows bold words heavier than the words around them", () => {
  expect(plain(".bubbleText strong")).toContain("font-weight: 700");
});
