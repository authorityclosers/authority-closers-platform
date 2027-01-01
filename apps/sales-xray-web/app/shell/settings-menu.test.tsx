import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// Who gets new leads: the sheet's row reads the rules (v1.94).
const routing = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("../leads/routing-client", () => ({
  readRouting: routing.read,
  ROUTING_CHANGED: "sx:routing-changed",
}));

const branding = vi.hoisted(() => ({ value: null as unknown }));
vi.mock("./branding-store", async (original) => ({
  ...(await original<object>()),
  useBranding: () => branding.value,
}));

import { accountInitials, SettingsMenu } from "./settings-menu";
import { forgetLayout } from "./layout-choice/layout-store";
import type { Allowance } from "../acquisition-client";
import { guideOffKey } from "../guide-progress";
import { FIRST_CALL_GUIDE } from "../guide-registry";
import { SHEET_PHONE_QUERY } from "../ui/sheet";
import {
  WorkspaceAccessContext,
  type WorkspaceAccessValue,
} from "../workspace-access";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
const realMatchMedia = window.matchMedia;

function asPhone(phone: boolean) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: (query: string) => ({
      matches: query === SHEET_PHONE_QUERY ? phone : false,
      addEventListener() {},
      removeEventListener() {},
    }),
  });
}

beforeEach(() => {
  routing.read.mockReset();
  routing.read.mockResolvedValue({ rules: [], people: [] });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: realMatchMedia,
  });
  vi.unstubAllGlobals();
});

type Props = Partial<Parameters<typeof SettingsMenu>[0]>;

/** Lets the menu's own reads settle until `ready` holds (up to ~2 s). */
async function until(ready: () => boolean) {
  for (let tries = 0; tries < 100 && !ready(); tries++)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
}

/** Signed in to a fictional organisation with this role. */
const orgAccess = (
  role: "owner" | "admin" | "manager" | "member" | "viewer",
): WorkspaceAccessValue => ({
  status: "ready",
  authenticated: true,
  context: { personId: "fictional-person", sessionId: "s", tenantId: "org" },
  workspaces: [
    {
      tenant_id: "org",
      kind: "organisation",
      name: "Fictional Org",
      role,
      sales_xray_enabled: true,
    },
  ],
  retry: () => {},
});

async function open(props: Props = {}, access?: WorkspaceAccessValue) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const menu = (
    <SettingsMenu
      open
      anchorRef={{ current: document.createElement("button") }}
      onClose={() => {}}
      name="Fictional User"
      email="fictional@example.test"
      allowance={null}
      {...props}
    />
  );
  await act(async () =>
    root.render(
      access ? (
        <WorkspaceAccessContext.Provider value={access}>
          {menu}
        </WorkspaceAccessContext.Provider>
      ) : (
        menu
      ),
    ),
  );
  return (
    document.querySelector<HTMLElement>(
      '[role="dialog"][aria-label="Account menu"]',
    ) ?? document.querySelector<HTMLElement>("dialog[open]")!
  );
}

it("opens beside the gear on a computer, inside the window", async () => {
  asPhone(false);
  const anchor = document.createElement("a");
  anchor.getBoundingClientRect = () =>
    ({
      left: 12,
      right: 52,
      top: 700,
      bottom: 740,
      width: 40,
      height: 40,
    }) as DOMRect;
  const menu = await open({ anchorRef: { current: anchor } });
  expect(menu.style.getPropertyValue("--card-left")).toBe("62px");
  expect(Number.parseFloat(menu.style.getPropertyValue("--card-bottom"))).toBe(
    window.innerHeight - 740,
  );
});

it("opens as a sheet on a phone, named You, which swipes away", async () => {
  asPhone(true);
  const sheet = await open();
  expect(sheet.tagName).toBe("DIALOG");
  const title = document.getElementById(sheet.getAttribute("aria-labelledby")!);
  expect(title?.textContent).toBe("You");
  expect(sheet.textContent).toContain("Fictional User");
  expect(sheet.textContent).toContain("Sign out");
});

