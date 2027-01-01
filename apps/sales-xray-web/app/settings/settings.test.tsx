// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PLAY_OPT_IN_URL } from "../apps/play";
import { ANDROID_APK_URL } from "../apps/release";

const nav = vi.hoisted(() => ({ pathname: "/settings", replace: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useRouter: () => ({ replace: nav.replace, push: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  notFound: () => {
    throw new Error("not found");
  },
  redirect: (to: string) => {
    throw new Error(`go to ${to}`);
  },
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a {...props} href={href} />
  ),
}));
const seen = vi.hoisted(() => ({
  account: [] as unknown[],
  organisation: [] as unknown[],
}));
vi.mock("../account-settings", () => ({
  AccountSettings: (props: unknown) => {
    seen.account.push(props);
    return <p>account panes</p>;
  },
}));
vi.mock("../organisation/organisation-view", () => ({
  OrganisationView: (props: unknown) => {
    seen.organisation.push(props);
    return <p>organisation panes</p>;
  },
}));
vi.mock("../leads/alerts-card", () => ({ AlertsCard: () => null }));
vi.mock("./profile-details", () => ({ ProfileDetailsPanel: () => null }));
vi.mock("./developers", () => ({
  DevelopersSection: () => <p data-testid="developers">developers</p>,
}));
vi.mock("./connected-apps", () => ({
  ConnectedApps: () => <p data-testid="connected-apps">apps grid</p>,
}));
// The hub's own reads answer nothing here (settings-hub.test.tsx has them).
vi.mock("../capture-setup/capture-setup-client", async (original) => ({
  ...(await original<object>()),
  readCaptureSetup: () => Promise.reject(new Error("offline")),
  readCaptureTeam: () => Promise.reject(new Error("offline")),
}));
vi.mock("./ai-apps-client", () => ({
  readAiApps: () => Promise.reject(new Error("offline")),
}));
vi.mock("./ai-apps", () => ({
  AiAppsSection: () => <p data-testid="ai-apps">ai apps</p>,
}));

import { WorkspaceAccessContext } from "../workspace-access";
import { SettingsSectionView } from "./sections";
import { SettingsSkeleton } from "./settings-skeleton";
import { AccountRedirect } from "./account-redirect";
import SettingsPage from "./page";
import {
  OWN_TITLE_ATTRIBUTE,
  SettingsShell,
  currentGroup,
  currentSection,
} from "./settings-shell";
import {
  SETTINGS_SECTIONS,
  accountRedirect,
  hubTabSetting,
  isSettingsSection,
  sectionById,
  settingsPath,
} from "./settings-sections";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const COMPUTER =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/141.0.0.0 Safari/537.36";
const PHONE =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/141.0.0.0 Mobile Safari/537.36";

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  nav.replace.mockReset();
  seen.account = [];
  seen.organisation = [];
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("maps every section, and the old account sections, to an address of its own", () => {
  // Round-2 board 7 (20 Nov 2026): grouped the way an owner thinks.
  expect(SETTINGS_SECTIONS.map((item) => [item.group, item.id])).toEqual([
    ["Team", "team"],
    ["Leads", "lead-rules"],
    ["Leads", "stages"],
    ["Leads", "duplicates"],
    ["Leads", "sources"],
    ["Calls & phones", "phones"],
    ["Calls & phones", "call-ai"],
    ["Calls & phones", "team-sounds"],
    ["Connections", "email"],
    ["Connections", "apps"],
    ["Connections", "ai-replies"],
    ["Connections", "developers"],
    ["Connections", "pulse"],
    ["Company", "organisation"],
    ["Company", "tests"],
    ["Plan & billing", "plan"],
    ["Plan & billing", "analysis-time"],
    ["Just me", "profile"],
    ["Just me", "selling"],
    ["Just me", "sounds"],
    ["Just me", "security"],
    ["Just me", "ai-apps"],
    ["Just me", "privacy"],
    ["Just me", "help"],
    ["Just me", "delete"],
    ["This phone", "notifications"],
    ["This phone", "call-uploads"],
    ["This phone", "app-updates"],
    ["This phone", "devices"],
  ]);
  // Organisation → Connections → Pulse (25 Oct 2026) lives in the organisation hub.
  expect(isSettingsSection("pulse")).toBe(true);
  expect(settingsPath("team")).toBe("/settings/team");
  // Leads' own settings (approved map, slice 5, 22 Oct 2026).
  expect(settingsPath("stages")).toBe("/settings/stages");
  expect(settingsPath("duplicates")).toBe("/settings/duplicates");
  expect(settingsPath("merge")).toBe("/settings/duplicates");
  expect(settingsPath("lead-rules")).toBe("/settings/lead-rules");
  expect(settingsPath("sources")).toBe("/settings/sources");
  expect(settingsPath("billing")).toBe("/settings/plan");
  expect(settingsPath("usage")).toBe("/settings/plan");
  expect(settingsPath("general")).toBe("/settings/profile");
  expect(settingsPath("SECURITY")).toBe("/settings/security");
  expect(settingsPath("nonsense")).toBe("/settings");
  expect(settingsPath()).toBe("/settings");
  expect(accountRedirect("#billing", "")).toBe("/settings/plan");
  expect(accountRedirect("#settings/help", "")).toBe("/settings/help");
  expect(accountRedirect("", "?section=security")).toBe("/settings/security");
  expect(accountRedirect("", "")).toBe("/settings");
  expect(isSettingsSection("ai-replies")).toBe(true);
  expect(isSettingsSection("billing")).toBe(false);
  expect(currentSection("/settings/team")).toBe("team");
  // The subtitle names no way in the page may not list (Apple: judge, 21 Nov 2026).
  expect(sectionById("security").hint).toBe("How you sign in, and signing out");
  expect(currentSection("/settings")).toBeNull();
});

it("opens the right screen from an old address, never a missing page", async () => {
  for (const [old, now] of [
    ["calls", "/settings/group/calls-phones"],
    ["members", "/settings/team"],
    ["integrations", "/settings/developers"],
    ["connections", "/settings/apps"],
    ["whatsapp", "/settings/apps/whatsapp"],
    ["facebook", "/settings/apps/lead-ads"],
    ["working-hours", "/settings/lead-rules"],
    ["company", "/settings/organisation"],
    ["phone-setup", "/settings/notifications"],
    ["constructor", "/settings"],
  ])
    expect(settingsPath(old), old).toBe(now);
  const { SUB_SCREENS } = await import("./settings-subscreens");
  const { default: Section } = await import("./[section]/page");
  const { default: Inside } = await import("./[section]/[...screen]/page");
  const { default: Group } = await import("./group/[group]/page");
  const at = (page: Promise<unknown>) =>
    page.then(
      () => "opened",
      (error: Error) => error.message,
    );
  expect(await at(Section({ params: Promise.resolve({ section: "calls" }) })))
    // The group's own page.
    .toBe("go to /settings/group/calls-phones");
  expect(
    await at(Section({ params: Promise.resolve({ section: "team" }) })),
  ).toBe("opened");
  expect(
    await at(
      Inside({
        params: Promise.resolve({ section: "apps", screen: ["nothing"] }),
      }),
    ),
  ).toBe("go to /settings/apps");
  expect(
    await at(Group({ params: Promise.resolve({ group: "nonsense" }) })),
  ).toBe("go to /settings");
  // Every old name leads to a screen that is here.
  expect(SUB_SCREENS.some((screen) => screen.slug === "lead-ads")).toBe(true);
});

it("shows every setting on the Settings home too, one click each, in named cards", async () => {
  nav.pathname = "/settings";
  await act(async () =>
    root.render(<SettingsShell>{<SettingsPage />}</SettingsShell>),
  );
  // The side list (computers) keeps every section one click away.
  const listed = [
    ...host.querySelectorAll<HTMLAnchorElement>(
      'nav[aria-label="Settings sections"] a[href^="/settings/"]',
    ),
  ];
  expect(new Set(listed.map((link) => link.getAttribute("href")))).toEqual(
    new Set(SETTINGS_SECTIONS.map((item) => `/settings/${item.id}`)),
  );
  // One map (22 Dec 2026): the same cards, under the same names, in the same
  // order as Settings itself.
  const side = [
    ...host.querySelectorAll(
      'nav[aria-label="Settings sections"] section[aria-label]',
    ),
  ].map((section) => [
    section.getAttribute("aria-label"),
    [...section.querySelectorAll("a")].map((link) => link.textContent),
  ]);
  const cardsOf = (name: string) =>
    [
      ...host.querySelectorAll(
        `[data-hub] section[aria-label="${name}"] a[data-section] [class*="name"]`,
      ),
    ].map((row) => row.textContent);
  expect(side.map(([name]) => name)).toEqual([
    "Leads",
    "Calls",
    "Company",
    "Just me",
    "Your phone",
    "Set once",
  ]);
  for (const [name, rows] of side) expect(rows).toEqual(cardsOf(String(name)));
  // The home names every setting with what it is set to (22 Dec 2026): the
  // cards that only opened a list of them are gone.
  const cards = [
    ...host.querySelectorAll("[data-hub] section[aria-label]"),
  ].map((section) => [
    section.getAttribute("aria-label"),
    section.querySelectorAll("a[data-section]").length,
  ]);
  expect(cards.filter(([, rows]) => rows)).toEqual([
    ["Leads", 7],
    ["Calls", 3],
    ["Set once", 6],
    ["Company", 4],
    ["Just me", 5],
    ["Your phone", 4],
  ]);
  expect(host.querySelector('[data-hub] a[href*="/group/"]')).toBeNull();
  expect(host.querySelector("[data-hub] [data-scope]")).toBeNull();
  expect(host.querySelector("h1")?.textContent).toBe("Settings");
  expect(
    host.querySelector("nav a[aria-current='page']")?.getAttribute("href"),
  ).toBe("/settings");
});

it("opens a group's page with its sections, the way back and who it affects", async () => {
  nav.pathname = "/settings/group/leads";
  const { SettingsGroupView } = await import("./settings-hub");
  await act(async () =>
    root.render(
      <SettingsShell>
        <SettingsGroupView group="Leads" />
      </SettingsShell>,
    ),
  );
  expect(currentGroup("/settings/group/leads")).toBe("Leads");
  expect(currentGroup("/settings/group/nonsense")).toBeNull();
  expect(host.querySelector("h1")?.textContent).toBe("Leads");
  expect(
    host.querySelector("header [data-scope]")?.getAttribute("data-scope"),
  ).toBe("everyone");
  expect(
    host
      .querySelector('header a[title="Back to Settings"]')
      ?.getAttribute("href"),
  ).toBe("/settings");
  expect(
    [...host.querySelectorAll("[data-hub] a")].map((link) =>
      link.getAttribute("href"),
    ),
  ).toEqual([
    "/settings/lead-rules",
    "/settings/stages",
    "/settings/duplicates",
    "/settings/sources",
  ]);
  // Just me lists This phone too, with Privacy and Apps & devices.
  nav.pathname = "/settings/group/just-me";
  await act(async () =>
    root.render(
      <SettingsShell>
        <SettingsGroupView group="Just me" />
      </SettingsShell>,
    ),
  );
  const hrefs = [...host.querySelectorAll("[data-hub] a")].map((link) =>
    link.getAttribute("href"),
  );
  expect(hrefs).toContain("/settings/privacy");
  expect(hrefs).toContain("/settings/notifications");
  expect(hrefs).toContain("/settings/devices");
  expect(host.textContent).toContain("Sign out");
});

it("shows one section with its title, the way back, and the side list lit", async () => {
  nav.pathname = "/settings/selling";
  await act(async () =>
    root.render(
      <SettingsShell>
        <p>selling section</p>
      </SettingsShell>,
    ),
  );
  expect(host.querySelector("h1")?.textContent).toBe("Selling");
  // The way back is a chevron beside the name, named for readers. Settings
  // itself lists every section, so it goes there, never by a list between.
  const back = host.querySelector("header a[title]");
  expect(back?.getAttribute("href")).toBe("/settings");
  expect(back?.getAttribute("aria-label")).toBe("Back to Settings");
  expect(back?.textContent).toBe("");
  // The chip beside the title is the short one, the full words its title.
  expect(host.querySelector("header [data-scope]")?.textContent).toBe(
    "Just me",
  );
  // No "Settings" page row over the section's name on a phone.
  expect(document.documentElement.hasAttribute(OWN_TITLE_ATTRIBUTE)).toBe(true);
  expect(
    host.querySelector("a[aria-current='page']")?.getAttribute("href"),
  ).toBe("/settings/selling");
  expect(host.textContent).toContain("selling section");
});

it("builds each section from the existing screens, with only its own parts", async () => {
  const render = async (
    id: Parameters<typeof SettingsSectionView>[0]["id"],
    screen?: string,
  ) =>
    act(async () =>
      root.render(<SettingsSectionView id={id} screen={screen} />),
    );
  await render("profile");
  await render("plan");
  await render("security");
  expect(
    seen.account.map((props) => (props as { only: string[] }).only),
  ).toEqual([["general"], ["billing"], ["security"]]);
  await render("organisation");
  await render("team");
  await render("apps");
  // The training is the front; the form as it was stands behind All details.
  await render("ai-replies");
  expect(seen.organisation).toHaveLength(2);
  await render("ai-replies", "details");
  const organisation = seen.organisation as {
    embedded: boolean;
    sections: string[];
    integrationParts?: string[];
  }[];
  expect(organisation.every((props) => props.embedded)).toBe(true);
  expect(
    organisation.map((props) => [props.sections, props.integrationParts]),
  ).toEqual([
    // The company's details; the overview stays at /organisation.
    [["company"], undefined],
    [["members"], undefined],
    [["integrations"], ["ai"]],
  ]);
  // Developers: the docs first, keys, Try it, your AI assistant, the webhook.
  await render("developers");
  expect(host.querySelector('[data-testid="developers"]')).not.toBeNull();
  // Connected apps is one grid of app cards of its own.
  await render("apps");
  expect(host.querySelector('[data-testid="connected-apps"]')).not.toBeNull();
  // Apps & devices and Phone & alerts each have their own page (v1.96).
  await render("devices");
  // Google Play first; the app file stays under it (24 Oct 2026).
  await act(async () =>
    [...host.querySelectorAll<HTMLButtonElement>("button[aria-expanded]")]
      .find((row) => row.textContent?.startsWith("Android app"))!
      .click(),
  );
  expect(host.querySelector(`a[href="${PLAY_OPT_IN_URL}"]`)).not.toBeNull();
  expect(host.querySelector(`a[href="${ANDROID_APK_URL}"]`)).not.toBeNull();
  expect(host.textContent).toContain("Look");
  expect(host.querySelector('[aria-label="Usage analytics"]')).toBeNull();
  await render("notifications");
  expect(host.textContent).not.toContain("Android app");
  expect(host.textContent).not.toContain("Appearance");
  expect(host.textContent).toContain("Product updates show under the bell");
});

it("sends an old /account address to its section", async () => {
  window.history.replaceState(null, "", "/account#billing");
  await act(async () => root.render(<AccountRedirect />));
  expect(nav.replace).toHaveBeenCalledWith("/settings/plan");
  expect(host.querySelector('[role="status"]')).not.toBeNull();
  window.history.replaceState(null, "", "/");
});

it("keeps the Settings frame while the session is checked", async () => {
  nav.pathname = "/settings/notifications";
  await act(async () => root.render(<SettingsSkeleton />));
  const status = host.querySelector(
    '[role="status"][aria-label="Loading settings"]',
  );
  expect(status?.getAttribute("aria-busy")).toBe("true");
  expect(host.querySelector("h1")?.textContent).toBe("Phone & alerts");
  expect(
    host.querySelector("a[aria-current='page']")?.getAttribute("href"),
  ).toBe("/settings/notifications");
  // The overview needs no data, so it is the page itself.
  nav.pathname = "/settings";
  await act(async () => root.render(<SettingsSkeleton />));
  expect(host.querySelector("h1")?.textContent).toBe("Settings");
  expect(
    host.querySelectorAll("[data-hub] section[aria-label] a[data-section]"),
  ).toHaveLength(29);
});

// Round-2 board 7 (20 Nov 2026): the organisation's settings live in Settings
// again, each section saying who it affects; the hub's old addresses come here.
it("keeps the organisation's settings here, and its sections say who they affect", async () => {
  nav.pathname = "/settings/stages";
  await act(async () =>
    root.render(
      <SettingsShell>
        <p>stages</p>
      </SettingsShell>,
    ),
  );
  expect(host.querySelector("h1")?.textContent).toBe("Lead stages");
  expect(
    host.querySelector("header [data-scope]")?.getAttribute("data-scope"),
  ).toBe("everyone");
  expect(host.querySelector('a[href="/organisation"]')).toBeNull();
  nav.pathname = "/settings/privacy";
  await act(async () =>
    root.render(
      <SettingsShell>
        <p>privacy</p>
      </SettingsShell>,
    ),
  );
  // Privacy opens inside Phone & alerts: this phone's.
  expect(
    host.querySelector("header [data-scope]")?.getAttribute("data-scope"),
  ).toBe("phone");
  expect(hubTabSetting("leads", "stages")).toBe("/settings/stages");
  expect(hubTabSetting("connections", null)).toBe("/settings/apps");
  expect(hubTabSetting("analytics", null)).toBeNull();
  expect(hubTabSetting(null, null)).toBe("/settings");
});

it.each([
  ["a computer", COMPUTER, "app-updates", "This computer"],
  ["a computer", COMPUTER, "call-uploads", "Your phone"],
  ["a computer", COMPUTER, "selling", "Just me"],
  ["a phone", PHONE, "app-updates", "This phone"],
  ["a phone", PHONE, "call-uploads", "This phone"],
])("says who a setting is for on %s (%#)", async (_, agent, section, words) => {
  const device = vi.spyOn(navigator, "userAgent", "get").mockReturnValue(agent);
  nav.pathname = `/settings/${section}`;
  await act(async () =>
    root.render(
      <SettingsShell>
        <p>its screen</p>
      </SettingsShell>,
    ),
  );
  const chip = host.querySelector("header [data-scope]");
  expect(chip?.textContent).toBe(words);
  expect(chip?.getAttribute("title")).toBe(words);
  device.mockRestore();
});

it("lists only your own settings in a personal workspace", async () => {
  nav.pathname = "/settings";
  await act(async () =>
    root.render(
      inWorkspace(
        <SettingsShell>{<SettingsPage />}</SettingsShell>,
        "personal",
        null,
      ),
    ),
  );
  expect(host.querySelector('a[href="/settings/team"]')).toBeNull();
  expect(host.querySelector('a[href="/settings/apps"]')).toBeNull();
  expect(host.querySelector('a[href="/settings/plan"]')).not.toBeNull();
  expect(host.querySelector('a[href="/settings/sounds"]')).not.toBeNull();
  // Plan & billing is yours there: the seller's hub, under "Plan".
  expect(host.querySelector("[data-hub]")?.getAttribute("data-hub")).toBe(
    "personal",
  );
  expect(
    host.querySelector('section[aria-label="Plan"] a[href="/settings/plan"]'),
  ).not.toBeNull();
});

// Billing belongs to whoever pays (roles.ts "billing.view"): a Seller of an
// organisation finds no Plan & usage, and its address says so in one calm
// line, with no price and no top-up; a personal workspace keeps its plan.
const inWorkspace = (
  node: React.ReactNode,
  kind: "organisation" | "personal",
  role: "owner" | "member" | null,
) => (
  <WorkspaceAccessContext.Provider
    value={{
      status: "ready",
      authenticated: true,
      context: { personId: "person-1", sessionId: "session-1", tenantId: "t1" },
      workspaces: [
        {
          tenant_id: "t1",
          kind,
          name: "Fictional Homes",
          role,
          sales_xray_enabled: true,
        },
      ],
      retry: () => {},
    }}
  >
    {node}
  </WorkspaceAccessContext.Provider>
);

it("leaves Plan & billing out for a Seller, and says who sees billing at its address", async () => {
  nav.pathname = "/settings";
  await act(async () =>
    root.render(
      inWorkspace(
        <SettingsShell>{<SettingsPage />}</SettingsShell>,
        "organisation",
        "member",
      ),
    ),
  );
  expect(host.querySelector('a[href="/settings/plan"]')).toBeNull();
  expect(host.querySelector('a[href="/settings/profile"]')).not.toBeNull();
  await act(async () =>
    root.render(
      inWorkspace(<SettingsSectionView id="plan" />, "organisation", "member"),
    ),
  );
  expect(host.textContent).toBe(
    "Only your organisation's owner can see billing.",
  );
  expect(seen.account).toEqual([]);
  expect(host.querySelector("a, button")).toBeNull();
  // Its page keeps the name but not "Your plan and invoices".
  nav.pathname = "/settings/plan";
  await act(async () =>
    root.render(
      inWorkspace(
        <SettingsShell>
          <SettingsSectionView id="plan" />
        </SettingsShell>,
        "organisation",
        "member",
      ),
    ),
  );
  expect(host.querySelector("h1")?.textContent).toBe("Plan & billing");
  expect(host.textContent).not.toContain("Your plan and invoices");
  expect(host.textContent).toContain(
    "Only your organisation's owner can see billing.",
  );
});

it("keeps Plan & billing for an organisation's owner and in a personal workspace", async () => {
  for (const [kind, role] of [
    ["organisation", "owner"],
    ["personal", null],
  ] as const) {
    seen.account = [];
    nav.pathname = "/settings";
    await act(async () =>
      root.render(
        inWorkspace(
          <SettingsShell>{<SettingsPage />}</SettingsShell>,
          kind,
          role,
        ),
      ),
    );
    expect(host.querySelector('a[href="/settings/plan"]')).not.toBeNull();
    await act(async () =>
      root.render(inWorkspace(<SettingsSectionView id="plan" />, kind, role)),
    );
    // Plan & billing alone: no second analysis time or top-up (production 124).
    expect(seen.account).toContainEqual(
      expect.objectContaining({ only: ["billing"] }),
    );
  }
});

it("says Settings once on a phone and lets a row's name wrap", async () => {
  // Redmi QA on production (10 Nov 2026, 363 px at 130% text): "Settings" in
  // the top bar and again as the heading; row lines cut to "phone a...".
  const read = async (name: string) =>
    (await import("node:fs")).readFileSync(
      (await import("node:path")).join(process.cwd(), "app/settings", name),
      "utf8",
    );
  const hub = await read("settings-hub.module.css");
  expect(hub).toMatch(/\.readerOnly \{[^}]*clip-path: inset\(50%\);/);
  const list = await read("settings-index.module.css");
  const name = /\n\.name \{([^}]*)\}/.exec(list)?.[1];
  expect(name).toBeTruthy();
  expect(name).not.toContain("ellipsis");
  expect(name).not.toContain("nowrap");
  const css = await read("settings-shell.module.css");
  const beside = /\n\.label \{([^}]*)\}/.exec(css)?.[1];
  expect(beside).toBeTruthy();
  expect(beside).not.toContain("ellipsis");
  expect(beside).not.toContain("nowrap");
  // The frame's "Settings" row steps aside while a section shows its name.
  expect(css).toContain("html[data-sx-settings-own-title]");
});
