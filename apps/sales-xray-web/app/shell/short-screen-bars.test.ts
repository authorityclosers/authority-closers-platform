import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

// P0, 17 Dec 2026 (Dipak's Xiaomi, Ask Dipak and Mentor): with the keyboard
// open the screen is under 560 px tall, the bars join the page flow, and an
// older rule made them `position: static`. Their curved backings are
// absolute ::before/::after, so they lost their box and covered the whole
// screen. On short screens the bars must stay positioned (the last word in
// the file for that media query wins).
const css = readFileSync(
  join(process.cwd(), "app/shell/lightbox-shell.module.css"),
  "utf8",
);

const SHORT = "@media (max-width: 899.98px) and (max-height: 560px)";

/** The last `position` a short-screen block gives a bar, or null. */
function lastShortPosition(bar: string): string | null {
  let found: string | null = null;
  let at = css.indexOf(SHORT);
  while (at !== -1) {
    const open = css.indexOf("{", at);
    let depth = 0;
    let end = open;
    for (; end < css.length; end += 1) {
      if (css[end] === "{") depth += 1;
      if (css[end] === "}" && --depth === 0) break;
    }
    const body = css.slice(open + 1, end);
    const rule = new RegExp(
      `(?:^|[},\\s])\\.${bar}\\s*[,{][^}]*?position:\\s*(\\w+)`,
      "g",
    );
    for (const match of body.matchAll(rule)) found = match[1];
    at = css.indexOf(SHORT, end);
  }
  return found;
}

it("keeps the bars positioned on a short screen, so their backings stay inside them", () => {
  expect(css).toMatch(/\.bottomNav::before \{[^}]*position: absolute;/);
  expect(lastShortPosition("bottomNav")).toBe("relative");
  expect(lastShortPosition("mobileBar")).toBe("relative");
});
