import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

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
