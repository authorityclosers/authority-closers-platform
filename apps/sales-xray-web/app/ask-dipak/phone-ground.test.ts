import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const sheet = (name: string) =>
  readFileSync(join(__dirname, name), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

// In light, Ask Dipak alone stood on white while every other phone page has
// the grey ground (25 Dec 2026). Its outline too, so nothing changes colour.
it.each([
  ["chat.module.css", ".chat"],
  ["ask-dipak-outline.module.css", ".home"],
])("%s stands on the other pages' ground on a phone in light", (name, page) => {
  const phone = sheet(name).split("@media (max-width: 899.98px)").slice(1);
  expect(phone.join("")).toMatch(
    new RegExp(
      `:root:not\\(\\[data-theme="dark"\\]\\) \\[data-shell-content\\]\\):has\\(\\${page}\\)\\s*\\{\\s*--sx-chat-canvas:\\s*var\\(--sx-paper\\)`,
    ),
  );
});

it("gives the Ask button a strip of its own, never on a topic's words", () => {
  const dock = sheet("places.module.css").match(
    /\n\.askDock\s*\{([^}]*)\}/,
  )![1];
  expect(dock).toMatch(/flex:\s*none/);
  expect(dock).not.toMatch(/position:\s*(absolute|fixed)/);
});

// The room for the round Ask button was held under the last line too, after the
// button had got a strip of its own: 72 px of nothing (25 Dec 2026).
it("ends Lessons with its last line, not with an empty band", () => {
  const places = sheet("places.module.css");
  const about = [...places.matchAll(/\.lessons \.about[^{]*\{([^}]*)\}/g)].map(
    (found) => found[1]!,
  );
  expect(about.length).toBeGreaterThan(0);
  for (const rule of about)
    for (const [, margin] of rule.matchAll(/margin[\w-]*:([^;]*);/g))
      for (const [, size] of margin!.matchAll(/(\d+)px/g))
        expect(Number(size)).toBeLessThanOrEqual(16);
});

// What is chosen in a switch is a tint on every phone page (ui/one).
it("tints the chosen half of Chat and Lessons on a phone", () => {
  const phone = sheet("chat.module.css").split("@media (max-width: 899.98px)");
  expect(phone.slice(1).join("")).toMatch(
    /\.modeSwitch \[role="group"\] > span\s*\{[^}]*background:\s*var\(--one-chosen\)/,
  );
});
