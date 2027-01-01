import { CALLS_PAGE_NAME } from "../calls-page-name";
import { expect, it } from "vitest";

import { HUB_TABS } from "../organisation/hub-tabs";
import {
  TEAM_ROLES_HREF,
  areaFor,
  pageHere,
  rowPlaceFor,
  sidebarAreas,
} from "./sidebar-areas";

const outline = (areas: ReturnType<typeof sidebarAreas>) =>
  areas.map((area) => [
    area.label,
    area.pages.map((page) => [
      page.label,
      ...(page.subs ?? []).map((sub) => sub.label),
    ]),
  ]);

// Owner, dev #8 (26 Oct 2026): a ribbon of areas, a panel of that area's pages.
it("draws a personal workspace's areas: Home, Work and Results", () => {
  expect(
    outline(sidebarAreas({ organisation: false, team: false, manager: false })),
  ).toEqual([
    ["Home", [["Home"]]],
    ["Work", [["Leads"], ["Chats"], [CALLS_PAGE_NAME], ["Prospects"]]],
    ["Results", [["Results"], ["Growth"], ["Coaching"], ["Ask Dipak"]]],
  ]);
});

// Orchestrator, 26 Oct 2026: on a computer the panel is the hub's only section
// nav, so Team lists every section, Insights and Plan & billing included.
it("adds Team for an organisation, with every hub section by role", () => {
  const owner = sidebarAreas({
    organisation: true,
    team: true,
    manager: true,
  });
  expect(outline(owner)).toEqual([
    ["Home", [["Home"]]],
    [
      "Work",
      [["Leads", "All leads"], ["Chats"], [CALLS_PAGE_NAME], ["Prospects"]],
    ],
    [
      "Team",
      [
        ["Settings"],
        ["Team"],
        ["Analytics"],
        ["Insights"],
        ["Who gets new leads"],
        ["Connected apps"],
        ["AI on calls"],
        ["Company"],
        ["Plan & billing"],
      ],
    ],
    [
      "Results",
      [
        ["Results"],
        ["Revenue leakage"],
        ["Campaigns"],
        ["Growth"],
        ["Coaching"],
        ["Ask Dipak"],
      ],
    ],
  ]);
  const team = owner[2].pages;
  expect(team.map((page) => [page.href, page.hubTab ?? null])).toEqual([
    // Round-2 board 7 (20 Nov 2026): the setup areas open their Settings sections.
    ["/settings", "overview"],
    ["/settings/team", null],
    ["/organisation?tab=analytics", "analytics"],
    ["/organisation/insights", null],
    ["/settings/lead-rules", null],
    ["/settings/apps", null],
    ["/settings/call-ai", null],
    ["/settings/organisation", null],
    ["/settings/plan", null],
  ]);
  expect(team[0].name).toBe("Organisation overview");
  // A seller sees the sections everyone may open.
  const seller = sidebarAreas({
    organisation: true,
    team: true,
    manager: false,
  });
  expect(seller[2].pages.map((page) => page.label)).toEqual([
    "Settings",
    "Team",
    "Analytics",
    "Company",
  ]);
  // A Viewer reads the team and its insights, but none of the setup (Roles B).
  const viewer = sidebarAreas({
    organisation: true,
    team: true,
    manager: true,
    manages: false,
  });
  expect(viewer[2].pages.map((page) => page.label)).toEqual([
    "Settings",
    "Team",
    "Analytics",
    "Insights",
    "Company",
  ]);
  // A sales manager sets up leads but doesn't pay: no Plan & billing.
  const salesManager = sidebarAreas({
    organisation: true,
    team: true,
    manager: true,
    manages: true,
    billing: false,
  });
  expect(salesManager[2].pages.map((page) => page.label)).not.toContain(
    "Plan & billing",
  );
  expect(salesManager[2].pages.map((page) => page.label)).toContain(
    "Who gets new leads",
  );
  // On the hub outside an organisation: its overview only.
  expect(
    sidebarAreas({ organisation: false, team: true, manager: false })[2].pages,
  ).toHaveLength(1);
});

