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
