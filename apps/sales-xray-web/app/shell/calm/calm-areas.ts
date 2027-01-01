/**
 * The calm desktop's areas and side-panel pages (BUILD-PLAN S1a, direction A
 * "Calm Command", IA.md §1.2-§1.4 and §2). Pure: no React, no reads. The rail
 * shows the areas a role may use, in IA §1.2's order; the panel beside it the
 * lit area's pages. Every page is an address that works today (IA §2: every
 * old address keeps working); pages the IA adds later link to where their
 * content lives now. Roles come from organisation/roles.ts capabilities.
 */
import { can } from "../../organisation/roles";
import { ALL_LEADS_HREF, type SidebarPage } from "../sidebar-areas";
import { manageHref, manageNav, type ManageGroup } from "./manage-nav";

export type CalmAreaKey =
  | "home"
  | "tasks"
  | "leads"
  | "chats"
  | "calls"
  | "ask"
  | "results"
  | "manage"
  /** Signed out only (IA §1.2, last column). */
  | "signin";

/** Who is looking: the selected workspace's kind and the role in it. */
export type CalmViewer = {
  kind: "guest" | "personal" | "organisation" | "unknown";
  role: string | null;
};

export type CalmArea = {
  key: CalmAreaKey;
  label: string;
  href: string;
  /** Viewer's Leads and Manage (IA §1.2): read, change nothing. */
  readOnly?: boolean;
};

/** A panel row: one of the area's pages (SidebarPage's key, label, href). */
export type CalmItem = Pick<SidebarPage, "key" | "label" | "href"> & {
  /** Lined up under the row above, without an icon (Never called). */
  sub?: boolean;
  readOnly?: boolean;
  /** Other addresses that light this row; `*` takes any value. */
  also?: string[];
  /** Opens in place instead of leaving the page. */
  action?: "add-lead";
  /** Starts a small group inside its section, under this quiet heading
   *  (Calls: Your calls, Set up; owner, 15 Dec 2026: "a nice hierarchy"). */
  group?: string;
};

export type CalmSection = {
  key: string;
  /** The section's heading (the area's name, Shortcuts, People…). */
  title: string;
  items: CalmItem[];
  /** One quiet line instead of rows (Leads outside a company). */
  note?: string;
};

export type CalmOptions = {
  /** Where Upload calls goes (the shell's New analysis address). */
  uploadHref?: string;
  /** Where Home goes for a visitor. */
  homeHref?: string;
  /** Founders Brain is on for this company (ask-dipak/brain-on.ts). */
  brain?: boolean;
  /** The map has a place on it (map/map-door.ts). */
  map?: boolean;
  /** Your market is on for this company (market/market-on.ts). */
  market?: boolean;
};

const UPLOAD = "/analysis/new";

const LABEL: Record<Exclude<CalmAreaKey, "manage">, [string, string]> = {
  home: ["Home", "/dashboard"],
  tasks: ["Tasks", "/leads?tab=tasks"],
  leads: ["Leads", "/leads"],
  chats: ["Chats", "/chats"],
  calls: ["Calls", "/analysis/calls"],
  ask: ["Ask Dipak", "/ask-dipak"],
  results: ["Results", "/reports"],
  signin: ["Sign in", "/login"],
};

const area = (key: Exclude<CalmAreaKey, "manage">, extra = {}): CalmArea => ({
  key,
  label: LABEL[key][0],
  href: LABEL[key][1],
  ...extra,
});

const inOrg = (viewer: CalmViewer) => viewer.kind === "organisation";
const works = (viewer: CalmViewer) =>
  inOrg(viewer) && can(viewer.role, "leads.work");
const seesTeam = (viewer: CalmViewer) =>
  inOrg(viewer) && can(viewer.role, "team.view");