// IA-fix (11 Dec 2026): a new admin went rail Team → /organisation → the
// Settings hub → a section 12 times in 70 minutes. Team opens Team & roles
// itself, for every role that sees Team (the area's gate is unchanged).
it("opens Team & roles from the rail's Team, with no stop at the hub", () => {
  for (const role of [
    { manager: true, manages: true, billing: true },
    { manager: true, manages: true, billing: false },
    { manager: true, manages: false },
    { manager: false },
  ]) {
    const team = sidebarAreas({ organisation: true, team: true, ...role }).find(
      (area) => area.key === "team",
    )!;
    expect(team.href).toBe(TEAM_ROLES_HREF);
  }
  expect(TEAM_ROLES_HREF).toBe("/settings/team");
  // The same address as the Team & roles row in Team's own pages.
  expect(
    sidebarAreas({ organisation: true, team: true, manager: false })[2].pages[1]
      .href,
  ).toBe(TEAM_ROLES_HREF);
  // Who sees Team doesn't change: only with `team` (an organisation, or its hub).
  expect(
    sidebarAreas({ organisation: true, team: false, manager: true }).map(
      (area) => area.key,
    ),
  ).toEqual(["home", "work", "results"]);
  // On the hub outside an organisation, Team stays the organisation view.
  expect(
    sidebarAreas({ organisation: false, team: true, manager: false })[2].href,
  ).toBe("/organisation");
});

it("lists the hub's sections as the hub does, in its order", () => {
  expect(
    sidebarAreas({
      organisation: true,
      team: true,
      manager: true,
    })[2].pages.map((page) => [page.label, page.icon]),
  ).toEqual(
    // Team today opens from Team & roles and Home: Classic's panel is as it was.
    HUB_TABS.filter((tab) => tab.id !== "team-day").map((tab) => [
      tab.label,
      tab.icon,
    ]),
  );
});

it("puts each place in its area, and lights Reports apart from Home", () => {
  expect(areaFor("dashboard", false)).toBe("home");
  expect(areaFor("dashboard", true)).toBe("results");
  for (const place of ["leads", "chats", "calls", "prospects", "analyse"])
    expect(areaFor(place, false)).toBe("work");
  for (const place of ["organisation", "insights"])
    expect(areaFor(place, false)).toBe("team");
  for (const place of ["growth", "coaching", "ask", "review"])
    expect(areaFor(place, false)).toBe("results");
  expect(areaFor("account", false)).toBeNull();
  expect(pageHere("reports", "dashboard", true)).toBe(true);
  expect(pageHere("dashboard", "dashboard", true)).toBe(false);
  expect(pageHere("dashboard", "dashboard", false)).toBe(true);
  expect(pageHere("calls", "calls", false)).toBe(true);
});

it("lights a hub section by the tab the hub shows", () => {
  const here = (section: string, place: string, tab: string | null) =>
    pageHere("", place, false, { section, tab });
  expect(here("overview", "organisation", null)).toBe(true);
  expect(here("overview", "organisation", "team")).toBe(false);
  expect(here("team", "organisation", "team")).toBe(true);
  expect(here("team", "insights", "team")).toBe(false);
});

it("lights Team on a person's page, not the group's first row", () => {
  const person = rowPlaceFor("organisation", "/organisation/people/8f3c");
  expect(pageHere("team", person, false)).toBe(true);
  expect(pageHere("", person, false, { section: "overview", tab: null })).toBe(
    false,
  );
  // Team today opens from Team & roles, so its row stays lit there.
  const day = rowPlaceFor("organisation", "/organisation/team");
  expect(pageHere("team", day, false)).toBe(true);
  expect(pageHere("", day, false, { section: "overview", tab: null })).toBe(
    false,
  );
  // The organisation's own page and every other place stay as they are.
  const own = rowPlaceFor("organisation", "/organisation");
  expect(pageHere("team", own, false)).toBe(false);
  expect(pageHere("", own, false, { section: "overview", tab: null })).toBe(
    true,
  );
  expect(rowPlaceFor("growth", "/growth")).toBe("growth");
});

