import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & {
    href: string;
    prefetch?: boolean;
    children: React.ReactNode;
  }) => {
    // Next's own prop, not an attribute.
    delete props.prefetch;
    return (
      <a {...props} href={href}>
        {children}
      </a>
    );
  },
}));

import { calmPanel, homePages, type CalmViewer } from "./calm-areas";
import { CalmPanel, type CalmPanelProps } from "./calm-panel";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const OWNER: CalmViewer = { kind: "organisation", role: "owner" };
const VIEWER: CalmViewer = { kind: "organisation", role: "viewer" };
const SELLER: CalmViewer = { kind: "organisation", role: "member" };

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function render(props: Partial<CalmPanelProps>) {
  act(() =>
    root.render(
      <CalmPanel
        sections={calmPanel("manage", OWNER)}
        pathname="/settings/team"
        search=""
        collapsed={false}
        {...props}
      />,
    ),
  );
}

const rows = () =>
  Array.from(host.querySelectorAll<HTMLElement>("[data-calm-row]"), (row) => [
    row.textContent,
    row.getAttribute("href"),
    row.getAttribute("aria-current"),
  ]);

describe("the calm side panel", () => {
  it("groups Manage as Settings does, Leads · Calls · Company · Set once, each row an existing address", () => {
    render({});
    expect(
      Array.from(host.querySelectorAll("[data-calm-section]"), (section) =>
        section.getAttribute("aria-label"),
      ),
    ).toEqual(["Leads", "Calls", "Company", "Set once"]);
    expect(rows()).toEqual([
      ["Who gets new leads", "/settings/lead-rules", null],
      ["Connected apps", "/settings/apps", null],
      ["Lead sources", "/settings/sources", null],
      ["Lead stages", "/settings/stages", null],
      ["Keep lists fresh", "/settings/keep-lists-fresh", null],
      ["Duplicates", "/settings/duplicates", null],
      ["AI replies", "/settings/ai-replies", null],
      ["Sellers' phones", "/settings/phones", null],
      ["AI on calls", "/settings/call-ai", null],
      ["Team & roles", "/settings/team", "page"],
      ["Company", "/settings/organisation", null],
      ["Plan & billing", "/settings/plan", null],
      ["Sounds for everyone", "/settings/team-sounds", null],
      ["Developers", "/settings/developers", null],
    ]);
  });

  it("says how many pairs wait in Duplicates, and nothing when none do", () => {
    const words = () =>
      host.querySelector('[data-calm-row="leads:duplicates"]')?.textContent;
    render({ duplicates: 1204 });
    expect(words()).toBe("Duplicates1,204");
    render({ duplicates: 0 });
    expect(words()).toBe("Duplicates");
    render({});
    expect(words()).toBe("Duplicates");
  });

  it("chips a viewer's rows Read only", () => {
    render({ sections: calmPanel("manage", VIEWER) });
    expect(rows().map(([text]) => text)).toEqual([
      "Team & rolesRead only",
      "CompanyRead only",
    ]);
  });

  it("lights the row of the address shown, query included", () => {
    render({
      sections: calmPanel("leads", SELLER),
      pathname: "/leads",
      search: "tab=board",
    });
    expect(rows().filter(([, , current]) => current)).toEqual([
      ["Board", "/leads?tab=board", "page"],
    ]);
    // Sub rows line up under their view without an icon.
    const never = host.querySelector('[data-calm-row="leads:never"]');
    expect(never?.hasAttribute("data-sub")).toBe(true);
    expect(never?.querySelector("svg")).toBeNull();
  });

  it("gives every row its icon, but for those under another", () => {
    for (const viewer of [OWNER, SELLER, VIEWER])
      for (const area of [
        "home",
        "tasks",
        "leads",
        "calls",
        "ask",
        "results",
        "manage",
      ] as const) {
        render({ sections: calmPanel(area, viewer, { brain: true }) });
        const bare = Array.from(
          host.querySelectorAll<HTMLElement>("[data-calm-row]"),
        ).filter(
          (row) => !row.hasAttribute("data-sub") && !row.querySelector("svg"),
        );
        expect(bare.map((row) => row.dataset.calmRow)).toEqual([]);
      }
  });

  it("lists Home's own pages, then what was opened last, if anything was", () => {
    render({
      sections: homePages(SELLER),
      pathname: "/dashboard",
      recents: [],
    });
    expect(rows().map(([text]) => text)).toEqual([
      "Follow-ups today",
      "Never called",
      "Board",
      "Calls that need a look",
      "Reports",
      "Growth",
    ]);
    expect(host.querySelector('[data-calm-section="recents"]')).toBeNull();
    render({
      sections: homePages({ kind: "personal", role: null }),
      pathname: "/dashboard",
      recents: [
        {
          href: "/leads/synthetic-1",
          title: "Synthetic Lead",
          kind: "lead",
          at: Date.now(),
        },
      ],
    });
    expect(rows().map(([text]) => text)).toEqual([
      "Calls that need a look",
      "Reports",
      "Synthetic Leadnow",
    ]);
  });

  it("opens Add lead in place", () => {
    const onAddLead = vi.fn();
    render({ sections: calmPanel("home", SELLER), onAddLead });
    const add = host.querySelector<HTMLButtonElement>(
      'button[data-calm-row="shortcuts:add-lead"]',
    );
    act(() => add?.click());
    expect(onAddLead).toHaveBeenCalledTimes(1);
  });

  it("puts the Setup guide row at the foot when asked", () => {
    render({ setupHref: "/settings" });
    const setup = host.querySelector('[data-calm-row="setup"]');
    expect(setup?.textContent).toBe("Setup guide");
    expect(setup?.getAttribute("href")).toBe("/settings");
    render({ setupHref: null });
    expect(host.querySelector('[data-calm-row="setup"]')).toBeNull();
  });

  it("hides with the panel state, inert, and gives focus back to the rail", () => {
    act(() =>
      root.render(
        <div>
          <nav data-calm-rail="">
            <a href="/leads" aria-current="true">
              Leads
            </a>
          </nav>
          <CalmPanel
            sections={calmPanel("manage", OWNER)}
            pathname="/settings/team"
            search=""
            collapsed={false}
          />
        </div>,
      ),
    );
    const panel = host.querySelector<HTMLElement>("[data-calm-panel]")!;
    panel.querySelector<HTMLElement>("a")!.focus();
    act(() =>
      root.render(
        <div>
          <nav data-calm-rail="">
            <a href="/leads" aria-current="true">
              Leads
            </a>
          </nav>
          <CalmPanel
            sections={calmPanel("manage", OWNER)}
            pathname="/settings/team"
            search=""
            collapsed
          />
        </div>,
      ),
    );
    expect(panel.hasAttribute("data-collapsed")).toBe(true);
    expect(panel.hasAttribute("inert")).toBe(true);
    expect(document.activeElement?.textContent).toBe("Leads");
  });

  it("says Leads work inside a company in a personal workspace", () => {
    render({
      sections: calmPanel("leads", { kind: "personal", role: null }),
    });
    expect(host.textContent).toContain("Leads work inside a company");
    expect(rows()).toEqual([]);
  });
});
