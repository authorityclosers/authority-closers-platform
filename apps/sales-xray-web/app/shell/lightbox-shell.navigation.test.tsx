import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & {
    href: string;
    children: React.ReactNode;
  }) => (
    <a {...props} href={href} data-next-client-link="true">
      {children}
    </a>
  ),
}));

import { AcquisitionShell } from "../acquisition-shell";
import { LiveDataBanner } from "../live-data-banner";
import { pressScreen, releasePress, takePress } from "./screen-transition";
import { recentCallsForContext } from "./shell-store";
import { CALLS_PAGE_NAME } from "../calls-page-name";
import {
  WorkspaceAccessProvider,
  type WorkspaceAccessValue,
} from "../workspace-access";

// The ribbon's areas: name, address and whether it is the current one.
const ribbon = (aside: Element | null | undefined) =>
  Array.from(
    aside?.querySelectorAll<HTMLAnchorElement>("a[data-area]") ?? [],
    (link) => [
      link.textContent,
      link.getAttribute("href"),
      link.getAttribute("aria-current"),
    ],
  );
// The panel: its area, then its pages, each with its address and whether lit.
const panelPages = (aside: Element | null | undefined) => {
  const panel = aside?.querySelector("[data-area-panel]");
  return [
    panel?.getAttribute("aria-label"),
    Array.from(
      panel?.querySelectorAll<HTMLAnchorElement>("a[data-place]") ?? [],
      (link) => [
        link.textContent,
        link.getAttribute("href"),
        link.getAttribute("aria-current"),
      ],
    ),
  ];
};

const ORG_OWNER: WorkspaceAccessValue = {
  status: "ready",
  authenticated: true,
  context: { personId: "p", sessionId: "s", tenantId: "org-one" },
  workspaces: [
    {
      tenant_id: "org-one",
      kind: "organisation",
      name: "Authority Closers",
      role: "owner",
      sales_xray_enabled: true,
    },
    {
      tenant_id: "personal-one",
      kind: "personal",
      name: "Fictional Owner",
      role: null,
      sales_xray_enabled: true,
    },
  ],
  retry: () => {},
};

it("has no + in Settings, where it stood on the Dark pill", () => {
  const plus = (path: string) =>
    renderToStaticMarkup(
      <PathnameContext.Provider value={path}>
        <AcquisitionShell authenticated homeHref="/">
          <p>Page</p>
        </AcquisitionShell>
      </PathnameContext.Provider>,
    ).match(/class="[^"]*barAdd/) !== null;
  expect(plus("/performance")).toBe(true);
  expect(plus("/settings")).toBe(false);
  expect(plus("/settings/profile")).toBe(false);
});

it("only exposes cached recents for the matching account and workspace", () => {
  const cached = {
    recentCalls: [
      { id: "call-1", name: "Fictional call", date: "Sep 29, 2026" },
    ],
    recentCallsContextKey: '["person-1","session-1","tenant-1"]',
  };

  expect(
    recentCallsForContext(cached, '["person-1","session-1","tenant-1"]'),
  ).toEqual(cached.recentCalls);
  expect(
    recentCallsForContext(cached, '["person-2","session-2","tenant-2"]'),
  ).toEqual([]);
  expect(recentCallsForContext(cached, null)).toEqual([]);
});

