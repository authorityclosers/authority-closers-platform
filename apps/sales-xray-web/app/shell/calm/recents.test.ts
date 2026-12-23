import { beforeEach, describe, expect, it } from "vitest";

import {
  RECENT_LIMIT,
  recentAge,
  recentKind,
  recordRecent,
  saidIn,
} from "./recents";

const stored = () =>
  JSON.parse(window.localStorage.getItem("sx.recents") ?? "[]") as {
    href: string;
    title: string;
  }[];

describe("Recent (Home's panel)", () => {
  beforeEach(() => window.localStorage.clear());

  it("keeps the newest first, once each, and at most the limit", () => {
    recordRecent("/leads/a", "Asha", "lead");
    recordRecent("/leads/b", "Bhavin", "lead");
    recordRecent("/leads/a", "Asha", "lead");
    expect(stored().map((r) => r.href)).toEqual(["/leads/a", "/leads/b"]);
    for (let i = 0; i < RECENT_LIMIT + 3; i += 1)
      recordRecent(`/p/${i}`, `P${i}`, "page");
    expect(stored()).toHaveLength(RECENT_LIMIT);
  });

  it("names a page once, without the short form a name measures itself by", () => {
    const head = document.createElement("h1");
    head.innerHTML =
      '<span><span>Asha  Fictional</span><span aria-hidden="true">Asha F.</span></span>';
    expect(saidIn(head)).toBe("Asha Fictional");
    expect(head.textContent).toContain("Asha F.");
    expect(saidIn(null)).toBeNull();
  });

  it("keeps one row for a page opened again with other filters", () => {
    recordRecent("/organisation/insights?days=30", "Insights", "page");
    recordRecent("/settings/help", "Help & support", "page");
    recordRecent("/organisation/insights?days=90", "Insights", "page");
    expect(stored().map((r) => r.href)).toEqual([
      "/organisation/insights?days=90",
      "/settings/help",
    ]);
    // Two leads may share a name, and two views of a page their own names.
    recordRecent("/leads/a", "Asha", "lead");
    recordRecent("/leads/b", "Asha", "lead");
    recordRecent("/leads?tab=board", "Board", "page");
    recordRecent("/leads?tab=tasks", "Tasks", "page");
    expect(stored()).toHaveLength(6);
  });

  it("names what an address is", () => {
    expect(recentKind("/leads/123")).toBe("lead");
    expect(recentKind("/leads")).toBe("page");
    expect(recentKind("/analysis/calls/9")).toBe("call");
    expect(recentKind("/chats")).toBe("chat");
  });

  it("says how long ago, short", () => {
    const now = 10_000_000_000;
    expect(recentAge(now, now)).toBe("now");
    expect(recentAge(now - 5 * 60_000, now)).toBe("5m");
    expect(recentAge(now - 3 * 3_600_000, now)).toBe("3h");
    expect(recentAge(now - 2 * 86_400_000, now)).toBe("2d");
  });
});
