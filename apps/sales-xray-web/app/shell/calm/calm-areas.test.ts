import { describe, expect, it } from "vitest";

import {
  areaFor,
  calmAreas,
  calmPanel,
  homePages,
  litItem,
  type CalmAreaKey,
  type CalmViewer,
} from "./calm-areas";
import map from "./ia-routes.json";
import { MAP_SIDE } from "../../settings/settings-map";
import { manageHref, manageNav } from "./manage-nav";

const org = (role: string): CalmViewer => ({ kind: "organisation", role });
const OWNER = org("owner");
const ADMIN = org("admin");
const MANAGER = org("manager");
const SELLER = org("member");
const VIEWER = org("viewer");
const FINANCE = org("finance");
const PERSONAL: CalmViewer = { kind: "personal", role: null };
const GUEST: CalmViewer = { kind: "guest", role: null };

const labels = (viewer: CalmViewer) =>
  calmAreas(viewer).map((area) =>
    area.readOnly ? `${area.label} (read only)` : area.label,
  );
const rows = (key: CalmAreaKey, viewer: CalmViewer) =>
  calmPanel(key, viewer).flatMap((section) =>
    section.items.map((item) =>
      item.readOnly ? `${item.label} (read only)` : item.label,
    ),
  );

describe("the rail's areas (IA §1.2, exact labels in order)", () => {
  const ALL = [
    "Home",
    "Tasks",
    "Leads",
    "Chats",
    "Calls",
    "Ask Dipak",
    "Results",
    "Manage",
  ];
  it.each([
    ["owner", OWNER, ALL],
    ["admin", ADMIN, ALL],
    ["sales manager", MANAGER, ALL],
    ["salesperson", SELLER, ALL.slice(0, 7)],
    [
      "viewer",
      VIEWER,
      [
        "Home",
        "Leads (read only)",
        "Calls",
        "Ask Dipak",
        "Results",
        "Manage (read only)",
      ],
    ],
    [
      "finance",
      FINANCE,
      ["Home", "Calls", "Ask Dipak", "Results", "Manage (read only)"],
    ],
    [
      "personal workspace",
      PERSONAL,
      ["Home", "Leads", "Calls", "Ask Dipak", "Results"],
    ],
    ["signed out", GUEST, ["Home", "Upload a call", "Sign in"]],
  ])("%s", (_, viewer, expected) => {
    expect(labels(viewer)).toEqual(expected);
  });

  it("never shows Tasks, Leads or Chats without leads.work (finance)", () => {
    const keys = calmAreas(FINANCE).map((area) => area.key);
    for (const key of ["tasks", "leads", "chats"])
      expect(keys).not.toContain(key);
  });

  it("opens each area on a page that exists today", () => {
    const hrefs = Object.fromEntries(
      calmAreas(OWNER).map((area) => [area.key, area.href]),
    );
    expect(hrefs).toEqual({
      home: "/dashboard",
      tasks: "/leads?tab=tasks",
      leads: "/leads",
      chats: "/chats",
      calls: "/analysis/calls",
      ask: "/ask-dipak",
      results: "/reports",
      manage: "/settings/team",
    });
    // Finance opens Manage on Plan & billing (IA §1.2).
    expect(manageHref(FINANCE)).toBe("/settings/plan");
    expect(calmAreas(GUEST, { uploadHref: "/?new=1" })[1].href).toBe("/?new=1");
  });
});

