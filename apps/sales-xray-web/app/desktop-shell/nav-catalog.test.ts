// Ported from Vitals OS (Vitals Technology Pvt Ltd) ui-shell/kit, eb359fae4, for Authority Closers Sales X-Ray under the owner's instruction of 11 Dec 2026.
import { describe, expect, it } from "vitest";

import {
  activeNav,
  desktopGroups,
  findApps,
  groupOpen,
  groupOrder,
  hiddenOf,
  moveGroup,
  pagesIn,
  pinsOf,
  prefsFrom,
  toggleHidden,
  togglePin,
} from "./nav-catalog";

describe("desktop navigation catalog", () => {
  it.each(["owner", "admin", "manager", "member"])(
    "provides unique destinations a %s can navigate to",
    (role) => {
      const groups = desktopGroups({ kind: "organisation", role });
      expect(groups.map((group) => group.key)).toEqual([
        "home",
        "tasks",
        "leads",
        "chats",
        "calls",
        "ask",
        "results",
        ...(role === "member" ? [] : ["manage"]),
      ]);
      const pages = groups.flatMap(pagesIn);
      expect(new Set(pages.map((page) => page.href)).size).toBe(pages.length);
      expect(pages.some((page) => page.href === "/settings/plan")).toBe(
        role === "owner" || role === "admin",
      );
      for (const page of pages) {
        const { pathname, search } = new URL(
          page.href,
          "https://sales-xray.invalid",
        );
        const active = activeNav(groups, pathname, search);
        expect(active.group?.key, page.href).toBe(page.group);
        expect((active.sub ?? active.page)?.href, page.href).toBe(page.href);
      }
    },
  );

  it("opens finance at billing and leaves personal workspaces without company settings", () => {
    const finance = desktopGroups({ kind: "organisation", role: "finance" });
    expect(finance.find((group) => group.key === "manage")?.main.href).toBe(
      "/settings/plan",
    );
    const personal = desktopGroups({ kind: "personal", role: null });
    expect(personal.map((group) => group.key)).toEqual([
      "home",
      "leads",
      "calls",
      "ask",
      "results",
    ]);
  });

  it("decodes older addresses and lights the most specific query", () => {
    const groups = desktopGroups({ kind: "organisation", role: "owner" });
    expect(
      activeNav(groups, "/leads", "?tab=all&stage=test&q=Pat").sub?.label,
    ).toBe("Test leads");
    expect(
      activeNav(groups, "/analysis/calls", "?status=attention").sub?.label,
    ).toBe("Needs review");
    expect(activeNav(groups, "/organisation/people/123", "").page?.label).toBe(
      "Team & roles",
    );
    expect(activeNav(groups, "/settings/profile", "").group).toBeNull();
  });

  it("reads only well-formed preferences and always leaves Manage last", () => {
    const prefs = prefsFrom({
      pins: [42, "/leads", "external"],
      open: { calls: true, unknown: true, leads: "true" },
      order: ["manage", "calls", "calls", "home", "unknown"],
    });
    expect(pinsOf(prefs)).toEqual(["/leads"]);
    expect(groupOrder(prefs).slice(0, 2)).toEqual(["calls", "home"]);
    expect(groupOrder(prefs).at(-1)).toBe("manage");
    expect(prefs.open).toEqual({ calls: true });
    expect(groupOrder(moveGroup(prefs, "home", -1)).slice(0, 2)).toEqual([
      "home",
      "calls",
    ]);
    expect(moveGroup(prefs, "manage", -1)).toBe(prefs);
  });

  it("keeps the role defaults, pinned limit, hide and reset independent", () => {
    const empty = prefsFrom(null);
    expect(groupOpen(empty, "member", "leads", false, true)).toBe(true);
    expect(groupOpen(empty, "member", "leads", false, false)).toBe(false);
    expect(
      groupOpen({ open: { leads: false } }, "member", "leads", true, true),
    ).toBe(false);
    const pinned = Array.from(
      { length: 14 },
      (_, index) => `/test/${index}`,
    ).reduce((prefs, href) => togglePin(prefs, "member", href), empty);
    expect(pinsOf(pinned, "member")).toHaveLength(12);
    const hidden = toggleHidden(pinned, "member", "/leads");
    expect(hiddenOf(hidden)).toEqual(["/leads"]);
    expect(pinsOf(hidden)).toEqual(pinsOf(pinned));
  });

  it("ranks aliases, including Hindi and Marathi, without losing their script", () => {
    const pages = desktopGroups({
      kind: "organisation",
      role: "owner",
    }).flatMap(pagesIn);
    expect(findApps(pages, "चौकशी")[0]?.href).toBe("/leads");
    expect(findApps(pages, "पाठपुरावा")[0]?.href).toBe(
      "/leads?view=follow_ups&when=today",
    );
    expect(findApps(pages, "किसको")[0]?.href).toBe("/settings/lead-rules");
    expect(findApps(pages, "team")[0]?.href).toBe("/performance");
    expect(findApps(pages, "word absent")).toEqual([]);
  });
});
