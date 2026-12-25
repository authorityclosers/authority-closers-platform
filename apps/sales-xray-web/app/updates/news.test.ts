import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, expect, it, vi } from "vitest";

import { can } from "../organisation/roles";
import { NEWS, newsFor } from "./news";

afterEach(() => vi.unstubAllGlobals());

const DAY_MS = 86_400_000;

/** The day of the release under test: its newest commit; null without git. */
function releaseDay(): number | null {
  try {
    return Date.parse(
      execFileSync("git", ["log", "-1", "--format=%cI"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim(),
    );
  } catch {
    return null;
  }
}

it("has news from the last 14 days before this release", () => {
  const day = releaseDay();
  if (day === null || Number.isNaN(day)) return;
  // Red here: add what this release brings to the top of news.ts.
  expect(day - Date.parse(NEWS[0].date)).toBeLessThanOrEqual(14 * DAY_MS);
});

/** Release texts after this one say which entry they brought. */
const LAST_WITHOUT = [1, 176, 15];

it("has the entry each release text names", () => {
  const folder = path.resolve(process.cwd(), "../../docs/releases");
  if (!existsSync(folder)) return;
  const newer = readdirSync(folder).filter((file) => {
    const parts = /^v(\d+)\.(\d+)\.(\d+)\.md$/.exec(file)?.slice(1).map(Number);
    if (!parts) return false;
    const at = parts.findIndex((part, index) => part !== LAST_WITHOUT[index]);
    return at >= 0 && parts[at] > LAST_WITHOUT[at];
  });
  const titles = NEWS.map((entry) => entry.title);
  for (const file of newer) {
    // "What's new: Updates by themselves", or "What's new: nothing to see".
    const named = /^What['’]s new: (.+?)\.?$/m.exec(
      readFileSync(path.join(folder, file), "utf8"),
    )?.[1];
    expect(["nothing to see", ...titles], file).toContain(named);
  }
});

it("says each thing once, newest first, in a few plain words", () => {
  expect(new Set(NEWS.map((entry) => entry.id)).size).toBe(NEWS.length);
  expect(new Set(NEWS.map((entry) => entry.title)).size).toBe(NEWS.length);
  const days = NEWS.map((entry) => entry.date);
  expect(days).toEqual([...days].sort().reverse());
  for (const { title, line, date } of NEWS) {
    expect(date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(title.split(" ").length, title).toBeLessThanOrEqual(4);
    expect(line, title).toMatch(/^[^.!?]{10,90}\.$/);
    expect(`${title} ${line}`).not.toMatch(/\d/);
  }
});

// "AI or you, clearly" stood first in the pop-up while Settings said "AI
// replies: Coming soon" (25 Dec 2026). Its entry comes the day they open.
it("tells nobody of AI replies before they are open to all", () => {
  for (const { title, line } of NEWS)
    expect(`${title} ${line}`).not.toMatch(/\bAI (or you|replies|answers)\b/i);
});

it("tells a seller nothing about pages only a manager has", () => {
  const seller = newsFor(() => false).map((entry) => entry.id);
  expect(seller).not.toContain("team-today");
  expect(seller).toContain("leads-open-at-once");
  // While the role is not known, too.
  expect(newsFor(() => null)).toHaveLength(seller.length);
  expect(newsFor(() => true)).toHaveLength(NEWS.length);
});

it("tells of the questions on Home only who may answer, and only on the website", () => {
  const ids = (role: string) =>
    newsFor((needs) => can(role, needs)).map((entry) => entry.id);
  expect(ids("owner")).toContain("say-what-you-sell");
  for (const role of ["member", "viewer", "finance"])
    expect(ids(role), role).not.toContain("say-what-you-sell");
  vi.stubGlobal("window", {
    navigator: { userAgent: "Mozilla/5.0 SalesXrayApp/1.0" },
  });
  expect(ids("owner")).not.toContain("say-what-you-sell");
  expect(ids("owner")).toContain("whatsapp-repaired");
});