it.each<[Allowance, string | null]>([
  [
    {
      allowance_seconds: 600000,
      available_seconds: 600000,
      committed_seconds: 0,
    },
    null,
  ],
  [
    {
      allowance_seconds: 0,
      available_seconds: 0,
      committed_seconds: 0,
      unlimited: true,
    },
    null,
  ],
])("shows no minutes beside Plan & usage for %j", async (allowance, text) => {
  asPhone(false);
  const menu = await open({ allowance });
  const plan = menu.querySelector<HTMLAnchorElement>(
    'a[href="/settings/plan"]',
  )!;
  expect(plan.textContent).toContain("Plan & usage");
  if (text) expect(plan.textContent).toContain(text);
  else expect(plan.textContent).toBe("Plan & usage");
  expect(menu.textContent).not.toMatch(/Unlimited|unavailable|Trial/i);
});

it("lists only what a person needs: Settings, Plan & usage, What's new, Help", async () => {
  asPhone(false);
  const menu = await open({ organisation: true });
  const rows = [...menu.querySelectorAll<HTMLElement>("a, button")].map((row) =>
    row.textContent?.trim(),
  );
  expect(rows).toEqual(
    expect.arrayContaining([
      "Sign out",
      "Settings",
      "Plan & usage",
      "What's new",
      "Help & support",
    ]),
  );
  expect(menu.querySelector('a[href="/settings"]')).not.toBeNull();
  expect(menu.querySelector('a[href="/settings/help"]')).not.toBeNull();
  // Owner, 20 Oct: "Taking new leads" lives on the Leads desk, not here;
  // profile, language and billing live in Settings.
  expect(menu.textContent).not.toMatch(
    /Taking new leads|Language|Plans|Profile|billing/,
  );
});

it("switches the first-call guide off and back on from the account menu", async () => {
  asPhone(false);
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(new Response(null, { status: 503 })),
  );
  localStorage.clear();
  const onClose = vi.fn();
  await open(
    { onClose },
    {
      status: "ready",
      authenticated: true,
      context: { personId: "fictional-a", sessionId: "s", tenantId: "t" },
      retry: () => {},
    },
  );
  const toggle = document.querySelector<HTMLButtonElement>('[role="switch"]')!;
  expect(toggle.textContent).toContain("First call guide");
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  await act(async () => toggle.click());
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(
    localStorage.getItem(guideOffKey("fictional-a", FIRST_CALL_GUIDE)),
  ).toBe("1");
  expect(onClose).not.toHaveBeenCalled();
  await act(async () => toggle.click());
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  expect(
    localStorage.getItem(guideOffKey("fictional-a", FIRST_CALL_GUIDE)),
  ).toBeNull();
  expect(onClose).toHaveBeenCalledTimes(1);
});

it.each(["main", "news"] as const)(
  "shows Draft notes and acknowledges displayed keys from the %s view",
  async (initialView) => {
    asPhone(false);
    let seen = false;
    const fetcher = vi.fn().mockImplementation((path: string) => {
      if (path === "/v1/updates/seen") seen = true;
      return Promise.resolve(
        Response.json(
          path === "/v1/updates"
            ? {
                updates: [
                  {
                    key: "fictional-note",
                    version: 1,
                    release_id: "fictional",
                    date: "2026-10-05",
                    title: "Updates follow your account",
                    items: ["A fictional improvement"],
                    major: false,
                    draft: true,
                    published_at: null,
                    seen,
                  },
                ],
                unseen_count: seen ? 0 : 1,
              }
            : path === "/v1/notifications"
              ? { notifications: [], unread_count: 0 }
              : { unseen_count: 0 },
        ),
      );
    });
    vi.stubGlobal("fetch", fetcher);
    const menu = await open(
      { initialView },
      {
        status: "ready",
        authenticated: true,
        context: {
          personId: `fictional-news-${initialView}`,
          sessionId: "s",
          tenantId: "t",
        },
        retry: () => {},
      },
    );
    const news = [...menu.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("What's new"),
    )!;
    if (initialView === "main") {
      // The news loads on its own (as the lead split line does): wait for it.
      await until(() => news.textContent?.includes("1 new") === true);
      expect(news.textContent).toContain("1 new");
      expect(
        fetcher.mock.calls.some(([path]) => path === "/v1/updates/seen"),
      ).toBe(false);
      await act(async () => news.click());
    }
    await until(() => menu.textContent?.includes("Draft") === true);
    expect(menu.textContent).toContain("Draft");
    expect(menu.textContent).toContain("Updates follow your account");
    expect(menu.textContent).toContain("A fictional improvement");
    await until(() =>
      fetcher.mock.calls.some(([path]) => path === "/v1/updates/seen"),
    );
    expect(fetcher).toHaveBeenCalledWith(
      "/v1/updates/seen",
      expect.objectContaining({
        body: JSON.stringify({ keys: ["fictional-note"] }),
      }),
    );
    await act(async () =>
      menu.querySelector<HTMLButtonElement>("button")!.click(),
    );
    await until(() => menu.textContent?.includes("1 new") === false);
    expect(menu.textContent).not.toContain("1 new");
  },
);

