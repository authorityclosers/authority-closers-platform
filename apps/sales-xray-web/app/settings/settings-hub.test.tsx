// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// sx-redesign (owner, 21 Nov 2026): the Settings hub, board pick C.
const reads = vi.hoisted(() => ({
  setup: vi.fn(),
  team: vi.fn(),
  ai: vi.fn(),
  company: vi.fn(),
  seats: vi.fn(),
  health: vi.fn(),
  notify: vi.fn(),
  theme: { preference: "light", setPreference: vi.fn() },
  signOut: vi.fn(),
  routing: vi.fn(),
  /** What the phone app says of its own uploads; null outside the app. */
  uploads: null as null | Record<string, unknown>,
  /** What the phone app says of the phone itself. */
  checklist: null as null | Record<string, unknown>,
}));
vi.mock("../leads/native-phone", async (original) => ({
  ...(await original<object>()),
  autoCaptureStatus: async () => reads.uploads,
  setupStatus: async () => reads.checklist,
}));
vi.mock("../shell/layout-choice/layout-choice", () => ({
  LayoutChoice: () => <li data-layout-row="">Layout</li>,
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/settings",
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), prefetch: vi.fn() }),
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a {...props} href={href} />
  ),
}));
vi.mock("../capture-setup/capture-setup-client", async (original) => ({
  ...(await original<object>()),
  readCaptureSetup: reads.setup,
  readCaptureTeam: reads.team,
}));
vi.mock("./ai-apps-client", () => ({ readAiApps: reads.ai }));
vi.mock("../organisation/organisation-api", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readOrganisationSettings: reads.company,
  readSeats: reads.seats,
}));
vi.mock("./connected-apps-client", () => ({ readHealth: reads.health }));
vi.mock("../leads/routing-client", () => ({
  readRouting: reads.routing,
  ROUTING_CHANGED: "sx:routing-changed",
}));
vi.mock("./notifications-client", () => ({ readNotify: reads.notify }));
vi.mock("../lightbox/theme-provider", () => ({
  useTheme: () => reads.theme,
}));
vi.mock("../account-navigation", () => ({
  useSalesXraySignOut: () => ({
    signOut: reads.signOut,
    signingOut: false,
    error: "",
  }),
}));
vi.mock("../shell/profile-store", () => ({
  useShellProfile: () => ({
    name: "Priya Fictional",
    email: "priya@example.invalid",
    photo_url: null,
  }),
}));