describe("the side panel's pages", () => {
  it("Home: shortcuts by role", () => {
    expect(rows("home", OWNER)).toEqual([
      "Add lead",
      "Upload calls",
      "Invite people",
    ]);
    expect(rows("home", SELLER)).toEqual(["Add lead", "Upload calls"]);
    expect(rows("home", PERSONAL)).toEqual(["Upload calls"]);
    expect(rows("home", GUEST)).toEqual([]);
    // Pages of no area (You) keep Home's shortcuts.
    expect(rows(null as unknown as CalmAreaKey, SELLER)).toEqual(
      rows("home", SELLER),
    );
  });

  // 22 Dec 2026: late, today's and coming tasks stand on one page, so the
  // three rows that opened it are one.
  it("Founders Brain: below Ask Dipak's chat and on Home, where it is on", () => {
    const names = (key: CalmAreaKey, viewer: CalmViewer, brain: boolean) =>
      [
        ...calmPanel(key, viewer, { brain }),
        ...(key === "home" ? homePages(viewer, { brain }) : []),
      ].flatMap((section) => section.items.map((item) => item.label));
    for (const viewer of [OWNER, ADMIN, MANAGER, SELLER]) {
      expect(names("ask", viewer, true)[1]).toBe("Founders Brain");
      expect(names("home", viewer, true)).toContain("Founders Brain");
      expect(names("ask", viewer, false)).not.toContain("Founders Brain");
      expect(names("home", viewer, false)).not.toContain("Founders Brain");
    }
  });

  it("Tasks: the one page, then My work", () => {
    expect(rows("tasks", SELLER)).toEqual(["Tasks", "My work"]);
  });

  it("Leads: the views; the Bin only for those who may delete", () => {
    const views = [
      "To call today",
      "Never called",
      "Follow-ups today",
      "Interested",
      "All leads",
      "Money to collect",
      "Products",
      "Board",
      "Prospects",
      "Notes",
      "Test leads",
      "Older",
      "Archived",
    ];
    expect(rows("leads", OWNER)).toEqual([...views, "Bin"]);
    expect(rows("leads", ADMIN)).toEqual([...views, "Bin"]);
    expect(rows("leads", MANAGER)).toEqual(views);
    expect(rows("leads", SELLER)).toEqual(views);
    expect(rows("leads", VIEWER)).toEqual(
      views.map((view) => `${view} (read only)`),
    );
    const personal = calmPanel("leads", PERSONAL);
    expect(personal[0].items).toEqual([]);
    expect(personal[0].note).toBe("Leads work inside a company");
    // Never called and Follow-ups today sit under To call today.
    const subs = calmPanel("leads", SELLER)[0].items.filter((item) => item.sub);
    expect(subs.map((item) => item.label)).toEqual([
      "Never called",
      "Follow-ups today",
    ]);
  });

  it("Chats has no panel pages", () => {
    expect(calmPanel("chats", SELLER)).toEqual([]);
  });

  it("Calls: the views, recording setup for team viewers, Upload calls", () => {
    expect(rows("calls", SELLER)).toEqual([
      "All calls",
      "Need a look",
      "Reports",
      "Your phone calls",
      "Upload calls",
    ]);
    expect(rows("calls", MANAGER)).toContain("Call recording set up");
    expect(
      calmPanel("calls", SELLER, { uploadHref: "/?new=1" })[0].items.at(-1)
        ?.href,
    ).toBe("/?new=1");
  });

  it("Ask Dipak: each page by its own name; the first holds Chat and Lessons", () => {
    expect(rows("ask", PERSONAL)).toEqual([
      "Ask Dipak",
      "All lessons",
      "Pinned skills",
      "Practice",
      "My learning",
    ]);
    expect(rows("ask", SELLER)).not.toContain("Team training");
    expect(rows("ask", MANAGER)).toEqual(
      expect.arrayContaining(["Practice", "Team training"]),
    );
    // An owner sees the team's page; they don't practise here.
    expect(rows("ask", OWNER)).toContain("Team training");
    expect(rows("ask", OWNER)).not.toContain("Practice");
  });

  it.each([
    [
      "owner",
      OWNER,
      [
        "Results",
        "Revenue leakage",
        "Campaigns",
        "Growth",
        "Coaching",
        "Insights",
        "Analytics",
        "Outreach",
      ],
    ],
    [
      "manager",
      MANAGER,
      [
        "Results",
        "Revenue leakage",
        "Campaigns",
        "Growth",
        "Coaching",
        "Insights",
        "Analytics",
        "Outreach",
      ],
    ],
    // It counts everybody's leads, so a salesperson has no row for it.
    [
      "salesperson",
      SELLER,
      ["Results", "Growth", "Coaching", "Analytics", "Outreach"],
    ],
    [
      "viewer",
      VIEWER,
      [
        "Results",
        "Revenue leakage",
        "Growth",
        "Insights",
        "Analytics",
        "Outreach",
      ],
    ],
    ["finance", FINANCE, ["Results", "Coaching"]],
    ["personal", PERSONAL, ["Results", "Coaching"]],
  ])("Results for %s (IA §1.4)", (_, viewer, expected) => {
    expect(rows("results", viewer)).toEqual(expected);
  });

  it("has the Map once it has a place on it, for who reads leads", () => {
    const has = (viewer: CalmViewer, map: boolean) =>
      calmPanel("results", viewer, { map })[0].items.some(
        (item) => item.href === "/reports/map",
      );
    for (const viewer of [OWNER, MANAGER, SELLER, VIEWER]) {
      expect(has(viewer, true)).toBe(true);
      expect(has(viewer, false)).toBe(false);
    }
    expect(has(FINANCE, true)).toBe(false);
    expect(has(PERSONAL, true)).toBe(false);
  });
});