it("has no guide switch without a signed-in person", async () => {
  asPhone(false);
  await open({ name: null, email: null });
  expect(document.querySelector('[role="switch"]')).toBeNull();
});

it("shows Plan & usage only to whoever pays in an organisation", async () => {
  // Persona QA, 31 Oct 2026: a seller saw Plan & usage, a price and Top up.
  asPhone(false);
  const access = (role: "member" | "owner"): WorkspaceAccessValue => ({
    status: "ready",
    authenticated: true,
    context: { personId: "fictional-seller", sessionId: "s", tenantId: "org" },
    workspaces: [
      {
        tenant_id: "org",
        kind: "organisation",
        name: "Fictional Org",
        role,
        sales_xray_enabled: true,
      },
    ],
    retry: () => {},
  });
  const seller = await open({ organisation: true }, access("member"));
  expect(seller.querySelector('a[href="/settings/plan"]')).toBeNull();
  expect(seller.textContent).toContain("Settings");
  await act(async () => root.unmount());
  host.remove();
  const owner = await open({ organisation: true }, access("owner"));
  expect(owner.querySelector('a[href="/settings/plan"]')).not.toBeNull();
});

it("has one row to the workspace sheet on a phone, and no second list of them", async () => {
  asPhone(true);
  const onOpenWorkspaces = vi.fn();
  const onClose = vi.fn();
  const sheet = await open({
    onClose,
    workspaces: [
      { tenant_id: "org-one", kind: "organisation", name: "AC", role: "admin" },
      { tenant_id: "personal-one", kind: "personal", name: "Fictional" },
    ],
    currentWorkspaceId: "org-one",
    onOpenWorkspaces,
  });
  expect(sheet.textContent).not.toContain("Just you");
  expect(sheet.querySelector('[aria-current="true"]')).toBeNull();
  const row = sheet.querySelector<HTMLButtonElement>(
    '[data-sx-feature="shell_settings_menu_switch_workspace"]',
  )!;
  expect(row.textContent).toBe("Switch workspace");
  await act(async () => row.click());
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(onOpenWorkspaces).toHaveBeenCalledTimes(1);
});

it("keeps the way to a new organisation with one workspace, and invitations", async () => {
  asPhone(true);
  const onOpenWorkspaces = vi.fn();
  const one: Props = {
    workspaces: [
      { tenant_id: "personal-one", kind: "personal", name: "Fictional" },
    ],
    currentWorkspaceId: "personal-one",
    onOpenWorkspaces,
  };
  const sheet = await open({
    ...one,
    invitesWaiting: 2,
    canCreateOrganisation: true,
  });
  const invitations = sheet.querySelector<HTMLAnchorElement>(
    'a[href="/organisation/invites"]',
  )!;
  expect(invitations.textContent).toContain("Invitations");
  expect(invitations.textContent).toContain("2");
  const row = '[data-sx-feature="shell_settings_menu_switch_workspace"]';
  // One workspace is not a choice, but the sheet can make a second.
  expect(sheet.querySelector(row)?.textContent).toBe("Workspace");
  await act(async () => root.unmount());
  host.remove();
  expect((await open(one)).querySelector(row)).toBeNull();
});

