import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const css = (file: string) =>
  readFileSync(join(process.cwd(), "app", "settings", file), "utf8");

// The test robot, 3 Nov 2026: a 300-letter name ran out of "AI on your
// calls" (ef22ba6b, 52a335cd, 65a432d7).
it("lets a settings row's words break inside its card", () => {
  const rule = css("sections.module.css").match(/\.noteText \{[^}]*\}/)?.[0];
  expect(rule).toContain("overflow-wrap: anywhere");
});

// The test robot, 3 Nov 2026: Profile moved 0.13 as the profile arrived
// (b7b700e0). Since 18 Dec 2026 the page has no separate loading card: every
// row stands from the start, with a ghost where its value will be.
it("holds the profile's room while it loads", () => {
  const page = readFileSync(
    join(process.cwd(), "app", "settings", "profile-details.tsx"),
    "utf8",
  );
  expect(page).not.toContain("styles.loading");
  expect(page.match(/styles\.ghost/g)?.length).toBeGreaterThanOrEqual(3);
  expect(css("profile-details.module.css")).toMatch(/\.ghost \{[^}]*height:/);
});

// With large text the three times of "Follow-up due" are wider than a small
// phone: they share its width in equal parts and their words fold, so none is
// cut at the card's edge.
it("keeps every follow-up time inside its card on a phone", () => {
  const all = css("notification-prefs.module.css");
  expect(all).toMatch(
    /\.chips \{[^}]*grid-template-columns: repeat\(3, minmax\(0, 1fr\)\)/,
  );
  expect(all.match(/\.chip \{[^}]*\}/)?.[0]).not.toContain("nowrap");
});