describe("Manage's groups (IA §1.5, last paragraph)", () => {
  const groups = (viewer: CalmViewer) =>
    manageNav(viewer).map((group) => [
      group.label,
      group.items.map((item) =>
        item.readOnly ? `${item.label} (read only)` : item.label,
      ),
    ]);
  const LEADS = [
    "Who gets new leads",
    "Connected apps",
    "Lead sources",
    "Lead stages",
    "Keep lists fresh",
    "Duplicates",
    "AI replies",
  ];
  const CALLS = ["Sellers' phones", "AI on calls"];

  it("owners and admins see all four groups", () => {
    const all = [
      ["Leads", LEADS],
      ["Calls", CALLS],
      ["Company", ["Team & roles", "Company", "Plan & billing"]],
      ["Set once", ["Sounds for everyone", "Developers"]],
    ];
    expect(groups(OWNER)).toEqual(all);
    expect(groups(ADMIN)).toEqual(all);
  });

  it("managers see all but Plan & billing and Developers", () => {
    expect(groups(MANAGER)).toEqual([
      [
        "Leads",
        LEADS.map((label) =>
          label === "Keep lists fresh" ? "Keep lists fresh (read only)" : label,
        ),
      ],
      ["Calls", CALLS],
      ["Company", ["Team & roles", "Company (read only)"]],
      ["Set once", ["Sounds for everyone"]],
    ]);
  });

  // 22 Dec 2026: Settings on a phone, its page and this list named and
  // ordered the same settings in three ways.
  it("stands in the order of Settings' own map", () => {
    const map = MAP_SIDE.flatMap((card) => card.ids.map(String));
    const here = manageNav(OWNER)
      .flatMap((group) => group.items)
      .map((item) => map.indexOf(item.href.replace("/settings/", "")))
      .filter((at) => at >= 0);
    expect(here.length).toBeGreaterThan(9);
    expect(here).toEqual([...here].sort((a, b) => a - b));
  });

  it("viewers see the team and the company, read only", () => {
    expect(groups(VIEWER)).toEqual([
      ["Company", ["Team & roles (read only)", "Company (read only)"]],
    ]);
  });

  it("finance sees Plan & billing, plus Company and Team & roles read only", () => {
    expect(groups(FINANCE)).toEqual([
      [
        "Company",
        ["Team & roles (read only)", "Company (read only)", "Plan & billing"],
      ],
    ]);
  });

  it("salespeople and personal workspaces get no Manage", () => {
    expect(manageNav(SELLER)).toEqual([]);
    expect(manageNav(PERSONAL)).toEqual([]);
    expect(manageNav(GUEST)).toEqual([]);
  });

  it("opens Duplicates on its own page, for whoever runs the leads", () => {
    for (const viewer of [OWNER, ADMIN, MANAGER])
      expect(
        manageNav(viewer)
          .flatMap((group) => group.items)
          .find((item) => item.key === "duplicates"),
      ).toEqual({
        key: "duplicates",
        label: "Duplicates",
        href: "/settings/duplicates",
      });
    for (const viewer of [VIEWER, FINANCE, SELLER, PERSONAL])
      expect(rows("manage", viewer)).not.toContain("Duplicates");
    expect(areaFor("/settings/duplicates", "")).toBe("manage");
  });
});