it("says a second line on a phone's row only where it is a value", async () => {
  asPhone(true);
  routing.read.mockResolvedValue({ rules: [], people: [] });
  const sheet = await open(
    { organisation: true, insights: true },
    orgAccess("owner"),
  );
  await act(async () => {
    for (let n = 0; n < 4; n++) await Promise.resolve();
  });
  const notes = [...sheet.querySelectorAll("ul[aria-label] li small")].map(
    (note) => note.textContent,
  );
  expect(notes).toEqual(["Percent split is off"]);
});

it("computers: Edit my profile first, then the layout; the phone sheet has neither", async () => {
  // UX research 11 Dec (R5) and Layout: Classic / New (owner, 11 Dec 2026).
  forgetLayout();
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          mine: null,
          team: "classic",
          invite: false,
          can_set_team: false,
        }),
        { status: 200 },
      ),
    ),
  );
  const desktop = (wide: boolean) =>
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: (query: string) => ({
        matches:
          query === SHEET_PHONE_QUERY
            ? !wide
            : query === "(min-width: 900px)" && wide,
        addEventListener() {},
        removeEventListener() {},
      }),
    });
  desktop(true);
  const card = await open({ organisation: true }, orgAccess("member"));
  await until(() => card.querySelector('[role="radiogroup"]') !== null);
  const rows = [
    ...card.querySelectorAll<HTMLElement>("a[href], button"),
  ].filter((item) => !item.hasAttribute("data-log-out"));
  expect(rows[0].textContent).toBe("Edit my profile");
  expect(rows[0].getAttribute("href")).toBe("/settings/profile");
  // Focus starts on it, never on Sign out.
  expect(document.activeElement).toBe(rows[0]);
  expect(card.querySelector('[role="radiogroup"]')?.textContent).toContain(
    "Everything one click away from a labelled menu.",
  );
  await act(async () => root.unmount());
  host.remove();

  desktop(false);
  const sheet = await open({ organisation: true }, orgAccess("member"));
  // The phone sheet has its own Edit my profile row, among your settings.
  const mine = [...sheet.querySelectorAll("a")].filter(
    (link) => link.textContent === "Edit my profile",
  );
  expect(mine).toHaveLength(1);
  expect(mine[0].closest('ul[aria-label="Your settings"]')).not.toBeNull();
  expect(sheet.querySelector('[role="radiogroup"]')).toBeNull();
  forgetLayout();
});

it("offers Sign out next to who is signed in, without focusing it", async () => {
  asPhone(false);
  const fetchMock = vi
    .fn()
    .mockResolvedValue(new Response(null, { status: 503 }));
  vi.stubGlobal("fetch", fetchMock);
  const menu = await open();
  const logOut = [...menu.querySelectorAll("button")].find(
    (button) => button.textContent === "Sign out",
  )!;
  // Owner, 17 Oct: in the first block of the menu, beside the name.
  expect(logOut.parentElement?.textContent).toContain("Fictional User");
  expect(document.activeElement).not.toBe(logOut);
  await act(async () => logOut.click());
  expect(fetchMock).toHaveBeenCalledWith(
    "/v1/auth/logout",
    expect.objectContaining({ method: "POST" }),
  );
  // An unconfirmed sign out leaves the button ready to try again.
  expect(logOut.disabled).toBe(false);
});