import { setKeptStoreForTests } from "../shell/kept-data";
import { WorkspaceAccessContext } from "../workspace-access";
import { SettingsGroupView, SettingsHub, recordingState } from "./settings-hub";
import { MAP_SIDE_PERSONAL, cardsFor } from "./settings-map";
import { SETTINGS_SECTIONS } from "./settings-sections";
import { forgetSettingValues } from "./settings-values";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const phone = {
  device: "d1",
  model: "Fictional 9",
  app_version: "1.0.143",
  at: "2026-11-20T10:00:00Z",
  recordings: true,
  background: true,
  uploads: true,
};
const captureSetup = (over: Record<string, unknown> = {}) => ({
  schema: "sales-xray-capture-setup/1",
  workspace: "organisation",
  required: true,
  consent: "on",
  declined_at: null,
  ask_again_at: null,
  phones: [phone],
  ...over,
});
/** Nothing is kept on the device between two tests. */
const noStore = {
  all: async () => [],
  put: async () => undefined,
  drop: async () => undefined,
  clear: async () => undefined,
};
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  setKeptStoreForTests(noStore);
  forgetSettingValues();
  reads.uploads = null;
  reads.checklist = null;
  // The small reads (settings-values.test.tsx) don't answer here.
  vi.stubGlobal("fetch", () => Promise.reject(new TypeError("offline")));
  reads.setup.mockResolvedValue(captureSetup());
  reads.ai.mockResolvedValue([{ id: "a" }, { id: "b" }]);
  reads.company.mockResolvedValue({ logo_url: "/logo" });
  reads.seats.mockResolvedValue({ activeMembers: 6, pendingInvites: 0 });
  reads.health.mockResolvedValue({
    apps: [{ state: "not_connected", connections: [] }],
  });
  reads.notify.mockResolvedValue({ working_hours: null });
  reads.team.mockResolvedValue({
    people: [
      { name: "Rohan Fictional", state: "phone_pending" },
      { name: "Asha Fictional", state: "set_up" },
    ],
    missingToday: 0,
  });
  reads.signOut.mockReset();
  reads.theme.setPreference.mockReset();
  reads.routing.mockReset();
  reads.routing.mockResolvedValue({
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
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const inOrg = (
  role: "owner" | "member" | "viewer",
  tenantId = "t1",
  screen = <SettingsHub />,
) => (
  <WorkspaceAccessContext.Provider
    value={{
      status: "ready",
      authenticated: true,
      context: { personId: "p", sessionId: "s", tenantId },
      workspaces: [
        {
          tenant_id: tenantId,
          kind: "organisation",
          name: "Fictional Homes",
          role,
          sales_xray_enabled: true,
        },
      ],
      retry: () => {},
    }}
  >
    {screen}
  </WorkspaceAccessContext.Provider>
);

const settle = () =>
  act(async () => {
    for (let n = 0; n < 6; n++) await Promise.resolve();
  });

it("gives an owner's computer the setup hero with a button for each step left, then every setting with its value", async () => {
  width(true);
  await act(async () => root.render(inOrg("owner")));
  await settle();
  expect(host.querySelector("[data-hub]")?.getAttribute("data-hub")).toBe(
    "owner",
  );
  expect(host.textContent).toContain("Your company is 2 of 5 set up");
  // Every step left is one tap away (22 Dec 2026); the next one is the solid one.
  const buttons = host.querySelectorAll('a[data-sx-feature^="setup_"]');
  expect(
    [...buttons].map((link) => [link.textContent, link.getAttribute("href")]),
  ).toEqual([
    ["Connect", "/settings/apps"],
    ["Set hours", "/settings/lead-rules?part=hours"],
    ["Set up phones", "/settings/phones"],
  ]);
  expect(host.querySelectorAll("li[data-next]")).toHaveLength(1);
  expect(buttons[0]?.closest("li[data-next]")).not.toBeNull();
  // Every setting is one click away, in cards side by side (22 Dec 2026).
  const rows = (label: string) =>
    [...host.querySelectorAll(`section[aria-label="${label}"] a`)].map((link) =>
      link.getAttribute("data-section"),
    );
  expect(rows("Leads")).toEqual([
    "lead-rules",
    "apps",
    "sources",
    "stages",
    "duplicates",
    "ai-replies",
    "email",
  ]);
  expect(rows("Calls")).toEqual(["phones", "call-ai", "analysis-time"]);
  expect(rows("Company")).toEqual(["team", "organisation", "plan"]);
  // What each is set to, from the same reads as the steps above.
  expect(phoneValue("team")).toEqual(["6 people", false]);
  expect(phoneValue("phones")).toEqual(["1 of 2 ready", true]);
  expect(phoneValue("apps")).toEqual(["None yet", true]);
});

it("gives a seller's computer the same list: recording on top, then their own settings with their values", async () => {
  try {
    width(true);
    await act(async () => root.render(inOrg("member")));
    await settle();
    expect(host.querySelector("[data-hub]")?.getAttribute("data-hub")).toBe(
      "personal",
    );
    const hero = host.querySelector('section[aria-label="Call recording"]');
    expect(hero?.querySelector("h2")?.textContent).toBe("Call recording is on");
    expect(hero?.textContent).toContain("Phone setup done");
    expect(hero?.textContent).toContain("App 1.0.143");
    // All is fine: no button at all.
    expect(hero?.querySelector("a, button")).toBeNull();
    const rows = (label: string) =>
      [...host.querySelectorAll(`section[aria-label="${label}"] a`)].map(
        (link) => link.getAttribute("data-section"),
      );
    expect(rows("Just me")).toEqual([
      "profile",
      "selling",
      "email",
      "sounds",
      "security",
      "ai-apps",
    ]);
    // It is read on a computer: its own rows never say "This phone".
    expect(rows("This phone")).toEqual([]);
    expect(rows("Your phone")).toEqual([
      "notifications",
      "call-uploads",
      "devices",
      "app-updates",
    ]);
    // A seller still reaches the team, the company and analysis time; no billing.
    expect(rows("Company")).toEqual(["team", "organisation", "analysis-time"]);
    expect(rows("Set once")).toEqual(["privacy", "help"]);
    // Who they are here, and what each is set to.
    expect(phoneValue("profile")).toEqual(["Seller", false]);
    expect(phoneValue("ai-apps")).toEqual(["2 on", false]);
    expect(phoneValue("notifications")).toEqual(["Ready", false]);
    expect(phoneValue("devices")).toEqual(["1.0.143", false]);
    // Look: Light | Dark pills.
    const dark = [...host.querySelectorAll('[role="radio"]')].find(
      (pill) => pill.textContent === "Dark",
    ) as HTMLButtonElement;
    expect(dark.getAttribute("aria-checked")).toBe("false");
    await act(async () => dark.click());
    expect(reads.theme.setPreference).toHaveBeenCalledWith("dark");
    // Sign out: the last row, red words, signs out.
    const out = [...host.querySelectorAll("button")].at(
      -1,
    ) as HTMLButtonElement;
    expect(out.textContent).toBe("Sign out");
    await act(async () => out.click());
    expect(reads.signOut).toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("holds the room of the recording card while its read is on its way", async () => {
  reads.setup.mockReturnValue(new Promise(() => undefined));
  try {
    width(true);
    await act(async () => root.render(inOrg("member")));
    await settle();
    expect(host.querySelector("[data-hub] > [data-outline]")).not.toBeNull();
    expect(
      host.querySelector('section[aria-label="Call recording"]'),
    ).toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("opens the set-up card with what it said last while a slow read is on its way", async () => {
  try {
    width(true);
    await act(async () => root.render(inOrg("owner")));
    await settle();
    expect(host.textContent).toContain("Your company is 2 of 5 set up");
    await act(async () => root.unmount());
    root = createRoot(host);
    reads.team.mockReturnValue(new Promise(() => undefined));
    await act(async () => root.render(inOrg("owner")));
    await settle();
    expect(host.textContent).toContain("Your company is 2 of 5 set up");
    expect(phoneValue("phones")).toEqual(["1 of 2 ready", true]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("shows one button only when recording needs something", async () => {
  reads.setup.mockResolvedValue(captureSetup({ consent: "off" }));
  try {
    width(true);
    await act(async () => root.render(inOrg("member")));
    await settle();
    const hero = host.querySelector('section[aria-label="Call recording"]');
    expect(hero?.querySelector("h2")?.textContent).toBe(
      "Call recording is off",
    );
    const go = hero?.querySelector("a");
    expect(go?.textContent).toBe("Turn on call recording");
    expect(go?.getAttribute("href")).toBe("/settings/privacy");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("works out what call recording needs", () => {
  expect(recordingState(captureSetup() as never)).toEqual({
    kind: "on",
    app: "1.0.143",
  });
  expect(recordingState(captureSetup({ phones: [] }) as never)).toEqual({
    kind: "no-phone",
  });
  expect(
    recordingState(
      captureSetup({ phones: [{ ...phone, recordings: false }] }) as never,
    ),
  ).toEqual({ kind: "fix" });
  // A personal workspace that never needed it: no hero.
  expect(
    recordingState(captureSetup({ required: false, consent: "ask" }) as never),
  ).toBeNull();
});

it("puts who gets new leads first on an owner's computer, opening the split (v1.94)", async () => {
  width(true);
  reads.notify.mockResolvedValue({
    working_hours: "10:30 am–7:00 pm, Mon–Sat",
  });
  await act(async () => root.render(inOrg("owner")));
  await settle();
  const first = host.querySelector<HTMLAnchorElement>(
    'section[aria-label="Leads"] a',
  );
  expect(first?.getAttribute("href")).toBe("/settings/lead-rules");
  expect(first?.textContent).toContain("Who gets new leads");
  expect(phoneValue("lead-rules")).toEqual(["Percent", false]);
});

it("never shows a seller who gets new leads, nor reads the rules", async () => {
  await act(async () => root.render(inOrg("member")));
  await settle();
  expect(host.textContent).not.toContain("Who gets new leads");
  expect(reads.routing).not.toHaveBeenCalled();
});

const width = (desk: boolean) =>
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: desk && query === "(min-width: 900px)",
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));

// The phone's list (owner, 18 Dec 2026): every setting one tap away, what
// loses sales first on top, with what each is set to now.
const phoneRows = () =>
  [...host.querySelectorAll<HTMLAnchorElement>("[data-settings-index] a")].map(
    (link) => link.getAttribute("data-section") ?? undefined,
  );
const phoneHref = (id: string) =>
  host
    .querySelector(`[data-settings-index] a[data-section="${id}"]`)
    ?.getAttribute("href");
const phoneValue = (id: string) => {
  const value = host.querySelector<HTMLElement>(
    `[data-settings-index] a[data-section="${id}"] [class*="value"]`,
  );
  return value && [value.textContent, value.hasAttribute("data-wants")];
};
const type = (text: string) =>
  act(async () => {
    const field = host.querySelector<HTMLInputElement>(
      '[role="search"] input',
    )!;
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });

it("lists every setting on an owner's phone, leads first, with its value", async () => {
  try {
    width(false);
    await act(async () => root.render(inOrg("owner")));
    await settle();
    expect(phoneRows().slice(0, 11)).toEqual([
      "lead-rules",
      "apps",
      "sources",
      "stages",
      "duplicates",
      "phones",
      "call-ai",
      "analysis-time",
      "team",
      "organisation",
      "plan",
    ]);
    // Nothing is left out: the ones that open inside another too.
    expect(new Set(phoneRows())).toEqual(
      new Set(SETTINGS_SECTIONS.map((section) => section.id)),
    );
    expect(phoneRows()).toHaveLength(SETTINGS_SECTIONS.length);
    // Not set yet: the row says so and opens right at the hours.
    expect(phoneValue("lead-rules")).toEqual(["Set hours", true]);
    expect(phoneHref("lead-rules")).toBe("/settings/lead-rules?part=hours");
    expect(phoneHref("apps")).toBe("/settings/apps");
    expect(phoneValue("apps")).toEqual(["None yet", true]);
    expect(phoneValue("phones")).toEqual(["1 of 2 ready", true]);
    expect(phoneValue("team")).toEqual(["6 people", false]);
    expect(phoneValue("organisation")).toBeNull();
    // Who you are here.
    expect(phoneValue("profile")).toEqual(["Owner", false]);
    expect(host.querySelector("h1")?.textContent).toBe("Settings");
    const out = [...host.querySelectorAll("button")].at(-1);
    expect(out?.textContent).toBe("Sign out");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("shows each value as its own read answers, one slow read holding back only its row", async () => {
  reads.notify.mockResolvedValue({
    working_hours: "10:30 am–7:00 pm, Mon–Sat",
  });
  let answer: (value: unknown) => void = () => undefined;
  reads.team.mockReturnValue(
    new Promise((resolve) => {
      answer = resolve;
    }),
  );
  try {
    width(false);
    // A company this page has shown nothing of yet.
    await act(async () => root.render(inOrg("owner", "t2")));
    await settle();
    expect(phoneValue("lead-rules")).toEqual(["Percent", false]);
    expect(phoneHref("lead-rules")).toBe("/settings/lead-rules");
    expect(phoneValue("team")).toEqual(["6 people", false]);
    expect(phoneValue("phones")).toBeNull();
    answer({
      people: [{ name: "Asha Fictional", state: "set_up" }],
      missingToday: 0,
    });
    await settle();
    expect(phoneValue("phones")).toEqual(["1 of 1 ready", false]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("gives a seller's phone recording and alerts first, and no owner's rows", async () => {
  reads.setup.mockResolvedValue(
    captureSetup({ phones: [{ ...phone, recordings: false }] }),
  );
  try {
    width(false);
    await act(async () => root.render(inOrg("member")));
    await settle();
    expect(phoneRows()).toEqual([
      "notifications",
      "call-uploads",
      "selling",
      "sounds",
      "profile",
      "email",
      "security",
      "ai-apps",
      "devices",
      "app-updates",
      "team",
      "organisation",
      "analysis-time",
      "privacy",
      "help",
    ]);
    expect(phoneValue("notifications")).toEqual(["Needs a fix", true]);
    expect(reads.routing).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

/** Leaves Settings and comes back to it. */
const again = async (role: "owner" | "member") => {
  await act(async () => root.unmount());
  root = createRoot(host);
  await act(async () => root.render(inOrg(role)));
  await settle();
};

it("stops saying a phone is ready once recording is turned off, for someone who needs no phone", async () => {
  try {
    width(false);
    reads.uploads = { supported: true, on: true, wifiOnly: true };
    reads.setup.mockResolvedValue(captureSetup({ required: false }));
    await again("owner");
    expect(phoneValue("notifications")).toEqual(["Ready", false]);
    expect(phoneValue("call-uploads")).toEqual(["On", false]);
    expect(phoneValue("devices")).toEqual(["1.0.143", false]);
    reads.setup.mockResolvedValue(
      captureSetup({ required: false, consent: "off" }),
    );
    await again("owner");
    expect(phoneValue("notifications")).toBeNull();
    expect(phoneValue("call-uploads")).toEqual(["Off", false]);
    expect(phoneValue("devices")).toBeNull();
    // New terms to agree to: the switch stays on, and its calls wait for you.
    reads.setup.mockResolvedValue(
      captureSetup({ required: false, consent: "ask" }),
    );
    await again("owner");
    expect(phoneValue("call-uploads")).toEqual(["Look", true]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("drops the app's version with a phone that needs a fix, and keeps every word when the read fails", async () => {
  try {
    width(true);
    await again("member");
    expect(phoneValue("devices")).toEqual(["1.0.143", false]);
    reads.setup.mockRejectedValue(new Error("offline"));
    await again("member");
    expect(phoneValue("notifications")).toEqual(["Ready", false]);
    expect(phoneValue("devices")).toEqual(["1.0.143", false]);
    // Nothing to say on top: the card's room is not held for ever.
    expect(host.querySelector("[data-hub] > [data-outline]")).toBeNull();
    reads.setup.mockResolvedValue(
      captureSetup({ phones: [{ ...phone, recordings: false }] }),
    );
    await again("member");
    expect(phoneValue("notifications")).toEqual(["Needs a fix", true]);
    expect(phoneValue("devices")).toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("says of Call uploads what this phone's own switch says, and nothing elsewhere", async () => {
  try {
    width(false);
    await again("member");
    expect(phoneValue("notifications")).toEqual(["Ready", false]);
    expect(phoneValue("call-uploads")).toBeNull();
    reads.uploads = { supported: true, on: true, wifiOnly: true };
    await again("member");
    expect(phoneValue("call-uploads")).toEqual(["On", false]);
    reads.uploads = { supported: true, on: false, wifiOnly: true };
    await again("member");
    expect(phoneValue("call-uploads")).toEqual(["Off", false]);
    // Calls that wait on this phone, as Phone & alerts says it.
    reads.uploads = {
      supported: true,
      on: true,
      wifiOnly: true,
      health: "folder",
    };
    await again("member");
    expect(phoneValue("call-uploads")).toEqual(["Look", true]);
    // A Phone app that keeps its recordings to itself, as the page it opens says.
    reads.uploads = { supported: true, on: true, wifiOnly: true };
    reads.checklist = {
      checks: {},
      recorder: { kind: "private", recording: "private" },
    };
    await again("member");
    expect(phoneValue("call-uploads")).toEqual(["By hand", false]);
    // No answer: no word, never the one from before.
    reads.uploads = null;
    await again("member");
    expect(phoneValue("call-uploads")).toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("lists Sellers' phones on a computer for someone who may see the team", async () => {
  try {
    width(true);
    await act(async () => root.render(inOrg("viewer")));
    await settle();
    expect(phoneHref("phones")).toBe("/settings/phones");
    expect(
      cardsFor(MAP_SIDE_PERSONAL, () => true).flatMap((card) => card.ids),
    ).toContain("phones");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("has the Layout row beside Look on a computer, on the group's own page too", async () => {
  try {
    const mine = inOrg("member", "t1", <SettingsGroupView group="Just me" />);
    width(true);
    await act(async () => root.render(mine));
    await settle();
    expect(
      host.querySelector('section[aria-label="Look"] [data-layout-row]'),
    ).not.toBeNull();
    await act(async () => root.unmount());
    root = createRoot(host);
    width(false);
    await act(async () => root.render(mine));
    await settle();
    expect(host.querySelector('section[aria-label="Look"]')).not.toBeNull();
    expect(host.querySelector("[data-layout-row]")).toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("finds a setting by what people call it", async () => {
  try {
    width(false);
    await act(async () => root.render(inOrg("owner")));
    await settle();
    await type("whats");
    expect(phoneRows()).toContain("apps");
    await type("working hours");
    expect(phoneRows()).toEqual(["lead-rules"]);
    // The one called that is first.
    await type("phone");
    expect(phoneRows()[0]).toBe("phones");
    await type("zzz");
    expect(phoneRows()).toEqual([]);
    expect(host.textContent).toContain("Nothing for “zzz”");
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[aria-label="Clear"]')!.click(),
    );
    expect(phoneRows()).toHaveLength(SETTINGS_SECTIONS.length);
  } finally {
    vi.unstubAllGlobals();
  }
});

// IA-fix R1 (11 Dec 2026): on a computer Connected apps opens with no list in
// between.
it("opens Connected apps in one click on a computer", async () => {
  try {
    width(true);
    await act(async () => root.render(inOrg("owner")));
    await settle();
    expect(phoneHref("apps")).toBe("/settings/apps");
    expect(phoneHref("team")).toBe("/settings/team");
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each(["owner", "member"] as const)(
  "company %s can change companies without billing or upload rows",
  async (role) => {
    const agent = vi
      .spyOn(navigator, "userAgent", "get")
      .mockReturnValue("Android SalesXrayApp/2 SalesXrayCompany/1");
    const choose = vi.fn();
    const event = "sales-xray:open-switcher";
    window.addEventListener(event, choose);
    try {
      width(false);
      const workspace = {
        tenant_id: "one",
        name: "First",
        kind: "organisation",
        role,
        sales_xray_enabled: true,
      } as const;
      await act(async () =>
        root.render(
          <WorkspaceAccessContext.Provider
            value={{
              status: "ready",
              authenticated: true,
              context: { personId: "p", sessionId: "s", tenantId: "one" },
              workspaces: [
                workspace,
                { ...workspace, tenant_id: "two", name: "Second" },
              ],
              retry: () => {},
            }}
          >
            <SettingsHub />
          </WorkspaceAccessContext.Provider>,
        ),
      );
      await settle();
      expect(host.textContent).not.toMatch(
        /price|trial|billing|plan &|upgrade|refund/i,
      );
      for (const id of ["plan", "analysis-time", "call-uploads", "ai-apps"])
        expect(phoneRows()).not.toContain(id);
      await act(async () =>
        host
          .querySelector<HTMLButtonElement>(
            '[data-sx-feature="settings_switch_company"]',
          )!
          .click(),
      );
      expect(choose).toHaveBeenCalledOnce();
      await type("invoice");
      expect(phoneRows()).toEqual([]);
    } finally {
      window.removeEventListener(event, choose);
      agent.mockRestore();
      document.documentElement.removeAttribute("data-sx-company");
      document.documentElement.removeAttribute("data-sx-app");
      width(true);
    }
  },
);