it("keeps same-shell navigation on the App Router client-link path", () => {
  const html = renderToStaticMarkup(
    <AcquisitionShell authenticated homeHref="/sales-xray">
      <p>Workspace</p>
    </AcquisitionShell>,
  );
  const host = document.createElement("div");
  host.innerHTML = html;

  const desktopNav = host.querySelector(
    'aside[aria-label="Sales XRay navigation"]',
  );
  const mobileNav = host.querySelector(
    'nav[aria-label="Mobile Sales XRay navigation"]',
  );
  // A computer's sidebar says the job (IA-fix R11, 11 Dec 2026).
  const desktopNewAnalysis = desktopNav?.querySelector(
    'a[aria-label="Upload calls"][data-next-client-link="true"]',
  );
  expect(desktopNewAnalysis?.getAttribute("href")).toBe("/sales-xray?new=1");
  // Phones: the + (top bar from the 28 Oct 2026 meeting, floating bottom
  // right since the owner's live bench, 12 Dec 2026) asks what to
  // add; the tab bar's middle slot is Ask Dipak, his library's own page
  // (Dipak's spec, 13 Nov 2026).
  const mobileAdd = host.querySelector(
    'button[aria-label="Add a lead, a call or a task"]',
  );
  expect(mobileAdd?.getAttribute("aria-haspopup")).toBe("dialog");
  const ask = mobileNav?.querySelector('a[href="/ask-dipak"]');
  expect(ask?.textContent?.trim()).toBe("Ask Dipak");
  expect(ask?.getAttribute("aria-haspopup")).toBeNull();
  expect(
    desktopNav?.querySelector(
      `a[aria-label="${CALLS_PAGE_NAME}"][href="/analysis/calls"][data-next-client-link="true"]`,
    ),
  ).not.toBeNull();
  expect(
    desktopNav?.querySelector(
      'a[aria-label="Prospects"][href="/prospects"][data-next-client-link="true"]',
    ),
  ).not.toBeNull();
  // A ribbon of areas and a panel of the current area's pages (owner, dev
  // #8, 26 Oct 2026): New analysis belongs to Work. Team shows only in an
  // organisation. The ribbon marks its area as current, not as the page.
  expect(ribbon(desktopNav)).toEqual([
    ["Home", "/dashboard", null],
    ["Work", "/leads", "true"],
    ["Results", "/reports", null],
  ]);
  expect(panelPages(desktopNav)).toEqual([
    "Work",
    [
      ["Leads", "/leads", null],
      ["Chats", "/chats", null],
      [CALLS_PAGE_NAME, "/analysis/calls", null],
      ["Prospects", "/prospects", null],
    ],
  ]);
  // Upload calls (New analysis) is the panel's one button, lit while it is
  // open; the phone's own words stay New analysis.
  expect(
    desktopNav?.querySelectorAll('a[aria-label="Upload calls"]'),
  ).toHaveLength(1);
  expect(desktopNav?.querySelector('[aria-current="page"]')?.textContent).toBe(
    "Upload calls",
  );
  expect(desktopNav?.textContent).not.toContain("New analysis");
  const mobileCalls = Array.from(
    mobileNav?.querySelectorAll<HTMLAnchorElement>(
      'a[data-next-client-link="true"]',
    ) ?? [],
  ).find((link) => link.textContent?.trim() === CALLS_PAGE_NAME);
  // Reports opens on All Calls (Dipak's handoff, 31 Oct 2026).
  expect(mobileCalls?.getAttribute("href")).toBe("/analysis/calls");
  expect(
    desktopNav?.querySelector(
      'a[aria-label="Account"][href="/account"][data-next-client-link="true"]',
    ),
  ).not.toBeNull();

  // The phone bar carries no account pill: the avatar in the top bar opens
  // You (the new map, 22 Oct: no More tab).
  expect(
    host.querySelectorAll(
      'button[aria-label="Open AC account menu"][aria-expanded="false"]',
    ),
  ).toHaveLength(1);
  expect(host.querySelector('[aria-label="Profile actions"]')).toBeNull();
});