it("lists the pages that are not phone tabs, organisation pages only in one", async () => {
  asPhone(true);
  const pages = async (organisation: boolean) => {
    const sheet = await open({ organisation, insights: organisation });
    return [
      ...sheet.querySelectorAll<HTMLAnchorElement>(
        'nav[aria-label="More pages"] a',
      ),
    ].map((link) => link.getAttribute("href"));
  };
  expect(await pages(false)).toEqual(["/prospects", "/coaching", "/reports"]);
  await act(async () => root.unmount());
  host.remove();
  expect(await pages(true)).toEqual([
    "/leads?tab=all&stage=open",
    "/leads/money",
    "/leads/products",
    "/prospects",
    "/coaching",
    "/reports",
    "/reports/leakage",
    "/reports/campaigns",
    "/organisation/insights",
  ]);
  // The website has no phone calls to offer.
  expect(document.body.textContent).not.toContain("Calls on this phone");
});

it.each(["owner", "manager", "member"] as const)(
  "has Money to collect beside All leads for %s",
  async (role) => {
    asPhone(true);
    const sheet = await open({ organisation: true }, orgAccess(role));
    const names = [
      ...sheet.querySelectorAll('nav[aria-label="More pages"] a'),
    ].map((link) => link.textContent);
    expect(names.slice(0, 2)).toEqual(["All leads", "Money to collect"]);
  },
);

// It counts everybody's leads: for those who see the team, never a salesperson.
it.each([
  ["owner", true],
  ["admin", true],
  ["manager", true],
  ["viewer", true],
  ["member", false],
] as const)(
  "lists Revenue leakage after Results for %s: %s",
  async (role, listed) => {
    asPhone(true);
    const sheet = await open({ organisation: true }, orgAccess(role));
    const pages = [
      ...sheet.querySelectorAll<HTMLAnchorElement>(
        'nav[aria-label="More pages"] a',
      ),
    ].map((link) => [link.textContent, link.getAttribute("href")]);
    const results = pages.findIndex(([, href]) => href === "/reports");
    expect(pages[results + 1]?.[1] === "/reports/leakage").toBe(listed);
    expect(pages.some(([name]) => name === "Revenue leakage")).toBe(listed);
  },
);

it("keeps the phone pages and workspace list off the computer's card", async () => {
  asPhone(false);
  const menu = await open({
    organisation: true,
    workspaces: [
      { tenant_id: "org-one", kind: "organisation", name: "AC" },
      { tenant_id: "personal-one", kind: "personal", name: "Fictional" },
    ],
    currentWorkspaceId: "org-one",
    onOpenWorkspaces: () => {},
  });
  expect(menu.querySelector('nav[aria-label="More pages"]')).toBeNull();
  expect(menu.querySelector('[aria-label="Workspace"]')).toBeNull();
});

it("offers Phone setup in the More sheet inside the phone app only, opening it over any page", async () => {
  asPhone(true);
  const bridge = window as Window & { SXPhone?: unknown };
  const tile = async () => {
    const sheet = await open({ organisation: false, insights: false });
    return [
      ...sheet.querySelectorAll<HTMLButtonElement>(
        'nav[aria-label="More pages"] button',
      ),
    ].find((item) => item.textContent?.includes("Phone setup"));
  };
  expect(await tile()).toBeUndefined();
  await act(async () => root.unmount());
  host.remove();
  bridge.SXPhone = { postMessage: () => {}, addEventListener: () => {} };
  const opened = vi.fn();
  window.addEventListener("sx-phone-setup-open", opened);
  try {
    const button = await tile();
    expect(button).toBeDefined();
    // Not a link to Leads: it did nothing while Leads was open (Redmi #2).
    await act(async () => button!.click());
    expect(opened).toHaveBeenCalledTimes(1);
  } finally {
    window.removeEventListener("sx-phone-setup-open", opened);
    delete bridge.SXPhone;
  }
});

it("asks the server for nothing while closed, though it stays mounted", async () => {
  asPhone(false);
  const fetcher = vi
    .fn()
    .mockResolvedValue(new Response(null, { status: 503 }));
  vi.stubGlobal("fetch", fetcher);
  await open(
    { open: false },
    {
      status: "ready",
      authenticated: true,
      context: { personId: "fictional-closed", sessionId: "s", tenantId: "t" },
      retry: () => {},
    },
  );
  expect(fetcher).not.toHaveBeenCalled();
});