// It counts everybody's leads: only for those who may see the team.
it("has Revenue leakage under Results for those who see the team, lit alone on its page", () => {
  const results = (manager: boolean, organisation = true) =>
    sidebarAreas({ organisation, team: organisation, manager })
      .find((area) => area.key === "results")!
      .pages.map((page) => [page.key, page.href]);
  expect(results(true)).toContainEqual(["leakage", "/reports/leakage"]);
  expect(results(false).map(([key]) => key)).not.toContain("leakage");
  expect(results(true, false).map(([key]) => key)).not.toContain("leakage");

  const lit = (path: string) => {
    const place = rowPlaceFor("dashboard", path);
    return ["dashboard", "reports", "leakage", "growth"].filter((key) =>
      pageHere(key, place, path.startsWith("/reports")),
    );
  };
  expect(lit("/reports/leakage")).toEqual(["leakage"]);
  expect(lit("/reports")).toEqual(["reports"]);
});

// What the company pays: for those who may change how leads work.
it("has Campaigns under Results for those who manage leads, lit alone on its pages", () => {
  const keys = (manages: boolean) =>
    sidebarAreas({ organisation: true, team: true, manager: true, manages })
      .find((area) => area.key === "results")!
      .pages.map((page) => page.key);
  expect(keys(true)).toContain("campaigns");
  expect(keys(false)).not.toContain("campaigns");
  for (const path of ["/reports/campaigns", "/reports/campaigns/tracking"]) {
    const place = rowPlaceFor("dashboard", path);
    expect(
      ["dashboard", "reports", "leakage", "campaigns"].filter((key) =>
        pageHere(key, place, true),
      ),
    ).toEqual(["campaigns"]);
  }
});

it("has Your market under Results only where it is on and for those who see the team", () => {
  const keys = (manager: boolean, market?: boolean) =>
    sidebarAreas({ organisation: true, team: true, manager, market })
      .find((area) => area.key === "results")!
      .pages.map((page) => page.key);
  expect(keys(true, true)).toContain("market");
  expect(keys(false, true)).not.toContain("market");
  expect(keys(true)).not.toContain("market");
  const place = rowPlaceFor("dashboard", "/reports/market");
  expect(
    ["dashboard", "reports", "leakage", "market"].filter((key) =>
      pageHere(key, place, true),
    ),
  ).toEqual(["market"]);
});

it("has the Map under Results once it has a place on it, lit alone on its page", () => {
  const keys = (organisation: boolean, map?: boolean) =>
    sidebarAreas({ organisation, team: organisation, manager: false, map })
      .find((area) => area.key === "results")!
      .pages.map((page) => page.key);
  expect(keys(true, true)).toContain("map");
  expect(keys(true)).not.toContain("map");
  expect(keys(false, true)).not.toContain("map");
  const place = rowPlaceFor("dashboard", "/reports/map");
  expect(
    ["dashboard", "reports", "leakage", "market", "map"].filter((key) =>
      pageHere(key, place, true),
    ),
  ).toEqual(["map"]);
});

it("has Founders Brain right below Ask Dipak, only where the company has it", () => {
  const results = (brain?: boolean) =>
    sidebarAreas({ organisation: true, team: false, manager: false, brain })
      .find((area) => area.label === "Results")!
      .pages.map((page) => [page.label, page.href]);
  expect(results(true).slice(-2)).toEqual([
    ["Ask Dipak", "/ask-dipak"],
    ["Founders Brain", "/ask-dipak?view=brain"],
  ]);
  expect(results().flat()).not.toContain("Founders Brain");
});