it("makes the sidebar's search a quiet row that opens the command bar", () => {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(
    <AcquisitionShell authenticated active="dashboard">
      <p>Dashboard</p>
    </AcquisitionShell>,
  );
  // One search (owner, dev #8), a quiet row since owner bug #26 (29 Oct
  // 2026): it opens the command bar (Ctrl K), which finds places, leads and
  // calls. The server cannot know the keyboard: it assumes Ctrl, not ⌘.
  expect(host.querySelector('aside form[role="search"]')).toBeNull();
  const pill = host.querySelector(
    'aside button[aria-keyshortcuts^="Control+K"]',
  );
  expect(pill?.textContent).toContain("Search");
  expect(pill?.getAttribute("aria-haspopup")).toBe("dialog");
  expect(pill?.querySelector("kbd")?.textContent).toBe("Ctrl K");
  // The top bar keeps its own for a collapsed sidebar (the styles show one
  // at a time).
  expect(
    host.querySelectorAll('button[aria-keyshortcuts^="Control+K"]'),
  ).toHaveLength(2);
  // Home has one page, so its column holds the pages people go to from there
  // (it stood empty before): never "Home" over one row, "Home".
  const aside = host.querySelector('aside[aria-label="Sales XRay navigation"]');
  expect(ribbon(aside)[0]).toEqual(["Home", "/dashboard", "true"]);
  expect(
    Array.from(aside?.querySelectorAll("[data-area-panel]") ?? [], (area) => [
      area.getAttribute("aria-label"),
      Array.from(area.querySelectorAll("a[data-place]"), (link) =>
        link.getAttribute("href"),
      ),
    ]),
  ).toEqual([
    ["Work", ["/leads", "/chats", "/analysis/calls", "/prospects"]],
    ["Results", ["/reports", "/growth", "/coaching", "/ask-dipak"]],
  ]);
  expect(aside?.querySelector('[data-area-panel] [aria-current="page"]')).toBe(
    null,
  );
  // One toggle at the ribbon's foot hides or shows the panel, with its key.
  const toggle = aside?.querySelector<HTMLButtonElement>(
    'button[aria-controls="sales-xray-sidebar-panel"]',
  );
  expect(toggle?.getAttribute("aria-label")).toBe(
    "Collapse sidebar navigation",
  );
  expect(toggle?.getAttribute("aria-expanded")).toBe("true");
  expect(toggle?.getAttribute("aria-keyshortcuts")).toBe("[");
  expect(toggle?.dataset.railTip).toBe("Hide the panel  [");
  expect(
    aside?.querySelectorAll('button[aria-controls="sales-xray-sidebar-panel"]'),
  ).toHaveLength(1);
});

it("lists Results' pages on Coaching", () => {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(
    <AcquisitionShell authenticated active="coaching">
      <p>Coaching</p>
    </AcquisitionShell>,
  );
  const aside = host.querySelector('aside[aria-label="Sales XRay navigation"]');
  expect(ribbon(aside).map(([label, , current]) => [label, current])).toEqual([
    ["Home", null],
    ["Work", null],
    ["Results", "true"],
  ]);
  expect(panelPages(aside)).toEqual([
    "Results",
    [
      ["Results", "/reports", null],
      ["Growth", "/growth", null],
      ["Coaching", "/coaching", "page"],
      ["Ask Dipak", "/ask-dipak", null],
    ],
  ]);
});

// It counts everybody's leads: in the menu and in the search of those who see
// the team, and nowhere for a salesperson.
it.each([
  ["owner", true],
  ["admin", true],
  ["manager", true],
  ["viewer", true],
  ["member", false],
] as const)(
  "offers Revenue leakage in the menu and the search to %s: %s",
  async (role, offered) => {
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    const [company, ...others] = ORG_OWNER.workspaces!;
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const wait = (ready: () => boolean) =>
      act(async () => {
        for (let turn = 0; turn < 100 && !ready(); turn += 1)
          await new Promise((done) => setTimeout(done, 20));
      });
    try {
      await act(async () =>
        root.render(
          <WorkspaceAccessProvider
            value={{
              ...ORG_OWNER,
              workspaces: [{ ...company, role }, ...others],
            }}
          >
            <AcquisitionShell authenticated active="coaching">
              <p>Coaching</p>
            </AcquisitionShell>
          </WorkspaceAccessProvider>,
        ),
      );
      const aside = host.querySelector(
        'aside[aria-label="Sales XRay navigation"]',
      );
      const [, rows] = panelPages(aside) as [string, (string | null)[][]];
      expect(rows.map(([, href]) => href).includes("/reports/leakage")).toBe(
        offered,
      );
      await act(async () => {
        window.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "k",
            ctrlKey: true,
            bubbles: true,
          }),
        );
      });
      const found = () =>
        [...document.querySelectorAll('[role="option"]')].map(
          (option) => option.textContent ?? "",
        );
      await wait(() => found().length > 0);
      expect(found().some((text) => text.startsWith("Results"))).toBe(true);
      expect(found().some((text) => text.startsWith("Revenue leakage"))).toBe(
        offered,
      );
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  },
);