// The new map (owner, 22 Oct 2026): no More tab; You holds every setting,
// two taps from anywhere, and the organisation's only for its owners and
// admins.
it("puts your settings, and an organisation's for its managers, in You", async () => {
  asPhone(true);
  routing.read.mockResolvedValue({ rules: [], people: [] });
  const rows = async (props: Props, access?: WorkspaceAccessValue) => {
    const sheet = await open(props, access);
    const list = (label: string) =>
      [
        ...sheet.querySelectorAll<HTMLAnchorElement>(
          `ul[aria-label="${label}"] a`,
        ),
      ].map((link) => link.getAttribute("href"));
    return {
      yours: list("Your settings"),
      theirs: list("Organisation settings"),
    };
  };
  const manager = await rows(
    { organisation: true, insights: true },
    orgAccess("owner"),
  );
  expect(manager.yours).toEqual([
    "/settings/profile",
    "/settings/selling",
    "/settings/notifications",
    // One Settings, yours and the organisation's, named once (22 Dec 2026).
    "/settings",
  ]);
  // Who gets new leads first (v1.94), then the team.
  expect(manager.theirs).toEqual(["/settings/lead-rules", "/settings/team"]);
  await act(async () => root.unmount());
  host.remove();
  const seller = await rows(
    { organisation: true, insights: false },
    orgAccess("member"),
  );
  expect(seller.yours).toEqual(manager.yours);
  expect(seller.theirs).toEqual([]);
});

it("gives whoever manages leads a row to the split, saying how leads go now (v1.94)", async () => {
  asPhone(true);
  routing.read.mockResolvedValue({
    rules: [
      {
        id: "s",
        name: "Split new leads",
        enabled: true,
        when: [],
        give_to: ["a", "b", "c"],
        shares: [20, 40, 40],
      },
    ],
    people: [
      { person_id: "a", name: "Farah Fictional" },
      { person_id: "b", name: "Priya Fictional" },
      { person_id: "c", name: "Rohan Fictional" },
    ],
  });
  // A manager (leads, not billing) gets the Organisation section with the row.
  const sheet = await open(
    { organisation: true, insights: false },
    orgAccess("manager"),
  );
  await act(async () => {
    for (let n = 0; n < 4; n++) await Promise.resolve();
  });
  const row = sheet.querySelector<HTMLAnchorElement>(
    'ul[aria-label="Organisation settings"] a[href="/settings/lead-rules"]',
  );
  expect(row?.textContent).toContain("Who gets new leads");
  expect(row?.textContent).toContain(
    "Split by percent: Farah 20 %, Priya 40 % +1",
  );
  await act(async () => root.unmount());
  host.remove();
  routing.read.mockClear();
  // A seller: no row, no read.
  const seller = await open(
    { organisation: true, insights: false },
    orgAccess("member"),
  );
  expect(seller.querySelector('a[href="/settings/lead-rules"]')).toBeNull();
  expect(routing.read).not.toHaveBeenCalled();
});

// IA-fix R7 (11 Dec 2026): a computer's gear card has the organisation's rows
// the phone's menu has, in the same order; the phone's own rows stay its own.
it("gives a computer's card the organisation's rows the phone menu has", async () => {
  asPhone(false);
  const card = await open(
    { organisation: true, insights: true },
    orgAccess("owner"),
  );
  await until(() =>
    Boolean(card.querySelector('ul[aria-label="Organisation settings"]')),
  );
  expect(
    [
      ...card.querySelectorAll<HTMLAnchorElement>(
        'ul[aria-label="Organisation settings"] a',
      ),
    ].map((link) => [link.getAttribute("href"), link.textContent]),
  ).toEqual([
    ["/settings/lead-rules", expect.stringContaining("Who gets new leads")],
    ["/settings/team", expect.stringContaining("Team & roles")],
  ]);
  // Settings itself is one row of the card.
  expect(card.querySelectorAll('a[href="/settings"]')).toHaveLength(1);
  // Its reads: the split's line, as on a phone.
  expect(routing.read).toHaveBeenCalled();
  // The phone's own rows stay off the computer's card.
  expect(card.querySelector('ul[aria-label="Your settings"]')).toBeNull();
  expect(card.querySelector('nav[aria-label="More pages"]')).toBeNull();
  await act(async () => root.unmount());
  host.remove();
  // A seller's card: none of them.
  const seller = await open(
    { organisation: true, insights: false },
    orgAccess("member"),
  );
  expect(
    seller.querySelector('[aria-label="Organisation settings"]'),
  ).toBeNull();
});

