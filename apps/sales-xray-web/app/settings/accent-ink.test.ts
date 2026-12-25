import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

/**
 * Inside Settings the accent is a fill: Home's deep green, the same in light
 * and dark. Words and icons in green stand on the page or a card, so they take
 * --sx-primary-ink, which is that same green in light and turns light in dark.
 * A part that is also used outside Settings takes --sx-accent-words, which only
 * Settings gives: var(--sx-accent-words, var(--sx-accent)).
 */
const app = join(process.cwd(), "app");
/** The folders whose screens open inside Settings. */
const FOLDERS = [
  "settings",
  "capture-setup",
  "email",
  "leads/wa-templates",
  "leads/websites",
  "organisation/setup",
  "organisation/pulse",
  "shell/calm/older",
  "updates",
];
/** Parts from other folders that stand on those screens. */
const PARTS = [
  "capture-guard/capture-guard.module.css",
  "leads/app-card.module.css",
  "leads/leave-control.module.css",
  "leads/phone-onboarding.module.css",
  "leads/routing-rules.module.css",
  "leads/seller-sheet.module.css",
  "leads/taking-switch.module.css",
  "shell/photo-picker.module.css",
  "shell/profile-banner.module.css",
  "ui/brand-tile.module.css",
];
const sheets = [
  ...FOLDERS.flatMap((folder) =>
    readdirSync(join(app, folder), { recursive: true, encoding: "utf8" })
      .filter((name) => name.endsWith(".css"))
      .map((name) => `${folder}/${name}`),
  ),
  ...PARTS,
].sort();

it("writes green words and icons in Settings with the ink that turns light in dark", () => {
  expect(sheets.length).toBeGreaterThan(25);
  for (const folder of ["settings", "leads/wa-templates", "capture-setup"])
    expect(sheets.some((name) => name.startsWith(`${folder}/`))).toBe(true);
  const dark = sheets.flatMap((name) =>
    readFileSync(join(app, name), "utf8")
      .split("\n")
      .flatMap((line, index) =>
        /^\s+color:\s*var\(--sx-accent\)/.test(line)
          ? [`${name}:${index + 1}`]
          : [],
      ),
  );
  expect(dark).toEqual([]);
});

it("gives the parts it shares that ink", () => {
  const shell = readFileSync(
    join(app, "settings/settings-shell.module.css"),
    "utf8",
  );
  expect(shell).toContain("--sx-accent-words: var(--sx-primary-ink);");
});