// Dipak's handoff (31 Oct 2026): Home, Leads, Ask Dipak, Reports, Growth.
it("keeps the phone tab bar to its five tabs, plus a dev settings control", () => {
  for (const liveData of [false, true]) {
    const shell = (
      <AcquisitionShell authenticated active="dashboard">
        <p>Dashboard</p>
      </AcquisitionShell>
    );
    const host = document.createElement("div");
    host.innerHTML = renderToStaticMarkup(
      liveData ? <LiveDataBanner>{shell}</LiveDataBanner> : shell,
    );
    const nav = host.querySelector(
      'nav[aria-label="Mobile Sales XRay navigation"]',
    )!;
    expect(
      Array.from(nav.children, (item) => item.textContent?.trim()),
    ).toEqual(
      liveData
        ? ["Home", "Leads", "Ask Dipak", "Calls", "Growth", "Settings"]
        : ["Home", "Leads", "Ask Dipak", "Calls", "Growth"],
    );
    // Prospects and Coaching open from You, not from the tab bar.
    expect(nav.querySelector('a[href="/prospects"]')).toBeNull();
    expect(nav.querySelector('a[href="/coaching"]')).toBeNull();
    // Chats is an icon in the Leads header, not a tab.
    expect(nav.querySelector('a[href="/chats"]')).toBeNull();
    expect(nav.querySelector('a[href="/growth"]')).not.toBeNull();
    // Every tab is a link, Ask Dipak to his library (Dipak's spec, 13 Nov
    // 2026); the dev settings control is the only button, with live data.
    expect(nav.querySelector('a[href="/ask-dipak"]')).not.toBeNull();
    expect(
      Array.from(nav.querySelectorAll("button"), (button) =>
        button.textContent?.trim(),
      ),
    ).toEqual(liveData ? ["Settings"] : []);
    expect(
      nav.querySelector('[aria-current="page"]')?.getAttribute("href"),
    ).toBe("/dashboard");
    expect(nav.querySelectorAll('[aria-current="page"]')).toHaveLength(1);
  }
});

it("keeps the five tabs for an unconfirmed session; signed out offers Home, New and Sign in", () => {
  const tabs = (shell: React.ReactElement) => {
    const host = document.createElement("div");
    host.innerHTML = renderToStaticMarkup(shell);
    return Array.from(
      host.querySelector('nav[aria-label="Mobile Sales XRay navigation"]')!
        .children,
      (item) => item.textContent?.trim(),
    );
  };
  expect(
    tabs(
      <AcquisitionShell authenticated={false} loading active="dashboard">
        <p>Dashboard</p>
      </AcquisitionShell>,
    ),
  ).toEqual(["Home", "Leads", "Ask Dipak", "Calls", "Growth"]);
  // B22: Leads and Calls only lead to a sign-in prompt for a visitor.
  expect(
    tabs(
      <AcquisitionShell authenticated={false} active="dashboard">
        <p>Dashboard</p>
      </AcquisitionShell>,
    ),
  ).toEqual(["Home", "New", "Sign in"]);
  // The phone app keeps it too: signed out, Home's own Sign in is below the
  // fold (Redmi QA on production, 10 Nov 2026, W1).
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(
    <AcquisitionShell authenticated={false} active="dashboard">
      <p>Dashboard</p>
    </AcquisitionShell>,
  );
  const signIn = host.querySelector<HTMLAnchorElement>(
    'nav[aria-label="Mobile Sales XRay navigation"] a[href="/login"]',
  );
  expect(signIn?.textContent?.trim()).toBe("Sign in");
  expect(signIn?.closest(".sx-web-only")).toBeNull();
});

