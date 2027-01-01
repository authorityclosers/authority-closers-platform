// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const seen = vi.hoisted(() => ({
  desk: false,
  trips: [] as string[],
  notices: [] as { title?: string }[],
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a {...props} href={href} />
  ),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: (url: string) => seen.trips.push(url) }),
}));
vi.mock("../notice-center", () => ({
  notify: (notice: { title?: string }) => seen.notices.push(notice),
}));
vi.mock("../ui/desk", () => ({ useDesk: () => seen.desk }));
vi.mock("../sign-in-connect", () => ({
  goToProvider: (url: string) => seen.trips.push(url),
}));
vi.mock("../ui/brand-tile", () => ({ BrandTile: () => null }));
vi.mock("../report-entities", () => ({ BrandMark: () => null }));

import { AppScreen } from "./app-screens";
import { forgetApps } from "./apps-store";
import { SUB_SCREENS, subScreenAt } from "./settings-subscreens";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const NUMBER = "6b7c0f4e-0000-4000-8000-000000000001";
const NOW = new Date().toISOString();
const whatsapp = () => ({
  configured: true,
  numbers: [
    {
      id: NUMBER,
      displayNumber: "+91 90000 00000",
      autoReplies: {
        firstReply: {
          on: true,
          template: "lead_welcome",
          language: "en",
          who: "every_lead",
          agreed: true,
        },
        outOfHours: { on: false, text: "" },
      },
      dispatchPolicy: {
        mode: "ALLOWLIST_ONLY",
        allowlist: ["+919000000001"],
        paused: false,
        revision: 3,
        enforced: true,
        globalStop: false,
      },
      monthlyLimit: {
        rupees: 500,
        used: 409.4,
        near: true,
        full: false,
        revision: 4,
      },
    },
  ],
  templates: [
    {
      name: "lead_welcome",
      language: "en",
      category: "UTILITY",
      status: "APPROVED",
      text: "Hi {{1}}, thank you.",
      parts: 1,
    },
    {
      name: "fees_note",
      language: "en",
      category: "MARKETING",
      status: "REJECTED",
      text: "Pay today",
      parts: 0,
      rejectedReason: "PROMOTIONAL",
    },
  ],
});
const health = {
  checkedAt: NOW,
  apps: [
    {
      app: "whatsapp",
      name: "WhatsApp",
      state: "problem",
      words: "1 number connected.",
      configured: true,
      connect: { method: "GET", path: "/v1/lead-desk/whatsapp/start" },
      connections: [
        {
          id: NUMBER,
          label: "+91 90000 00000",
          state: "problem",
          disconnect: {
            method: "POST",
            path: `/v1/lead-desk/whatsapp/numbers/${NUMBER}/disconnect`,
          },
        },
      ],
      lastError: { at: NOW, words: "Meta says the token expired." },
      tests: [
        { kind: "send_test", label: "Send a test message", needs: ["to"] },
      ],
    },
    {
      app: "google_ads",
      name: "Google Ads lead forms",
      state: "not_connected",
      words: "Not connected.",
      configured: true,
      connect: { method: "GET", path: "/v1/lead-desk/google/connect" },
      tests: [],
    },
  ],
};

let host: HTMLElement;
let root: Root;
let sent: { path: string; method: string; body: unknown }[];
let refuse = 0;
/** What the server says of the apps; a test may say something else. */
let apps: Record<string, unknown>[];
/** The Pages of lead ads (/meta/status). */
let pages: Record<string, unknown>[];

