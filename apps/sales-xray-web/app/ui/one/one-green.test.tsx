import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

import { oneGreen } from "./one";

const app = (file: string) =>
  readFileSync(join(process.cwd(), "app", file), "utf8").replace(
    /\/\*[\s\S]*?\*\//g,
    "",
  );
const phone = (file: string) =>
  app(file).split("@media (max-width: 899.98px)").slice(1).join("");

// Three main greens on one phone (25 Dec 2026): mint on Home, a dark glossy
// one in Chats, blue-green in the update pop-up.
it("makes the older greens the one green, on phones only", () => {
  const sheet = app("ui/one/one.module.css");
  const at = sheet.indexOf("  .green {");
  expect(at).toBeGreaterThan(sheet.indexOf("@media (max-width: 899.98px)"));
  const light = sheet.slice(at, sheet.indexOf("}", at));
  for (const token of ["--lx-teal", "--lx-teal-2", "--sx-accent"])
    expect(light).toContain(`${token}: var(--lx-home-primary)`);
  expect(oneGreen("page").className.split(" ")).toHaveLength(3);
  expect(oneGreen("page")).toHaveProperty("data-one", "");
});

it.each([
  "updates/update-sheet.tsx",
  "updates/app-updates-page.tsx",
  "chats/chats-skeleton.tsx",
  "chats/chat-line.tsx",
  "welcome/company/company-flow.tsx",
  "welcome/company/company-screens.tsx",
])("%s wears it", (file) => {
  expect(app(file)).toMatch(/\{\.\.\.oneGreen\(styles\.\w+\)\}/);
});

it("counts in the tab bar's own green", () => {
  for (const file of [
    "leads/leads-badge.module.css",
    "chats/chats-badge.module.css",
  ])
    expect(phone(file), file).toMatch(
      /\.tabBadge[^{]*\{\s*background: var\(--sx-tone-good\)/,
    );
});

it("tints the chosen look in Settings, and keeps faces in Chats grey", () => {
  expect(phone("settings/settings-hub.module.css")).toMatch(
    /\.pill\[aria-checked="true"\]\s*\{\s*background: var\(--one-chosen\)/,
  );
  expect(phone("chats/chats.module.css")).toMatch(
    /\.chatAvatar\[data-tone\] > span:first-child\s*\{\s*background: var\(--sx-fill\)/,
  );
});

it("gives a held chat's words a line's width before its button", () => {
  expect(app("chats/composer.module.css")).toMatch(
    /\.line > p\s*\{[^}]*flex: 1 1 14rem/,
  );
});