it("names the current workspace in the phone header and the desktop top bar", () => {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(
    <WorkspaceAccessProvider value={ORG_OWNER}>
      <AcquisitionShell authenticated active="calls">
        <p>Calls</p>
      </AcquisitionShell>
    </WorkspaceAccessProvider>,
  );
  expect(
    host.querySelector('[title="Workspace: Authority Closers"]'),
  ).not.toBeNull();
  expect(
    host.querySelectorAll('[title="Workspace: Authority Closers"]'),
  ).toHaveLength(2);
  // Phones: the workspace sits on a small line above the page title (r17),
  // and with another workspace to go to, a tap there switches (design
  // system v2, owner 20 Oct).
  // Home's bar on every page (Leads part 02, 15 Nov 2026): the name on two lines.
  const phone = host.querySelector("header [data-home-name]");
  expect(phone?.tagName).toBe("BUTTON");
  expect(phone?.getAttribute("aria-haspopup")).toBe("dialog");
  expect(phone?.getAttribute("title")).toBe("Workspace: Authority Closers");
  // The page's title is its tab's name, one setting for both (owner, 13 Nov
  // 2026: "call it Reports for now").
  // On a phone it heads the page's own row under the bar (Leads part 02).
  expect(host.querySelector("[data-page-title]")?.textContent).toBe(
    CALLS_PAGE_NAME,
  );
  expect(
    host.querySelector(
      'nav[aria-label="Mobile Sales XRay navigation"] a[href="/analysis/calls"]',
    )?.textContent,
  ).toBe(CALLS_PAGE_NAME);
  // In an organisation Team joins the ribbon, and Leads has All leads.
  const aside = host.querySelector('aside[aria-label="Sales XRay navigation"]');
  expect(ribbon(aside).map(([label, , current]) => [label, current])).toEqual([
    ["Home", null],
    ["Work", "true"],
    ["Team", null],
    ["Results", null],
  ]);
  expect(
    Array.from(
      aside?.querySelectorAll("[data-area-panel] a[data-sub]") ?? [],
      (link) => [link.textContent, link.getAttribute("href")],
    ),
  ).toEqual([["All leads", "/leads?tab=all&stage=open"]]);
  expect(
    aside?.querySelector('[data-area-panel] [aria-current="page"]')
      ?.textContent,
  ).toBe(CALLS_PAGE_NAME);
});

it("lists every hub section under Team, Insights and Plan & billing included", () => {
  const render = (active: "organisation" | "insights") => {
    const host = document.createElement("div");
    host.innerHTML = renderToStaticMarkup(
      <WorkspaceAccessProvider value={ORG_OWNER}>
        <AcquisitionShell authenticated active={active}>
          <p>Organisation</p>
        </AcquisitionShell>
      </WorkspaceAccessProvider>,
    );
    return host.querySelector('aside[aria-label="Sales XRay navigation"]');
  };
  // On a computer the panel is the hub's only section nav (orchestrator,
  // 26 Oct 2026): the hub's own list, in its order.
  const hub = render("organisation");
  expect(panelPages(hub)).toEqual([
    "Team",
    [
      // Round-2 board 7 (20 Nov 2026): the setup areas are Settings sections.
      ["Settings", "/settings", "page"],
      ["Team", "/settings/team", null],
      ["Analytics", "/organisation?tab=analytics", null],
      ["Insights", "/organisation/insights", null],
      ["Who gets new leads", "/settings/lead-rules", null],
      ["Connected apps", "/settings/apps", null],
      ["AI on calls", "/settings/call-ai", null],
      ["Company", "/settings/organisation", null],
      ["Plan & billing", "/settings/plan", null],
    ],
  ]);
  expect(
    hub
      ?.querySelector('a[data-place="organisation"]')
      ?.getAttribute("aria-label"),
  ).toBe("Organisation overview");
  // Insights is one of Team's sections now, lit on its page.
  const insights = render("insights");
  expect(ribbon(insights).find(([label]) => label === "Team")?.[2]).toBe(
    "true",
  );
  const [, rows] = panelPages(insights) as [string, string[][]];
  expect(rows.filter((row) => row[2] === "page")).toEqual([
    ["Insights", "/organisation/insights", "page"],
  ]);
});