/** The rail's areas for this viewer, in IA §1.2's order. */
export function calmAreas(
  viewer: CalmViewer,
  { uploadHref = UPLOAD, homeHref = "/" }: CalmOptions = {},
): CalmArea[] {
  if (viewer.kind === "guest")
    return [
      { ...area("home"), href: homeHref },
      { key: "calls", label: "Upload a call", href: uploadHref },
      area("signin"),
    ];
  const list: CalmArea[] = [area("home")];
  if (works(viewer)) list.push(area("tasks"));
  // Viewers read the team's leads; a personal workspace gets the prompt
  // "Leads work inside a company" (IA §1.2).
  if (works(viewer) || viewer.kind === "personal") list.push(area("leads"));
  else if (seesTeam(viewer)) list.push(area("leads", { readOnly: true }));
  if (works(viewer)) list.push(area("chats"));
  list.push(area("calls"), area("ask"), area("results"));
  if (inOrg(viewer) && manageNav(viewer).length) {
    const manager = can(viewer.role, "leads.manage");
    list.push({
      key: "manage",
      label: "Manage",
      href: manageHref(viewer),
      ...(manager ? {} : { readOnly: true }),
    });
  }
  return list;
}

/** The company's own answers, one click away from Home and from Ask Dipak. */
const BRAIN: CalmItem = {
  key: "brain",
  label: "Founders Brain",
  href: "/ask-dipak?view=brain",
};

