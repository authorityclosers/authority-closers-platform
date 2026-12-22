import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

import { calmAreas, calmPanel, type CalmViewer } from "./calm-areas";
import map from "./ia-routes.json";

/**
 * The calm desktop's route map (IA §2, BUILD-PLAN S0): every old address
 * keeps working. Each one is a page of this app (or a redirect in
 * next.config.ts) and names the sidebar area it lights. ia-routes.json is
 * generated from ~/orch/boards/sx-uiux/IA.md §2 by tools/ia_routes.py.
 */

const APP = join(__dirname, "..", "..");

/** The IA's new canonical pages, not built yet. Only shrinks: a slice that
 *  adds one of these pages removes it here. */
const PLANNED = ["/manage", "/manage/setup", "/results/numbers", "/tasks"];

function pagePatterns(root = APP): RegExp[] {
  const found: RegExp[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) {
        if (!name.startsWith("_") && name !== "node_modules") walk(path);
      } else if (name === "page.tsx") {
        const parts = relative(root, dir)
          .split(sep)
          .filter((part) => part && !/^\(.*\)$/.test(part))
          .map((part) =>
            /^\[\.\.\..+\]$/.test(part)
              ? ".+"
              : /^\[.+\]$/.test(part)
                ? "[^/]+"
                : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
          );
        found.push(new RegExp(`^/${parts.join("/")}$`));
      }
    }
  };
  walk(root);
  return found;
}

function redirectSources(): string[] {
  const config = readFileSync(join(APP, "..", "next.config.ts"), "utf8");
  return [...config.matchAll(/source:\s*"([^"]+)"/g)].map((hit) => hit[1]);
}

type Row = {
  old: string;
  path: string | null;
  home: string;
  area: string;
  behaviour: string;
  to: string | null;
};
const rows = map.routes as Row[];
const pages = pagePatterns();
const redirects = new Set(redirectSources());
const reachable = (path: string) => {
  const concrete = path.replace(/<[^>]+>/g, "x");
  return redirects.has(path) || pages.some((page) => page.test(concrete));
};

describe("calm desktop reach (IA §2)", () => {
  it("covers the whole route map", () => {
    expect(rows.length).toBeGreaterThanOrEqual(100);
    expect(new Set(rows.map((row) => row.old)).size).toBe(rows.length);
    for (const must of [
      "/dashboard",
      "/leads",
      "/leads/notes",
      "/leads/shelf?shelf=archived",
      "/ask-dipak",
      "/outreach",
      "/analysis/sample",
      "/settings/apps",
      "/organisation/stages",
    ])
      expect(rows.map((row) => row.old)).toContain(must);
  });

  it("names a known area for every address", () => {
    for (const row of rows) {
      if (row.path === null) {
        // A hash that works on any page (#settings).
        expect(row.old.startsWith("#"), row.old).toBe(true);
        expect(row.area).toBe("any");
        continue;
      }
      expect(map.areas, row.old).toContain(row.area);
      expect(row.home.length, row.old).toBeGreaterThan(2);
    }
  });

  it("maps every old address to a page that exists (or is planned)", () => {
    const missing = new Set<string>();
    for (const row of rows) {
      for (const path of [row.path, row.to]) {
        if (path !== null && !reachable(path)) missing.add(path);
      }
    }
    expect([...missing].sort()).toEqual([...PLANNED].sort());
  });

  it("keeps the IA's lit areas for the pages that move", () => {
    const area = (old: string) => rows.find((row) => row.old === old)?.area;
    expect(area("/ask-dipak")).toBe("Ask Dipak");
    expect(area("/performance")).toBe("Results");
    expect(area("/organisation?tab=analytics")).toBe("Results");
    expect(area("/leads?tab=tasks")).toBe("Tasks");
    expect(area("/leads/alerts?kind=first_call")).toBe("Home");
    expect(area("/settings/team")).toBe("Manage");
    expect(area("/settings/profile")).toBe("You");
    expect(area("/prospects")).toBe("Leads");
    expect(area("/login?next=")).toBe("outside");
  });
});

// The calm panel (BUILD-PLAN S1a): every IA §1.3 and §1.5 destination is
// reachable from the rail and panel for the roles that may open it, and
// every address they open exists today.
const viewers: Record<string, CalmViewer> = {
  owner: { kind: "organisation", role: "owner" },
  admin: { kind: "organisation", role: "admin" },
  manager: { kind: "organisation", role: "manager" },
  member: { kind: "organisation", role: "member" },
  viewer: { kind: "organisation", role: "viewer" },
  finance: { kind: "organisation", role: "finance" },
  personal: { kind: "personal", role: null },
};
const opens = (viewer: CalmViewer) => {
  const areas = calmAreas(viewer);
  return new Set(
    [
      ...areas.map((area) => area.href),
      ...areas.flatMap((area) =>
        calmPanel(area.key, viewer).flatMap((section) =>
          section.items.map((item) => item.href),
        ),
      ),
    ].map((href) => href.split(/[?#]/)[0]),
  );
};

describe("calm panel reach (IA §1.3, §1.5)", () => {
  it.each(Object.keys(viewers))(
    "opens only addresses that exist (%s)",
    (role) => {
      const missing = [...opens(viewers[role])].filter(
        (path) => !reachable(path),
      );
      expect(missing).toEqual([]);
    },
  );

  it("reaches every area's pages (IA §1.3) for an owner", () => {
    const owner = opens(viewers.owner);
    for (const path of [
      "/dashboard",
      "/leads",
      "/leads/notes",
      "/leads/shelf",
      "/prospects",
      "/chats",
      // The saved-calls list of before, /analysis, leads here too.
      "/analysis/calls",
      "/analysis/new",
      "/ask-dipak",
      "/reports",
      "/growth",
      "/coaching",
      "/organisation/insights",
      "/outreach",
    ])
      expect(owner, path).toContain(path);
  });

  it.each([
    [
      "owner",
      [
        "/settings/team",
        "/settings/sources",
        "/settings/lead-rules",
        "/settings/stages",
        "/settings/ai-replies",
        "/settings/phones",
        "/settings/call-ai",
        "/settings/team-sounds",
        "/settings/organisation",
        "/settings/plan",
        "/settings/apps",
        "/settings/developers",
      ],
      [],
    ],
    [
      "manager",
      ["/settings/team", "/settings/lead-rules", "/settings/apps"],
      ["/settings/plan", "/settings/developers"],
    ],
    [
      "viewer",
      ["/settings/team", "/settings/organisation"],
      ["/settings/lead-rules", "/settings/plan"],
    ],
    [
      "finance",
      ["/settings/plan", "/settings/organisation", "/settings/team"],
      ["/settings/lead-rules", "/settings/developers"],
    ],
    ["member", [], ["/settings/team", "/settings/plan"]],
  ])("Manage reaches what a %s may open (IA §1.5)", (role, has, hasNot) => {
    const paths = opens(viewers[role]);
    for (const path of has) expect(paths, path).toContain(path);
    for (const path of hasNot) expect(paths, path).not.toContain(path);
  });
});