describe("areaFor (IA §2): every address in the route map", () => {
  const KEY: Record<string, CalmAreaKey | null> = {
    Home: "home",
    Tasks: "tasks",
    Leads: "leads",
    Chats: "chats",
    Calls: "calls",
    "Ask Dipak": "ask",
    Results: "results",
    Manage: "manage",
    You: null,
    Help: null,
    outside: null,
    public: null,
  };
  type Row = { old: string; path: string | null; area: string };
  const routes = (map.routes as Row[]).filter((row) => row.path !== null);

  it.each(routes.map((row) => [row.old, row.area]))("%s → %s", (old, area) => {
    const concrete = old.replace(/<[^>]+>/g, "x").replace(/…/g, "x");
    const [address] = concrete.split("#");
    const [pathname, search = ""] = address.split("?");
    expect(areaFor(pathname, search)).toBe(KEY[area]);
  });

  it("reads the review fixtures as the pages they show", () => {
    expect(areaFor("/review-fixture/home", "ui=calm")).toBe("home");
    expect(areaFor("/review-fixture/leads", "ui=calm")).toBe("leads");
    expect(areaFor("/review-fixture/hub", "")).toBe("manage");
    expect(areaFor("/review-fixture/settings", "")).toBeNull();
    expect(areaFor("/review-fixture/kit", "")).toBeNull();
  });
});

describe("the lit panel row", () => {
  it.each([
    ["leads", SELLER, "/leads", "", "leads:to-call"],
    ["leads", SELLER, "/leads", "tab=board", "leads:board"],
    ["leads", SELLER, "/leads", "tab=all&stage=open&q=a", "leads:all"],
    ["leads", SELLER, "/leads", "tab=all&stage=test", "leads:test"],
    ["leads", SELLER, "/leads", "contact=never", "leads:never"],
    ["leads", OWNER, "/leads/shelf", "shelf=bin", "leads:bin"],
    ["leads", SELLER, "/prospects/abc", "", "leads:found"],
    ["calls", SELLER, "/analysis/calls", "tab=review", "calls:review"],
    ["calls", SELLER, "/analysis/calls", "q=pune", "calls:all"],
    ["ask", SELLER, "/ask-dipak", "lesson=L12", "ask:lessons"],
    ["results", SELLER, "/performance", "", "results:growth"],
    ["results", OWNER, "/organisation", "tab=analytics", "results:numbers"],
    ["manage", OWNER, "/settings/team", "", "company:team"],
    ["manage", OWNER, "/organisation/stages", "", "leads:stages"],
    ["manage", OWNER, "/settings/sources", "", "leads:facebook"],
    ["manage", OWNER, "/account/billing/return", "order=1", "company:plan"],
  ] as const)("%s: %s ?%s lights %s", (area, viewer, path, search, key) => {
    expect(litItem(calmPanel(area, viewer), path, search)).toBe(key);
  });

  it("lights nothing on Manage's hub", () => {
    expect(litItem(calmPanel("manage", OWNER), "/organisation", "")).toBe(null);
  });
});