/** The lit area's side panel (A, Final round 3). */
export function calmPanel(
  key: CalmAreaKey | null,
  viewer: CalmViewer,
  {
    uploadHref = UPLOAD,
    brain = false,
    map = false,
    market = false,
  }: CalmOptions = {},
): CalmSection[] {
  // A visitor has nothing to list: the rail's Upload a call and Sign in.
  if (viewer.kind === "guest") return [];
  const org = inOrg(viewer);
  switch (key) {
    case "tasks":
      // Links into Leads' Tasks until S4b gives Tasks its own page. The late,
      // today's and coming tasks stand on it together, so it is one row.
      return [
        {
          key: "tasks",
          title: "Tasks",
          items: [
            {
              key: "all",
              label: "Tasks",
              href: "/leads?tab=tasks",
              also: [
                "/leads?tab=tasks&tasks=overdue",
                "/leads?tab=tasks&tasks=today",
                "/leads?tab=tasks&tasks=upcoming",
              ],
            },
            { key: "work", label: "My work", href: "/leads?tab=work" },
          ],
        },
      ];
    case "leads": {
      if (!org)
        return [
          {
            key: "leads",
            title: "Leads",
            items: [],
            note: "Leads work inside a company",
          },
        ];
      const readOnly = !works(viewer);
      const items: CalmItem[] = [
        {
          key: "to-call",
          label: "To call today",
          href: "/leads?view=to_call",
          also: ["/leads"],
        },
        {
          key: "never",
          label: "Never called",
          href: "/leads?contact=never",
          sub: true,
        },
        {
          key: "follow-ups",
          label: "Follow-ups today",
          href: "/leads?view=follow_ups&when=today",
          sub: true,
          also: ["/leads?view=follow_ups"],
        },
        {
          key: "interested",
          label: "Interested",
          href: "/leads?view=interested",
        },
        {
          key: "all",
          label: "All leads",
          href: ALL_LEADS_HREF,
          also: ["/leads?view=all", "/leads?tab=all"],
        },
        { key: "money", label: "Money to collect", href: "/leads/money" },
        { key: "products", label: "Products", href: "/leads/products" },
        { key: "board", label: "Board", href: "/leads?tab=board" },
        // Was Prospects; /prospects becomes /leads?from=calls (IA §2.1).
        {
          key: "found",
          label: "Prospects",
          href: "/prospects",
          also: ["/prospects/*", "/leads?from=calls"],
        },
        { key: "notes", label: "Notes", href: "/leads/notes" },
        {
          key: "test",
          label: "Test leads",
          href: "/leads?tab=all&stage=test",
        },
        { key: "older", label: "Older", href: "/leads/older" },
        {
          key: "archived",
          label: "Archived",
          href: "/leads/shelf?shelf=archived",
          also: ["/leads/shelf"],
        },
      ];
      if (can(viewer.role, "leads.delete"))
        items.push({
          key: "bin",
          label: "Bin",
          href: "/leads/shelf?shelf=bin",
        });
      return [
        {
          key: "leads",
          title: "Leads",
          items: readOnly
            ? items.map((item) => ({ ...item, readOnly: true }))
            : items,
        },
      ];
    }
    case "chats":
      return [];
    case "calls": {
      const items: CalmItem[] = [
        { key: "all", label: "All calls", href: "/analysis/calls" },
        {
          key: "review",
          // As the page names what it shows.
          label: "Need a look",
          href: "/analysis/calls?tab=review",
          also: ["/analysis/calls?status=attention"],
        },
        {
          key: "ready",
          label: "Reports",
          href: "/analysis/calls?tab=ready",
        },
        {
          key: "mine",
          label: "Your phone calls",
          href: "/analysis/calls?view=calls",
          also: ["/calls"],
          group: "Your calls",
        },
      ];
      const team = seesTeam(viewer);
      if (team)
        items.push({
          key: "phones",
          label: "Call recording set up",
          href: "/settings/phones",
          group: "Set up",
        });
      items.push({
        key: "upload",
        label: "Upload calls",
        href: uploadHref,
        also: ["/analysis/new", "/analysis/calls?view=analyse"],
        ...(team ? {} : { group: "Set up" }),
      });
      return [{ key: "calls", title: "Calls", items }];
    }
    case "ask":
      return [
        {
          key: "ask",
          title: "Ask Dipak",
          items: [
            {
              // The page itself holds both, Chat and Lessons.
              key: "chat",
              label: "Ask Dipak",
              href: "/ask-dipak",
              also: ["/ask-dipak?view=history", "/ask-dipak?view=search"],
            },
            ...(brain ? [BRAIN] : []),
            {
              key: "lessons",
              label: "All lessons",
              href: "/ask-dipak?view=topics",
              also: [
                "/ask-dipak?topic=*",
                "/ask-dipak?category=*",
                "/ask-dipak?lesson=*",
              ],
            },
            {
              key: "missions",
              label: "Pinned skills",
              href: "/ask-dipak?view=missions",
            },
            ...(!org || viewer.role === "member" || viewer.role === "manager"
              ? [
                  {
                    key: "practice",
                    label: "Practice",
                    href: "/ask-dipak?practice=today",
                  },
                ]
              : []),
            ...(seesTeam(viewer)
              ? [
                  {
                    key: "training",
                    label: "Team training",
                    href: "/ask-dipak?practice=team",
                  },
                ]
              : []),
            {
              key: "saved",
              label: "My learning",
              href: "/ask-dipak?view=saved",
            },
          ],
        },
      ];
    case "results":
      return [
        {
          key: "results",
          title: "Results",
          items: resultsPages(viewer, map, market),
        },
      ];
    case "manage":
      return manageNav(viewer).map((group: ManageGroup) => ({
        key: group.key,
        title: group.label,
        items: group.items,
      }));
    case "signin":
      return [];
    default: {
      // Home, and the pages of no area (You): Home's shortcuts.
      const items: CalmItem[] = [];
      if (works(viewer))
        items.push({
          key: "add-lead",
          label: "Add lead",
          href: "/leads#add=lead",
          action: "add-lead",
        });
      items.push({ key: "upload", label: "Upload calls", href: uploadHref });
      if (org && can(viewer.role, "members.manage"))
        items.push({
          key: "invite",
          label: "Invite people",
          href: "/settings/team",
        });
      return [{ key: "shortcuts", title: "Shortcuts", items }];
    }
  }
}

/**
 * Home's column: the pages the rail has no icon for, one click away, above
 * what you opened last (recents.ts).
 */
export function homePages(
  viewer: CalmViewer,
  { brain = false }: CalmOptions = {},
): CalmSection[] {
  if (viewer.kind === "guest") return [];
  const items: CalmItem[] = brain ? [BRAIN] : [];
  if (inOrg(viewer) && can(viewer.role, "leads.manage"))
    items.push({
      key: "team-day",
      label: "Team today",
      href: "/organisation/team",
    });
  if (works(viewer))
    items.push(
      {
        key: "follow-ups",
        label: "Follow-ups today",
        href: "/leads?view=follow_ups&when=today",
      },
      { key: "never", label: "Never called", href: "/leads?contact=never" },
      { key: "board", label: "Board", href: "/leads?tab=board" },
    );
  items.push(
    {
      key: "review",
      label: "Calls that need a look",
      href: "/analysis/calls?tab=review",
    },
    { key: "ready", label: "Reports", href: "/analysis/calls?tab=ready" },
  );
  if (works(viewer) || seesTeam(viewer))
    items.push({ key: "growth", label: "Growth", href: "/growth" });
  return [{ key: "home", title: "Go to", items }];
}