beforeEach(() => {
  forgetApps();
  Object.assign(seen, { desk: false, trips: [], notices: [] });
  sent = [];
  refuse = 0;
  apps = health.apps;
  pages = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const path = String(input).replace("/v1/lead-desk", "").split("?")[0];
      const method = init.method ?? "GET";
      if (path === "/v1/me/sales-xray-workspaces")
        return Response.json({
          selected_tenant_id: "t-1",
          workspaces: [
            {
              tenant_id: "t-1",
              kind: "organisation",
              name: "Brightline Sandbox",
              role: "owner",
              sales_xray_enabled: true,
            },
          ],
        });
      if (refuse) return Response.json({ detail: "No" }, { status: refuse });
      if (method !== "GET")
        sent.push({
          path,
          method,
          body: init.body ? JSON.parse(String(init.body)) : null,
        });
      if (path === "/integrations/health")
        return Response.json({ ...health, apps });
      if (path === "/integrations/phone_calls/test")
        return Response.json({
          testId: null,
          status: "passed",
          words: "Every phone sent its calls.",
          steps: [],
        });
      if (path === "/meta/status")
        return Response.json({ configured: true, pages });
      return Response.json(whatsapp());
    }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const show = async (slug: string) => {
  await act(async () => root.render(<AppScreen slug={slug} />));
  await act(async () => undefined);
};
const button = (words: string) =>
  [...host.querySelectorAll("button")].find((item) =>
    item.textContent?.includes(words),
  );
const tap = (element: Element | null | undefined) =>
  act(async () => {
    (element as HTMLElement).click();
  });
const hrefs = () =>
  [...host.querySelectorAll("a")].map((link) => link.getAttribute("href"));

it("says what is wrong once, with one button, and a row for each part", async () => {
  await show("whatsapp");
  expect(host.textContent).toContain("+91 90000 00000");
  expect(host.textContent).toContain("Meta says the token expired.");
  expect(host.textContent).toContain("Connect again");
  expect(hrefs()).toContain("/settings/apps/whatsapp/connect");
  for (const part of ["replies", "templates", "test", "sending", "not-leads"]) {
    const href = `/settings/apps/whatsapp/${part}`;
    expect(hrefs()).toContain(href);
    // Every row leads to a screen that exists.
    expect(subScreenAt(href)).not.toBeNull();
  }
});

it("has a row and a screen for the month's limit, with Save once it changed", async () => {
  await show("whatsapp");
  const href = "/settings/apps/whatsapp/limit";
  expect(hrefs()).toContain(href);
  expect(subScreenAt(href)?.title).toBe("Monthly limit");
  expect(host.textContent).toContain("₹410 of ₹500 used");
  expect(host.textContent).toContain("At the limit, messages stop.");
  await show("whatsapp/limit");
  expect(button("Save")).toBeUndefined();
  await tap(button("₹1,000"));
  await tap(button("Save"));
  expect(sent[0]).toMatchObject({
    path: `/whatsapp/numbers/${NUMBER}/monthly-limit`,
    method: "PUT",
    body: { rupees: 1000, revision: 4 },
  });
});

it("offers Connect, and nothing to disconnect, before an app is connected", async () => {
  await show("google-ads");
  expect(button("Connect")).toBeTruthy();
  expect(host.textContent).not.toContain("Disconnect");
});

it("asks again before it disconnects, then disconnects that number", async () => {
  await show("whatsapp");
  await tap(button("Disconnect"));
  expect(sent).toEqual([]);
  await tap(button("Disconnect now"));
  expect(sent[0]).toMatchObject({
    path: `/whatsapp/numbers/${NUMBER}/disconnect`,
    method: "POST",
  });
});

it("saves the automatic replies only once something changed", async () => {
  await show("whatsapp/replies");
  expect(button("Save")).toBeUndefined();
  await tap(host.querySelector('[aria-label="Reply outside your work hours"]'));
  await tap(button("Save"));
  expect(sent[0]).toMatchObject({
    path: `/whatsapp/numbers/${NUMBER}/auto-replies`,
    method: "PUT",
    body: { firstReply: { on: true }, outOfHours: { on: true } },
  });
});

it("never opens sending to real leads without the second yes", async () => {
  await show("whatsapp/sending");
  await tap(button("Everyone"));
  expect(button("Save")?.disabled).toBe(true);
  await tap(host.querySelector('[aria-label="Send to real leads"]'));
  expect(button("Save")?.disabled).toBe(false);
  await tap(button("Save"));
  expect(sent[0]).toMatchObject({
    path: `/whatsapp/numbers/${NUMBER}/dispatch-policy`,
    body: { mode: "LIVE", confirmLive: true, revision: 3 },
  });
});

it("shows each message, where it stands and what stops it", async () => {
  await show("whatsapp/templates");
  expect(host.textContent).toContain("Lead welcome");
  expect(host.textContent).toContain("Needs a fix");
  expect(host.textContent).not.toContain("PROMOTIONAL");
  await tap(button("Check with WhatsApp"));
  expect(sent[0].path).toBe(`/whatsapp/numbers/${NUMBER}/templates/sync`);
});

it("tells a member that owners and admins connect apps", async () => {
  refuse = 403;
  await show("whatsapp");
  expect(host.textContent).toContain("Owners and admins connect apps");
});

it("knows a screen whose address ends in a slash", () => {
  expect(subScreenAt("/settings/apps/whatsapp/")?.title).toBe("WhatsApp");
  expect(subScreenAt("/settings/apps/whatsapp/replies/")?.slug).toBe(
    "whatsapp/replies",
  );
  expect(subScreenAt("/settings/apps/")).toBeNull();
});

it("gives every screen's address one title", () => {
  const paths = SUB_SCREENS.map(
    (screen) => `/settings/${screen.section}/${screen.slug}`,
  );
  expect(new Set(paths).size).toBe(paths.length);
  for (const path of paths) expect(subScreenAt(path)?.title).toBeTruthy();
});

// ---------- A computer has the same screens (23 Dec 2026) ----------

const connected = (more: Record<string, unknown> = {}) => ({
  ...health.apps[0],
  ...more,
});
const facts = () =>
  [...host.querySelectorAll("dl > div")].map((item) => [
    item.querySelector("dt")?.textContent,
    item.querySelector("dd")?.textContent,
  ]);

it("shows a number's name, how good it is and each time on a computer", async () => {
  const [number] = health.apps[0].connections!;
  apps = [
    connected({
      words: "1 number connected. Last automatic reply 18 Dec, 1:42 pm.",
      connections: [
        {
          ...number,
          detail: "Brightline Coaching · quality red · auto: first reply",
        },
      ],
      lastEvent: { at: NOW, words: "Message from a lead" },
      webhook: { lastDeliveryAt: NOW },
    }),
  ];
  seen.desk = true;
  await show("whatsapp");
  const head = host.querySelector("header")!;
  expect(head.textContent).toContain("Brightline Coaching · Low quality");
  // Its replies have a row of their own.
  expect(head.textContent).not.toContain("auto:");
  // What came in last is the last delivery: one line, not two.
  expect(facts()).toEqual([
    ["Message from a lead", "just now"],
    ["Last automatic reply", "18 Dec, 1:42 pm"],
    ["Went wrong", "just now"],
  ]);
  expect(host.textContent).toContain(
    "Meta bills your business for its messages; Sales XRay adds nothing.",
  );
  for (const part of ["replies", "templates", "test", "sending", "not-leads"])
    expect(hrefs()).toContain(`/settings/apps/whatsapp/${part}`);
  expect(hrefs()).toContain("/settings/apps/whatsapp/connect");
  expect(hrefs()).toContain("/settings/apps/whatsapp/connect?another=1");
  expect(button("Disconnect")).toBeTruthy();
});

it("keeps a phone's head to the number, what is wrong and two times", async () => {
  const [number] = health.apps[0].connections!;
  apps = [
    connected({
      connections: [{ ...number, detail: "Brightline Coaching · quality red" }],
      lastEvent: { at: NOW, words: "Message from a lead" },
      webhook: { lastDeliveryAt: NOW },
    }),
  ];
  await show("whatsapp");
  expect(host.querySelector("header")!.textContent).not.toContain("quality");
  expect(facts().map(([name]) => name)).toEqual([
    "Message from a lead",
    "Last delivery",
  ]);
  expect(host.textContent).not.toContain("Meta bills your business");
});

it("says why an app can't do its whole job, open on a computer, with where to fix it", async () => {
  apps = [
    connected({
      blockers: [
        {
          short: "Only your test phones get messages",
          reason: "Sending is limited to test phones.",
          fix: "Choose who gets messages.",
          page: "/settings/apps/whatsapp/sending",
          action: "Choose who",
        },
      ],
    }),
  ];
  seen.desk = true;
  await show("whatsapp");
  const what = host.querySelector('[aria-label="What to do"]')!;
  expect(what.querySelector("button")?.getAttribute("aria-expanded")).toBe(
    "true",
  );
  expect(what.textContent).toContain("Sending is limited to test phones.");
  expect(what.textContent).toContain("Choose who gets messages.");
  // The head's button connects again, so the fix has its own link here.
  expect(what.querySelector("a")?.getAttribute("href")).toBe(
    "/settings/apps/whatsapp/sending",
  );
});

it("puts the button that cures the head's own line under it, and no other", async () => {
  const hours = {
    short: "After-hours replies don't go out. Your work hours aren't set.",
    reason: "Without work hours, no time counts as after hours.",
    fix: "Set the days and hours your team works.",
    page: "/settings/lead-rules",
    action: "Set work hours",
  };
  const manager = "https://business.facebook.com/wa/manage/home/";
  const headOf = async (lastError: object | null) => {
    apps = [
      connected({
        state: lastError ? "problem" : "ready",
        connect: null,
        lastError,
        blockers: [hours],
      }),
    ];
    await act(async () => root.render(null));
    forgetApps();
    await show("whatsapp");
    expect(host.querySelector("header")).not.toBeNull();
    return [...host.querySelectorAll("header a, header button")].map((one) => [
      one.textContent,
      one.getAttribute("href"),
    ]);
  };
  const toDo = () =>
    host.querySelector('[aria-label="What to do"]')!.textContent;
  for (const desk of [true, false]) {
    seen.desk = desk;
    expect(await headOf(null)).toEqual([
      ["Set work hours", "/settings/lead-rules"],
    ]);
    // A slow line has no button; the hours keep theirs where they are said.
    expect(
      await headOf({
        at: NOW,
        words: "WhatsApp is limiting messages right now. Try again later.",
        connect: false,
      }),
    ).toEqual([]);
    if (desk) expect(toDo()).toContain("Set work hours");
    expect(
      await headOf({
        at: NOW,
        words: "WhatsApp needs a working payment method on this account.",
        page: manager,
        action: "Add a payment method",
        connect: false,
      }),
    ).toEqual([["Add a payment method", manager]]);
    expect(
      await headOf({
        at: NOW,
        words: "WhatsApp ended this connection. Connect the number again.",
        connect: true,
      }),
    ).toEqual([["Ask us", expect.stringMatching(/^mailto:/)]]);
  }
});

it("gives a WhatsApp number we connect together a way to ask us on a computer", async () => {
  apps = [
    {
      app: "whatsapp",
      name: "WhatsApp",
      state: "not_connected",
      words:
        "To connect your own WhatsApp number, message us and we'll set it up with you.",
      configured: true,
      connect: null,
      connections: [],
      tests: [],
    },
  ];
  seen.desk = true;
  await show("whatsapp");
  expect(host.textContent).toContain("message us and we'll set it up with you");
  const ask = [...host.querySelectorAll("a")].find(
    (link) => link.textContent === "Ask us",
  );
  expect(ask?.getAttribute("href")).toMatch(/^mailto:/);
  // Nothing to set, and nothing about Meta's bill, before there is a number.
  expect(host.textContent).not.toContain("Meta bills your business");
  expect(hrefs()).toHaveLength(1);
});

it("lists every phone with what it last did, and leads to the fix of one that stopped", async () => {
  apps = [
    {
      app: "phone_calls",
      name: "Phone call logging (Sales XRay app)",
      state: "problem",
      words: "Call logging is off on Asha's Redmi 13.",
      configured: true,
      connections: [
        {
          id: "p-1",
          label: "Asha · Redmi 13",
          detail: "Call log off · synced 18 Dec, 1:42 pm",
          state: "problem",
          words: "Turn on Log work calls.",
          fix: { method: "GET", path: "/settings/selling" },
        },
        {
          id: "p-2",
          label: "Ravi · Galaxy A15",
          detail: "Call log on · synced 18 Dec, 2:10 pm",
          state: "ready",
        },
      ],
      tests: [{ kind: "report", label: "Check the phones", needs: [] }],
    },
  ];
  seen.desk = true;
  await show("phone-calls");
  expect(host.textContent).toContain(
    "Call log off · synced 18 Dec, 1:42 pm · Turn on Log work calls.",
  );
  expect(host.textContent).toContain("Call log on · synced 18 Dec, 2:10 pm");
  expect(hrefs()).toEqual(["/settings/selling", "/settings/devices"]);
  // A check that asks nothing runs from its row, and says there how it went.
  await tap(button("Check the phones"));
  expect(sent).toEqual([
    { path: "/integrations/phone_calls/test", method: "POST", body: {} },
  ]);
  expect(host.querySelector('[role="status"]')?.textContent).toContain(
    "Every phone sent its calls.",
  );
});

it("keeps a check on a screen of its own on a phone", async () => {
  const check = { kind: "check", label: "Check the connection", needs: [] };
  const reply = {
    kind: "send_reply",
    label: "Send a test reply",
    needs: [],
    confirm: true,
  };
  apps = [
    {
      app: "google_ads",
      name: "Google Ads lead forms",
      state: "ready",
      words: "1 form sends leads.",
      configured: true,
      connections: [{ id: "g-1", label: "Weekend batch", state: "ready" }],
      tests: [check, reply],
    },
  ];
  await show("google-ads");
  expect(button("Check the connection")).toBeUndefined();
  expect(hrefs()).toContain("/settings/apps/google-ads/test");
  await show("google-ads/test");
  expect(button("Check the connection")).toBeTruthy();
  expect(button("Send a test reply")?.disabled).toBe(true);
  // A computer has the check on the app's screen, and asks here for the yes.
  seen.desk = true;
  await act(async () => root.unmount());
  root = createRoot(host);
  await show("google-ads/test");
  expect(button("Check the connection")).toBeUndefined();
  expect(button("Send a test reply")?.disabled).toBe(true);
});

it("says all of a single connection in the head on a computer, once, with its fix", async () => {
  apps = [
    {
      app: "phone_calls",
      name: "Phone call logging (Sales XRay app)",
      state: "problem",
      words: "Call logging is off on Asha's Redmi 13.",
      configured: true,
      connections: [
        {
          id: "p-1",
          label: "Asha · Redmi 13",
          detail: "Call log off · synced 18 Dec, 1:42 pm",
          state: "problem",
          words: "Turn on Log work calls.",
          fix: { method: "GET", path: "/settings/selling" },
        },
      ],
      tests: [],
    },
  ];
  seen.desk = true;
  await show("phone-calls");
  const head = host.querySelector("header")!;
  expect(head.textContent).toContain("Call log off · synced 18 Dec, 1:42 pm");
  expect(head.textContent).toContain("Turn on Log work calls.");
  expect(head.querySelector("a")?.getAttribute("href")).toBe(
    "/settings/selling",
  );
  expect(host.textContent!.split("Asha · Redmi 13")).toHaveLength(2);
  expect(host.querySelector('[aria-label="Connected"]')).toBeNull();
});

const LEAD_ADS = {
  app: "meta_leads",
  name: "Facebook & Instagram lead ads",
  state: "not_connected",
  words: "Bring in the leads from your lead ads.",
  configured: true,
  connect: { method: "GET", path: "/v1/lead-desk/meta/connect" },
  connections: [],
  tests: [],
};

it("shows lead ads' steps before the trip to Facebook, and no approval box", async () => {
  apps = [
    // An older server still sends the review (owner #254, 10 Dec 2026:
    // "Remove this no need now").
    {
      ...LEAD_ADS,
      review: {
        state: "approved",
        since: "2026-11-02",
        worksNow: "Meta approved Sales XRay.",
      },
    },
  ];
  seen.desk = true;
  await show("lead-ads");
  const steps = host.querySelector('[aria-label="Set up lead ads"]')!;
  expect(
    [...steps.querySelectorAll("li")].map((step) => step.textContent),
  ).toEqual([
    expect.stringContaining("Tick every Page your lead ads run on."),
    expect.stringContaining("Choose the Pages that bring leads"),
    expect.stringContaining("stays out of your reports"),
  ]);
  expect(host.textContent).not.toMatch(/approv/i);
  expect(seen.trips).toEqual([]);
  await tap(button("Connect"));
  expect(seen.trips).toEqual(["/v1/lead-desk/meta/connect"]);
});

const adsPage = (pageId: string, name: string, more = {}) => ({
  pageId,
  name,
  active: true,
  received: 0,
  lastPulledAt: null,
  forms: "all",
  formsCovered: [],
  problem: null,
  ...more,
});

it("counts only the Pages that are on here, and says which forms bring leads", async () => {
  apps = [
    {
      ...LEAD_ADS,
      state: "ready",
      words: "1 Page connected.",
      connections: [{ id: "101", label: "Fictional Homes", state: "ready" }],
    },
  ];
  pages = [
    adsPage("101", "Fictional Homes", { received: 12 }),
    adsPage("102", "Other Business Page", { active: false, received: 40 }),
    adsPage("104", "Removed Page", { removed: true, received: 7 }),
  ];
  seen.desk = true;
  await show("lead-ads");
  expect(facts()).toEqual([["Leads so far", "12"]]);
  expect(host.textContent).toContain("All forms, new ones too");
  expect(host.textContent).not.toContain("Other Business Page");
  expect(host.textContent).not.toContain("Removed Page");
  expect(button("Check for new leads now")).toBeTruthy();
});

it("says a check whose time has passed comes in a moment, never in the past", async () => {
  apps = [
    {
      ...LEAD_ADS,
      state: "ready",
      words: "1 Page connected.",
      connections: [{ id: "101", label: "Fictional Homes", state: "ready" }],
      nextPullAt: new Date(Date.now() - 14 * 60_000).toISOString(),
    },
  ];
  pages = [adsPage("101", "Fictional Homes")];
  await show("lead-ads");
  expect(host.textContent).toContain("Next check in a moment");
  expect(host.textContent).not.toMatch(/Next check \d+ min ago/);
});

it("lists how to let us in at Meta under one heading on a computer", async () => {
  apps = [
    {
      ...LEAD_ADS,
      state: "problem",
      words: "Meta hasn't let Sales XRay read this Page's leads.",
      connections: [{ id: "101", label: "Fictional Homes", state: "problem" }],
    },
  ];
  pages = [
    adsPage("101", "Fictional Homes", {
      problem: { kind: "lead_access", text: "Not allowed yet." },
    }),
  ];
  seen.desk = true;
  await show("lead-ads");
  const help = host.querySelector('[aria-label="Allow Sales XRay in Meta"]')!;
  expect(help.querySelector("button")?.getAttribute("aria-expanded")).toBe(
    "true",
  );
  expect(help.querySelectorAll("ol li")).toHaveLength(4);
  expect(help.querySelector("summary")).toBeNull();
});

it("sends you to choose Pages when Facebook is connected and none is on", async () => {
  apps = [LEAD_ADS];
  pages = [adsPage("102", "Other Business Page", { active: false })];
  seen.desk = true;
  await show("lead-ads");
  expect(host.textContent).toContain(
    "Connected. Turn on the Pages that bring leads.",
  );
  expect(
    [...host.querySelectorAll("a")]
      .find((link) => link.textContent === "Choose Pages")
      ?.getAttribute("href"),
  ).toBe("/settings/sources?from=facebook");
  expect(host.querySelector('[aria-label="Set up lead ads"]')).toBeNull();
});

it("says which workspace a test runs in on a computer", async () => {
  seen.desk = true;
  await show("whatsapp/test");
  await act(async () => undefined);
  expect(host.textContent).toContain("Runs in Brightline Sandbox");
});
