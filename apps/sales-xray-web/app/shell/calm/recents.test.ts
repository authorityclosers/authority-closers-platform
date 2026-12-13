import { beforeEach, describe, expect, it } from "vitest";

import { RECENT_LIMIT, recentAge, recentKind, recordRecent } from "./recents";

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