/** Results' pages per role (IA §1.4). */
function resultsPages(
  viewer: CalmViewer,
  map = false,
  market = false,
): CalmItem[] {
  const org = inOrg(viewer);
  const role = viewer.role;
  const finance = org && !works(viewer) && !seesTeam(viewer);
  const items: CalmItem[] = [
    { key: "overview", label: "Results", href: "/reports" },
  ];
  if (seesTeam(viewer))
    items.push({
      key: "leakage",
      label: "Revenue leakage",
      href: "/reports/leakage",
    });
  if (org && can(role, "leads.manage"))
    items.push({
      key: "campaigns",
      label: "Campaigns",
      href: "/reports/campaigns",
    });
  // Where your leads and customers are, once there is one: everyone who works
  // or reads leads.
  if (org && !finance && map)
    items.push({ key: "map", label: "Map", href: "/reports/map" });
  // An extra: only where it is turned on (26 Dec 2026).
  if (seesTeam(viewer) && market)
    items.push({
      key: "market",
      label: "Your market",
      href: "/reports/market",
    });
  if (org && !finance)
    items.push({
      key: "growth",
      label: "Growth",
      href: "/growth",
      also: ["/performance"],
    });
  // Viewers change nothing, so they get no coaching of their own.
  if (!(org && can(role, "team.view") && !can(role, "leads.work")))
    items.push({
      key: "coaching",
      label: "Coaching",
      href: "/coaching",
      also: ["/coaching/guide"],
    });
  if (seesTeam(viewer))
    items.push({
      key: "insights",
      label: "Insights",
      href: "/organisation/insights",
    });
  if (org && !finance)
    items.push(
      {
        key: "numbers",
        label: "Analytics",
        // Until S7 builds /results/numbers.
        href: "/leads?tab=numbers",
        also: [
          "/results/numbers",
          "/leads/summary",
          "/organisation?tab=analytics",
        ],
      },
      { key: "messages", label: "Outreach", href: "/outreach" },
    );
  return items;
}

/* ----- Where an address belongs (IA §2) -------------------------------- */

/** The Manage sections that are /settings/<id> pages (IA §1.5). */
const MANAGE_SETTINGS = new Set([
  "team",
  "lead-rules",
  "stages",
  "keep-lists-fresh",
  "sources",
  "phones",
  "call-ai",
  "team-sounds",
  "apps",
  "ai-replies",
  "developers",
  "pulse",
  "organisation",
  "plan",
  // The IA's new Manage pages (S7b).
  "forms",
  "targets",
  "tags",
  "duplicates",
  "messages",
  "team-alerts",
]);

/** Review fixtures stand for the page they show (local review, CI frames). */
const FIXTURES: Record<string, string> = {
  home: "/dashboard",
  leads: "/leads",
  older: "/leads/older",
  "keep-lists-fresh": "/settings/keep-lists-fresh",
  duplicates: "/settings/duplicates",
  prospects: "/prospects",
  chats: "/chats",
  calls: "/analysis/calls",
  "report-library": "/analysis/calls",
  "ask-dipak": "/ask-dipak",
  reports: "/reports",
  leakage: "/reports/leakage",
  campaigns: "/reports/campaigns",
  market: "/reports/market",
  map: "/reports/map",
  growth: "/growth",
  coaching: "/coaching",
  insights: "/organisation/insights",
  analytics: "/organisation?tab=analytics",
  hub: "/organisation",
  settings: "/settings",
  "billing-journey": "/settings/plan",
  plans: "/plans",
  developers: "/settings/developers",
  connections: "/settings/apps",
  "lead-stages": "/settings/stages",
  "lead-sources": "/settings/sources",
  "call-ai": "/settings/call-ai",
};