// 22 Dec 2026: What's new opens over You, so Back returns to You first.
it("steps back from What's new to You, and only then leaves", async () => {
  asPhone(true);
  const onClose = vi.fn();
  const sheet = await open({ onClose });
  const settle = () =>
    act(async () => {
      await new Promise((done) => setTimeout(done, 20));
    });
  await settle();
  const row = [...sheet.querySelectorAll<HTMLElement>("button")].find(
    (button) => button.textContent?.startsWith("What's new"),
  );
  await act(async () => row?.click());
  await settle();
  expect(sheet.querySelector('ul[aria-label="Your settings"]')).toBeNull();
  await act(async () => window.history.back());
  await settle();
  expect(sheet.querySelector('ul[aria-label="Your settings"]')).not.toBeNull();
  expect(onClose).not.toHaveBeenCalled();
  await act(async () => window.history.back());
  await settle();
  expect(onClose).toHaveBeenCalledOnce();
});

// Shell sweep, 23 Oct 2026: with nothing to take initials from, the avatar
// shows a person, never a lone dot.
it("takes initials from the name, then the email, else none", () => {
  expect(accountInitials("swamini fictional", null)).toBe("SF");
  expect(accountInitials(null, "rahul@example.com")).toBe("RA");
  expect(accountInitials(null, null)).toBe("");
});

// Owner, 10 Dec 2026: the role asked at the first login shows in the You
// menu on a computer; the phone's sheet stays as it was.
it("shows your role in this business under your name on a computer only", async () => {
  asPhone(false);
  const menu = await open({ roleLine: "Sales manager · Fictional Org" });
  expect(menu.querySelector("[data-role-line]")?.textContent).toBe(
    "Sales manager · Fictional Org",
  );
  await act(async () => root.unmount());
  host.remove();
  asPhone(true);
  const sheet = await open({ roleLine: "Sales manager · Fictional Org" });
  expect(sheet.querySelector("[data-role-line]")).toBeNull();
});

it("shows the organisation's current logo, which the list may not have", async () => {
  asPhone(true);
  const logo = "/v1/organisation/logo/11111111-1111-4111-8111-111111111111";
  branding.value = { tenantId: "org", logoUrl: logo };
  const access = orgAccess("owner");
  const props = {
    organisation: true,
    insights: true,
    currentWorkspaceId: "org",
    workspaces: access.workspaces,
  } as Props;
  const sheet = await open(props, access);
  expect(sheet.querySelector(`img[src="${logo}"]`)).not.toBeNull();
  // Another workspace's logo never shows here.
  await act(async () => root.unmount());
  host.remove();
  branding.value = { tenantId: "other", logoUrl: logo };
  const again = await open(props, access);
  expect(again.querySelector(`img[src="${logo}"]`)).toBeNull();
  branding.value = null;
});

it("changes your banner and your photo on the card itself", async () => {
  asPhone(true);
  const sheet = await open();
  const tap = (label: string) =>
    act(async () =>
      sheet
        .querySelector<HTMLElement>(`button[aria-label="${label}"]`)!
        .click(),
    );
  await tap("Change your photo");
  expect(
    sheet.querySelector('[role="dialog"][aria-label="Change your photo"]'),
  ).not.toBeNull();
  await act(async () => sheet.querySelector("b")!.click());
  expect(
    sheet.querySelector('[role="dialog"][aria-label="Change your photo"]'),
  ).toBeNull();
  await tap("Change your banner");
  expect(sheet.textContent).toContain("Your banner");
  await tap("Silk");
  expect(sheet.textContent).toContain("Fictional User");
});