// IA-fix (11 Dec 2026): the computer's rail Team opens Team & roles itself,
// from anywhere, instead of /organisation and its hop to the Settings hub.
it("opens Team & roles from the rail's Team, from Settings too", () => {
  for (const active of ["account", "dashboard", "organisation"] as const) {
    const host = document.createElement("div");
    host.innerHTML = renderToStaticMarkup(
      <WorkspaceAccessProvider value={ORG_OWNER}>
        <AcquisitionShell authenticated active={active}>
          <p>Page</p>
        </AcquisitionShell>
      </WorkspaceAccessProvider>,
    );
    const aside = host.querySelector(
      'aside[aria-label="Sales XRay navigation"]',
    );
    const team = aside?.querySelector('a[data-area="team"]');
    expect(team?.getAttribute("href")).toBe("/settings/team");
    expect(team?.getAttribute("data-next-client-link")).toBe("true");
    expect(
      host.querySelector('a[data-area="team"][href="/organisation"]'),
    ).toBe(null);
  }
});

// IA-fix R7 (11 Dec 2026): signed in, the rail's gear says its name under it,
// as the areas do; its name for screen readers stays the same.
it("names the rail's gear under it once signed in", () => {
  const gear = (authenticated: boolean) => {
    const host = document.createElement("div");
    host.innerHTML = renderToStaticMarkup(
      <WorkspaceAccessProvider value={ORG_OWNER}>
        <AcquisitionShell authenticated={authenticated} active="dashboard">
          <p>Page</p>
        </AcquisitionShell>
      </WorkspaceAccessProvider>,
    );
    return host.querySelector<HTMLAnchorElement>(
      'aside[aria-label="Sales XRay navigation"] a[href="/account"], aside[aria-label="Sales XRay navigation"] a[href="/login"]',
    );
  };
  const signedIn = gear(true);
  expect(signedIn?.getAttribute("aria-label")).toBe("Account");
  const word = signedIn?.querySelector("span[class]");
  expect(word?.textContent).toBe("Account");
  expect(word?.getAttribute("style")).toBeNull();
  // Its name is on show, so no hover tip repeats it.
  expect(signedIn?.hasAttribute("data-rail-tip")).toBe(false);
  // Signed out it stays a named icon with its tip.
  const guest = gear(false);
  expect(guest?.getAttribute("data-rail-tip")).toBe("Profile & account");
  expect(guest?.querySelector("span[style]")?.textContent).toBe(
    "Profile & account",
  );
});

// Owner bug #26 (29 Oct 2026): the organisation's panel is calm, its pages
// only, the lit one carrying the fill that glides; recent calls stay with
// the areas calls belong to.
it("keeps the Team panel to its pages, without recent calls", () => {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(
    <WorkspaceAccessProvider value={ORG_OWNER}>
      <AcquisitionShell authenticated active="organisation">
        <p>Organisation</p>
      </AcquisitionShell>
    </WorkspaceAccessProvider>,
  );
  const aside = host.querySelector('aside[aria-label="Sales XRay navigation"]');
  expect(panelPages(aside)[0]).toBe("Team");
  expect(aside?.textContent).not.toContain("Recents");
  const rows = aside?.querySelectorAll("[data-area-panel] a[data-place]");
  expect(rows?.length).toBeGreaterThan(1);
  for (const row of rows ?? [])
    expect(row.firstElementChild?.getAttribute("aria-hidden")).toBe("true");
});

it("puts Chats in the Leads header only (Dipak's handoff, 31 Oct 2026)", () => {
  const header = (active: "leads" | "dashboard") => {
    const host = document.createElement("div");
    host.innerHTML = renderToStaticMarkup(
      <AcquisitionShell authenticated active={active}>
        <p>Page</p>
      </AcquisitionShell>,
    );
    // In the page's own row under the bar (Leads part 02, 15 Nov 2026).
    return host.querySelector(
      '[class*="pageRow"] a[aria-label="Chats"], header a[aria-label="Chats"]',
    );
  };
  expect(header("leads")?.getAttribute("href")).toBe("/chats");
  expect(header("dashboard")).toBeNull();
});