/** An address as the app reads it: its path and its query. */
export function placeOf(
  pathname: string | null | undefined,
  search: string | null | undefined,
): { path: string; params: URLSearchParams } {
  let path = (pathname || "/").replace(/(.)\/+$/, "$1");
  let query = (search ?? "").replace(/^\?/, "");
  const fixture = /^\/review-fixture\/([^/]+)/.exec(path)?.[1];
  if (fixture && FIXTURES[fixture]) {
    const [fixturePath, fixtureQuery = ""] = FIXTURES[fixture].split("?");
    path = fixturePath;
    query = fixtureQuery;
  }
  return { path, params: new URLSearchParams(query) };
}

const under = (path: string, root: string) =>
  path === root || path.startsWith(`${root}/`);

/**
 * The area an address lights (IA §2), or null for the pages of no area: You
 * (your settings, account, the phone app), sign-in and the public site.
 */
export function areaFor(
  pathname: string | null | undefined,
  search?: string | null,
): CalmAreaKey | null {
  const { path, params } = placeOf(pathname, search);
  const tab = params.get("tab");
  if (path === "/") return params.has("call") ? "calls" : "home";
  if (under(path, "/dashboard")) return "home";
  if (under(path, "/tasks")) return "tasks";
  if (path === "/leads") {
    if (tab === "tasks" || tab === "work") return "tasks";
    if (tab === "numbers") return "results";
    if (tab === "team" || tab === "sources" || tab === "stages")
      return "manage";
    if (params.has("app")) return null;
    return "leads";
  }
  if (under(path, "/leads/summary")) return "results";
  if (under(path, "/leads/alerts")) return "home";
  if (under(path, "/leads") || under(path, "/prospects")) return "leads";
  if (under(path, "/chats")) return "chats";
  if (
    under(path, "/analysis") ||
    under(path, "/calls") ||
    under(path, "/provider-review")
  )
    return "calls";
  if (under(path, "/ask-dipak")) return "ask";
  if (
    ["/reports", "/growth", "/performance", "/coaching", "/outreach"].some(
      (root) => under(path, root),
    ) ||
    under(path, "/review") ||
    under(path, "/results") ||
    under(path, "/organisation/insights")
  )
    return "results";
  if (path === "/organisation" && tab === "analytics") return "results";
  if (under(path, "/organisation/invites")) return null;
  if (under(path, "/organisation/team")) return "home";
  if (under(path, "/organisation") || under(path, "/manage")) return "manage";
  if (under(path, "/settings/group")) {
    const group = path.split("/")[3];
    return group === "just-me" || group === "this-phone" ? null : "manage";
  }
  if (under(path, "/settings")) {
    const section = path.split("/")[2];
    return section && MANAGE_SETTINGS.has(section) ? "manage" : null;
  }
  if (
    under(path, "/billing") ||
    under(path, "/account/billing") ||
    under(path, "/plans")
  )
    return "manage";
  return null;
}

/* ----- Which row is lit --------------------------------------------------- */

/** How well an address matches a row's href: -1 not at all, else how many
 *  of its query keys it shares (the most specific row wins). */
export function matchScore(
  href: string,
  path: string,
  params: URLSearchParams,
): number {
  const [hrefPath, hrefQuery = ""] = href.split("#")[0].split("?");
  const wild = hrefPath.endsWith("/*");
  if (wild ? !under(path, hrefPath.slice(0, -2)) : hrefPath !== path) return -1;
  const wanted = new URLSearchParams(hrefQuery);
  let score = 0;
  for (const [key, value] of wanted) {
    const here = params.get(key);
    if (here === null || (value !== "*" && here !== value)) return -1;
    score += 1;
  }
  return score;
}

/** The key of the panel row this address lights, or null. */
export function litItem(
  sections: readonly CalmSection[],
  pathname: string | null | undefined,
  search?: string | null,
): string | null {
  const { path, params } = placeOf(pathname, search);
  let best: { key: string; score: number } | null = null;
  for (const section of sections)
    for (const item of section.items) {
      if (item.action) continue;
      for (const href of [item.href, ...(item.also ?? [])]) {
        const score = matchScore(href, path, params);
        if (score >= 0 && (!best || score > best.score))
          best = { key: `${section.key}:${item.key}`, score };
      }
    }
  return best?.key ?? null;
}