// ----- The calm desktop switch (BUILD-PLAN S1a) -------------------------------
// Switch off, the classic shell is byte-identical to the one before S1a: these
// snapshots were written on the S0 base (e6b4450f8) before any S1a change.
const CLASSIC_STATES: Array<[string, React.ReactElement]> = [
  [
    "guest",
    <AcquisitionShell key="guest" authenticated={false} active="dashboard">
      <p>Home</p>
    </AcquisitionShell>,
  ],
  [
    "signed in, new analysis",
    <AcquisitionShell key="new" authenticated homeHref="/sales-xray">
      <p>Workspace</p>
    </AcquisitionShell>,
  ],
  [
    "owner on calls",
    <WorkspaceAccessProvider key="calls" value={ORG_OWNER}>
      <AcquisitionShell authenticated active="calls">
        <p>Calls</p>
      </AcquisitionShell>
    </WorkspaceAccessProvider>,
  ],
  [
    "owner on the organisation hub",
    <WorkspaceAccessProvider key="hub" value={ORG_OWNER}>
      <AcquisitionShell authenticated active="organisation">
        <p>Organisation</p>
      </AcquisitionShell>
    </WorkspaceAccessProvider>,
  ],
  [
    "owner on Home",
    <WorkspaceAccessProvider key="home" value={ORG_OWNER}>
      <AcquisitionShell authenticated active="dashboard">
        <p>Home</p>
      </AcquisitionShell>
    </WorkspaceAccessProvider>,
  ],
];

it.each(CLASSIC_STATES)(
  "keeps the classic shell byte-identical (%s)",
  (_, shell) => {
    const markup = renderToStaticMarkup(shell);
    // The existing workspace marker is part of these classic shell snapshots.
    expect(
      markup.replace(
        / data-sx-(?:feature|value|kind)="(?!workspace_menu")[^"]*"/g,
        "",
      ),
    ).toMatchSnapshot();
  },
);

// Switch on: calm only at 900 px and wider, the phone's shell untouched.
const ids = (html: string) =>
  html.replace(/«r[0-9a-z]+»|_r_[0-9a-z]+_|:r[0-9a-z]+:/g, "«id»");

function stubWidth(width: number) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: query === "(min-width: 900px)" ? width >= 900 : false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
    })),
  );
}

const mounted: Array<{ root: Root; host: HTMLElement }> = [];
function clientShell(
  width: number,
  ui: "calm" | null,
  path: string | null = null,
) {
  stubWidth(width);
  document.cookie = ui ? `sx-ui=${ui}; Path=/` : "sx-ui=; Max-Age=0; Path=/";
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  mounted.push({ root, host });
  act(() =>
    root.render(
      <PathnameContext.Provider value={path}>
        <WorkspaceAccessProvider value={ORG_OWNER}>
          <AcquisitionShell authenticated active="dashboard">
            <p>Home</p>
          </AcquisitionShell>
        </WorkspaceAccessProvider>
      </PathnameContext.Provider>,
    ),
  );
  return host;
}

describe("the calm desktop switch (BUILD-PLAN S1a)", () => {
  beforeAll(() => {
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
  });
  afterEach(() => {
    for (const { root, host } of mounted.splice(0)) {
      act(() => root.unmount());
      host.remove();
    }
    window.history.replaceState(null, "", "/");
    document.cookie = "sx-ui=; Max-Age=0; Path=/";
    document.cookie = "sx-ui-off=; Max-Age=0; Path=/";
    document.documentElement.removeAttribute("data-ui");
    document.documentElement.removeAttribute("data-sx-sidebar");
    try {
      localStorage.removeItem("sx.sidebar.collapsed");
    } catch {}
    vi.unstubAllGlobals();
  });

  it("draws no calm DOM at 390 with the switch on: the phone is today's", () => {
    const off = ids(clientShell(390, null).innerHTML);
    const on = clientShell(390, "calm");
    expect(on.querySelector("[data-calm-rail], [data-calm-panel]")).toBeNull();
    expect(ids(on.innerHTML)).toBe(off);
    expect(document.documentElement.getAttribute("data-ui")).toBe("classic");
  });

  it("draws the calm rail and panel at 1440 and leaves the phone's bars alone", () => {
    const off = clientShell(1440, null);
    const on = clientShell(1440, "calm");
    const aside = on.querySelector('aside[aria-label="Sales XRay navigation"]');
    expect(aside?.querySelector("[data-calm-rail]")).not.toBeNull();
    expect(aside?.querySelector("[data-calm-panel]")).not.toBeNull();
    // Today's ribbon is not drawn beside it.
    expect(aside?.querySelector("a[data-area]")).toBeNull();
    expect(
      on.querySelector("[data-lightbox-shell]")?.getAttribute("data-ui"),
    ).toBe("calm");
    expect(
      off.querySelector("[data-lightbox-shell]")?.hasAttribute("data-ui"),
    ).toBe(false);
    expect(
      Array.from(
        aside?.querySelectorAll<HTMLElement>("a[data-calm-area]") ?? [],
        (link) => [link.textContent, link.getAttribute("aria-current")],
      ),
    ).toEqual([
      ["Home", "true"],
      ["Tasks", null],
      ["Leads", null],
      ["Chats", null],
      ["Calls", null],
      ["Ask Dipak", null],
      ["Results", null],
      ["Manage", null],
    ]);
    // The phone's tab bar and top bar are the same markup either way.
    for (const selector of [
      'nav[aria-label="Mobile Sales XRay navigation"]',
      "header[data-pull-bar]",
    ])
      expect(ids(on.querySelector(selector)?.outerHTML ?? "on")).toBe(
        ids(off.querySelector(selector)?.outerHTML ?? "off"),
      );
  });

  // The list used to change on the press: the row was gone before the button
  // came up, its click went nowhere and the page never opened.
  it.each([
    ["classic", null, 'a[data-place="growth"]', "[data-area-panel]"],
    ["calm", "calm", 'a[data-calm-row="home:growth"]', "[data-calm-section]"],
  ] as const)(
    "keeps a pressed row in the %s list until its click",
    (_, ui, row, list) => {
      window.history.replaceState(null, "", "/dashboard");
      const host = clientShell(1440, ui, "/dashboard");
      const aside = host.querySelector(
        'aside[aria-label="Sales XRay navigation"]',
      )!;
      const lists = () =>
        Array.from(aside.querySelectorAll(list), (item) =>
          item.getAttribute("aria-label"),
        );
      const home = lists();
      const growth = aside.querySelector(row)!;
      expect(growth.getAttribute("aria-current")).toBeNull();
      act(() => {
        pressScreen("/dashboard", "/growth");
      });
      // Lit at once, and still there for the click.
      expect(growth.isConnected).toBe(true);
      expect(growth.getAttribute("aria-current")).toBe("page");
      expect(lists()).toEqual(home);
      // Let go beside it: Home's list as it was.
      act(() => releasePress("/growth"));
      expect(growth.isConnected).toBe(true);
      expect(growth.getAttribute("aria-current")).toBeNull();
      act(() => {
        pressScreen("/dashboard", "/growth");
      });
      act(() => {
        takePress("/growth");
      });
      expect(lists()).toEqual(["Results"]);
    },
  );

  it("hides and shows the calm panel with [ and keeps focus where it was", () => {
    const on = clientShell(1440, "calm");
    const home = on.querySelector<HTMLElement>('a[data-calm-area="home"]')!;
    home.focus();
    const press = () =>
      act(() => {
        home.dispatchEvent(
          new KeyboardEvent("keydown", { key: "[", bubbles: true }),
        );
      });
    const panel = () => on.querySelector("[data-calm-panel]")!;
    press();
    expect(panel().hasAttribute("data-collapsed")).toBe(true);
    expect(panel().hasAttribute("inert")).toBe(true);
    expect(document.activeElement).toBe(home);
    press();
    expect(panel().hasAttribute("data-collapsed")).toBe(false);
    expect(document.activeElement).toBe(home);
  });
});
