// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const seen = vi.hoisted(() => ({
  notices: [] as { title?: string; tone?: string }[],
  trips: [] as string[],
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a {...props} href={href} />
  ),
}));
vi.mock("../notice-center", () => ({
  notify: (notice: { title?: string; tone?: string }) =>
    seen.notices.push(notice),
}));
vi.mock("../sign-in-connect", () => ({
  goToProvider: (url: string) => seen.trips.push(url),
}));
vi.mock("../ui/brand-tile", () => ({ BrandTile: () => null }));
vi.mock("../organisation/integrations/integrations-panel", () => ({
  IntegrationsPanel: ({ parts }: { parts: string[] }) => (
    <p data-testid="integrations-part">{parts.join(",")}</p>
  ),
}));

import {
  ConnectedApps,
  appReturnNotice,
  outcomeSearch,
} from "./connected-apps";
import { parseHealth } from "./connected-apps-client";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = new Date().toISOString();
const HEALTH = {
  checkedAt: NOW,
  apps: [
    {
      app: "meta_leads",
      name: "Facebook & Instagram lead ads",
      state: "ready",
      words: "1 Page connected. Last lead 5 minutes ago.",
      configured: true,
      connect: { method: "GET", path: "/v1/lead-desk/meta/connect" },
      connections: [
        {
          id: "111",
          label: "Brightline Coaching",
          detail: "Forms: all",
          state: "ready",
          disconnect: {
            method: "POST",
            path: "/v1/lead-desk/meta/pages/111/disconnect",
          },
        },
      ],
      lastEvent: { at: NOW, kind: "lead", words: "New lead" },
      tests: [
        {
          kind: "test_lead",
          label: "Send a test lead",
          needs: ["pageId", "formId"],
        },
      ],
    },
    {
      app: "whatsapp",
      name: "WhatsApp",
      state: "problem",
      words: "1 number connected.",
      configured: true,
      connect: { method: "GET", path: "/v1/lead-desk/whatsapp/start" },
      connections: [
        {
          id: "6b7c0f4e-0000-4000-8000-000000000001",
          label: "+91 90000 00000",
        },
      ],
      lastError: {
        at: NOW,
        words: "Meta says the token expired. Connect again.",
      },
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
    {
      app: "lead_stages",
      name: "Lead stages to your ad platforms",
      state: "not_connected",
      words: "Not connected yet.",
      configured: true,
      page: "/leads?tab=stages",
      tests: [],
    },
    {
      app: "phone_calls",
      name: "Phone call logging (Sales Xray app)",
      state: "ready",
      words: "2 phones log calls.",
      configured: true,
      tests: [{ kind: "report", label: "Check the phones", needs: [] }],
    },
    {
      app: "ai_replies",
      name: "AI replies",
      state: "ready",
      words: "On.",
      configured: true,
      tests: [{ kind: "try", label: "Try it", needs: ["message"] }],
    },
    {
      app: "made_up",
      name: "Nope",
      state: "ready",
      words: "",
      configured: true,
    },
  ],
};
const SIGN_IN = {
  methods: [{ kind: "google", removable: true }],
  available: [
    { kind: "google", label: "Google", connected: true },
    { kind: "facebook", label: "Facebook", connected: false },
  ],
};

type Handler = (init?: RequestInit) => Response | Promise<Response>;
let routes: Record<string, Handler>;
let calls: { key: string; body: unknown }[];

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  seen.notices = [];
  seen.trips = [];
  calls = [];
  routes = {
    "GET /v1/lead-desk/integrations/health": () => Response.json(HEALTH),
    "GET /v1/me/sign-in-methods": () => Response.json(SIGN_IN),
    "GET /v1/me/sales-xray-workspaces": () =>
      Response.json({
        selected_tenant_id: "t-sandbox",
        workspaces: [
          {
            tenant_id: "t-sandbox",
            kind: "organisation",
            name: "Brightline Sandbox",
            role: "owner",
            sales_xray_enabled: true,
          },
        ],
      }),
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const key = `${init?.method ?? "GET"} ${url}`;
      calls.push({
        key,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      const handler = routes[key];
      return handler
        ? handler(init)
        : Response.json({ detail: "Not Found" }, { status: 404 });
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
  vi.useRealTimers();
});

async function flush() {
  await act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  });
}
const card = (app: string) =>
  host.querySelector<HTMLElement>(`[data-app="${app}"]`)!;
const button = (scope: ParentNode, text: string) =>
  [...scope.querySelectorAll("button")].find((item) =>
    item.textContent?.includes(text),
  );

it("draws card outlines first, then one card per app with its status and one main action", async () => {
  let release: (value: Response) => void = () => undefined;
  routes["GET /v1/lead-desk/integrations/health"] = () =>
    new Promise<Response>((resolve) => {
      release = resolve;
    });
  await act(async () => root.render(<ConnectedApps />));
  // The same groups as the cards, so nothing moves when they arrive.
  expect(
    host.querySelectorAll('[aria-busy="true"] section > div > div'),
  ).toHaveLength(9);
  await act(async () => release(Response.json(HEALTH)));
  await flush();
  expect(
    [...host.querySelectorAll("article")].map((item) => item.dataset.app),
  ).toEqual([
    "meta_leads",
    "google_ads",
    "lead_stages",
    "whatsapp",
    "phone_calls",
    "ai_replies",
    "sign-in-google",
    "sign-in-facebook",
  ]);
  expect(
    [...host.querySelectorAll("h3")]
      .map((item) => item.textContent)
      .filter((text) =>
        ["Leads and ads", "Messages", "Calls and AI", "Sign-in"].includes(
          text ?? "",
        ),
      ),
  ).toEqual(["Leads and ads", "Messages", "Calls and AI", "Sign-in"]);
  // The summary counts the apps in three chips (owner bug #45).
  expect(
    [...host.querySelectorAll('[aria-label="Show apps"] button')].map(
      (item) => item.textContent,
    ),
  ).toEqual(["3Connected", "1To fix", "2Not connected"]);
  expect(card("meta_leads").textContent).toContain("Connected");
  // A problem shows the app's own words about it.
  expect(card("whatsapp").textContent).toContain("Needs attention");
  expect(card("whatsapp").textContent).toContain("Meta says the token expired");
  expect(button(card("meta_leads"), "Manage")).toBeTruthy();
  expect(button(card("google_ads"), "Connect")).toBeTruthy();
  expect(
    card("sign-in-facebook").querySelector("a")?.getAttribute("href"),
  ).toBe("/settings/security");
  expect(card("sign-in-facebook").textContent).toContain("Connect");
});

it("connects an app by a full-page trip to its provider", async () => {
  await act(async () => root.render(<ConnectedApps />));
  await flush();
  await act(async () => button(card("google_ads"), "Connect")!.click());
  expect(seen.trips).toEqual(["/v1/lead-desk/google/connect"]);
});

it("runs a test that needs nothing at once and shows how it went in the card", async () => {
  routes["POST /v1/lead-desk/integrations/phone_calls/test"] = () =>
    Response.json({
      testId: null,
      app: "phone_calls",
      status: "passed",
      words: "2 phones synced in the last hour.",
      steps: [{ label: "Phones report in", state: "done" }],
    });
  await act(async () => root.render(<ConnectedApps />));
  await flush();
  await act(async () =>
    button(card("phone_calls"), "Check the phones")!.click(),
  );
  await flush();
  expect(
    calls.find((call) => call.key.endsWith("/phone_calls/test"))?.body,
  ).toEqual({});
  const outcome = card("phone_calls").querySelector('[role="status"]');
  expect(outcome?.getAttribute("data-status")).toBe("passed");
  expect(outcome?.textContent).toContain("Test passed");
  expect(outcome?.textContent).toContain("2 phones synced in the last hour.");
  expect(outcome?.textContent).toContain("Phones report in");
});

it("follows a test that takes a while every 2 seconds until it finishes", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  let polls = 0;
  routes["POST /v1/lead-desk/integrations/phone_calls/test"] = () =>
    Response.json({
      testId: "t-1",
      app: "phone_calls",
      status: "waiting",
      words: "Waiting",
    });
  routes["GET /v1/lead-desk/integrations/tests/t-1"] = () => {
    polls += 1;
    return Response.json(
      polls < 2
        ? {
            testId: "t-1",
            app: "phone_calls",
            status: "waiting",
            words: "Still waiting",
          }
        : {
            testId: "t-1",
            app: "phone_calls",
            status: "failed",
            words: "No phone answered.",
          },
    );
  };
  await act(async () => root.render(<ConnectedApps />));
  await flush();
  await act(async () =>
    button(card("phone_calls"), "Check the phones")!.click(),
  );
  await flush();
  expect(
    card("phone_calls").querySelector('[data-status="waiting"]'),
  ).not.toBeNull();
  await act(async () => vi.advanceTimersByTimeAsync(2100));
  await flush();
  await act(async () => vi.advanceTimersByTimeAsync(2100));
  await flush();
  expect(polls).toBe(2);
  const outcome = card("phone_calls").querySelector('[role="status"]');
  expect(outcome?.getAttribute("data-status")).toBe("failed");
  expect(outcome?.textContent).toContain("No phone answered.");
});

it("asks for what a test needs in a sheet, then sends exactly that", async () => {
  routes["POST /v1/lead-desk/integrations/whatsapp/test"] = () =>
    Response.json({
      testId: null,
      app: "whatsapp",
      status: "passed",
      words: "Delivered.",
    });
  await act(async () => root.render(<ConnectedApps />));
  await flush();
  await act(async () =>
    button(card("whatsapp"), "Send a test message")!.click(),
  );
  const sheet = host.querySelector("dialog")!;
  expect(sheet.textContent).toContain("Send a test message · WhatsApp");
  expect(sheet.textContent).toContain("last 24 hours");
  expect(sheet.textContent).not.toContain("hello_world");
  const input = sheet.querySelector<HTMLInputElement>('input[type="tel"]')!;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!;
    setter.call(input, "+91 90000 11111");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button(sheet, "Send a test message")!.click());
  await flush();
  expect(
    calls.find((call) => call.key.endsWith("/whatsapp/test"))?.body,
  ).toEqual({
    to: "+91 90000 11111",
    numberId: "6b7c0f4e-0000-4000-8000-000000000001",
  });
  expect(sheet.querySelector('[data-status="passed"]')?.textContent).toContain(
    "Delivered.",
  );
});

it("shows what to do when a WhatsApp test has no approved template", async () => {
  const detail =
    "Your welcome message is still with Meta for approval (usually minutes to hours). Meanwhile send 'Hi' from your phone to this number, then press Test again.";
  routes["POST /v1/lead-desk/integrations/whatsapp/test"] = () =>
    Response.json({ detail }, { status: 409 });
  await act(async () => root.render(<ConnectedApps />));
  await flush();
  await act(async () =>
    button(card("whatsapp"), "Send a test message")!.click(),
  );
  const sheet = host.querySelector("dialog")!;
  const input = sheet.querySelector<HTMLInputElement>('input[type="tel"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, "+91 90000 11111");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button(sheet, "Send a test message")!.click());
  await flush();
  expect(sheet.querySelector('[data-status="failed"]')?.textContent).toContain(
    detail,
  );
});

it("tries AI replies with a sample message and shows the draft it would send", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  routes["POST /v1/lead-desk/ai-replies/try"] = () =>
    Response.json({
      replyId: "r-1",
      status: "queued",
      handoff: false,
      words: "Writing a reply.",
    });
  routes["GET /v1/lead-desk/ai-replies/try/r-1"] = () =>
    Response.json({
      replyId: "r-1",
      status: "drafted",
      handoff: false,
      draft: "Thanks for asking! The next batch starts Monday.",
      words: "This is the reply it would send.",
    });
  await act(async () => root.render(<ConnectedApps />));
  await flush();
  await act(async () => button(card("ai_replies"), "Try it")!.click());
  const sheet = host.querySelector("dialog")!;
  const area = sheet.querySelector("textarea")!;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )!.set!;
    setter.call(area, "When does it start?");
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button(sheet, "Try it")!.click());
  await flush();
  expect(
    calls.find((call) => call.key.endsWith("/ai-replies/try"))?.body,
  ).toEqual({
    message: "When does it start?",
    channel: "whatsapp",
  });
  await act(async () => vi.advanceTimersByTimeAsync(2100));
  await flush();
  expect(sheet.querySelector("q")?.textContent).toBe(
    "Thanks for asking! The next batch starts Monday.",
  );
});

it("manages an app in a sheet: its connections, disconnect on a second press, and its settings", async () => {
  await act(async () => root.render(<ConnectedApps />));
  await flush();
  await act(async () => button(card("whatsapp"), "Manage")!.click());
  let sheet = host.querySelector("dialog")!;
  expect(
    sheet.querySelector('[data-testid="integrations-part"]')?.textContent,
  ).toBe("whatsapp");
  await act(async () =>
    sheet.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click(),
  );
  // The kit sheet slides away, then closes.
  await act(async () => new Promise((resolve) => setTimeout(resolve, 700)));
  expect(host.querySelector("dialog")?.open ?? false).toBe(false);
  await act(async () => button(card("meta_leads"), "Manage")!.click());
  await flush();
  sheet = host.querySelector("dialog")!;
  // Lead ads are a guided setup; its Pages come from the health read when
  // /meta/status can't be read. Pages, forms and older leads are managed in
  // one place, Leads setup → Sources (owner, 2 Nov 2026): the sheet sends
  // there, and switches nothing itself.
  expect(sheet.textContent).toContain("1 Page bringing leads");
  expect(sheet.querySelector('a[href="/settings/sources"]')).not.toBeNull();
  expect(
    sheet.querySelector('a[href="/organisation?tab=leads&part=sources"]')
      ?.textContent,
  ).toBe("Open Leads setup → Sources");
  expect(sheet.textContent).not.toContain("Switch off");
  expect(calls.some((call) => call.key.startsWith("POST"))).toBe(false);
});

const PENDING = {
  state: "pending",
  since: "2026-10-19",
  worksNow:
    "Until Meta approves Sales Xray, only people added to our Meta app as testers can connect a Page, and only test leads come through.",
  after: "Once Meta approves it, any business can connect its own Pages here.",
};
const AD_LEADS_WAIT = {
  short: "Meta approval pending: test leads only for now",
  reason:
    "Meta is still reviewing Sales Xray (sent 19 Oct). Until it approves, only test leads come through, not leads from your ads.",
  fix: "Bring your ad leads in now: add a Website form in Leads.",
  page: "/leads?tab=sources",
  action: "Add a Website form",
};

it("sets lead ads up step by step, with no Meta approval box (owner #254)", async () => {
  routes["GET /v1/lead-desk/integrations/health"] = () =>
    Response.json({
      ...HEALTH,
      apps: [
        {
          ...HEALTH.apps[0],
          state: "not_connected",
          connections: [],
          lastEvent: null,
          tests: [],
          review: PENDING,
          blockers: [AD_LEADS_WAIT],
        },
      ],
    });
  routes["GET /v1/lead-desk/meta/status"] = () =>
    Response.json({ configured: true, pages: [] });
  await act(async () => root.render(<ConnectedApps />));
  await flush();
  expect(card("meta_leads").textContent).toContain(
    "Meta approval pending: test leads only for now",
  );
  // Set up opens the steps first; the trip to Facebook waits for step 1.
  await act(async () => button(card("meta_leads"), "Set up")!.click());
  await flush();
  expect(seen.trips).toEqual([]);
  const sheet = host.querySelector("dialog")!;
  // "Remove this no need now" (owner #254, 10 Dec 2026): even when an older
  // server still sends the review, the sheet shows no approval box.
  expect(sheet.querySelector('[aria-label="Meta approval"]')).toBeNull();
  expect(sheet.textContent).not.toContain("Waiting for Meta’s approval");
  expect(sheet.textContent).not.toContain("Approved by Meta");
  // Connect, the Pages that bring leads (in Leads setup → Sources), and the
  // test lead last and optional; older leads only when asked, there.
  const steps = [...sheet.querySelectorAll("ol > li")];
  expect(steps.map((step) => step.getAttribute("data-state"))).toEqual([
    "now",
    "later",
    "later",
  ]);
  await act(async () => button(sheet, "Connect Facebook")!.click());
  expect(seen.trips).toEqual(["/v1/lead-desk/meta/connect"]);
});

it("lists only the Pages that are on here in the test lead's Page picker, the first one picked", async () => {
  // Owner #254 (10 Dec 2026): the picker listed 6 Pages, other businesses'
  // among them, while 1 was on.
  const ready = (id: string, label: string) => ({
    id,
    label,
    state: "ready",
    disconnect: {
      method: "POST",
      path: `/v1/lead-desk/meta/pages/${id}/disconnect`,
    },
  });
  routes["GET /v1/lead-desk/integrations/health"] = () =>
    Response.json({
      ...HEALTH,
      apps: [
        {
          ...HEALTH.apps[0],
          words: "2 Pages connected.",
          connections: [
            ready("111", "Brightline Coaching"),
            { id: "222", label: "Other Business Page", state: "off" },
            ready("333", "Brightline Pune"),
          ],
        },
      ],
    });
  routes["GET /v1/lead-desk/meta/pages/111/forms"] = () =>
    Response.json({ forms: [] });
  await act(async () => root.render(<ConnectedApps />));
  await flush();
  await act(async () =>
    button(card("meta_leads"), "Send a test lead")!.click(),
  );
  await flush();
  const sheet = host.querySelector("dialog")!;
  const picker = sheet.querySelector<HTMLButtonElement>(
    'button[aria-haspopup="listbox"]',
  )!;
  expect(picker.getAttribute("data-value")).toBe("111");
  await act(async () => picker.click());
  await flush();
  const options = [
    ...sheet.querySelectorAll<HTMLElement>('[role="option"]'),
  ].map((option) => option.getAttribute("data-key"));
  expect(options).toEqual(["111", "333"]);
  expect(sheet.textContent).not.toContain("Other Business Page");
});

it("tells members who connects apps instead of an error", async () => {
  routes["GET /v1/lead-desk/integrations/health"] = () =>
    Response.json({ detail: "Owners and admins only." }, { status: 403 });
  await act(async () => root.render(<ConnectedApps />));
  await flush();
  expect(host.textContent).toContain("Owners and admins connect apps");
  expect(seen.notices).toEqual([]);
});

it("says so in a corner card when the apps can't be checked, and tries again", async () => {
  routes["GET /v1/lead-desk/integrations/health"] = () =>
    Response.json({ detail: "Down for a moment." }, { status: 503 });
  await act(async () => root.render(<ConnectedApps />));
  await flush();
  expect(seen.notices).toEqual([
    expect.objectContaining({
      tone: "error",
      title: "Connected apps didn’t load",
    }),
  ]);
  expect(host.textContent).toContain("Your apps couldn’t be checked.");
  routes["GET /v1/lead-desk/integrations/health"] = () => Response.json(HEALTH);
  await act(async () => button(host, "Try again")!.click());
  await flush();
  expect(host.querySelectorAll("article").length).toBeGreaterThan(0);
});

it("reads only known apps and follows only the back end's own routes", () => {
  const parsed = parseHealth({
    apps: [
      {
        app: "meta_leads",
        state: "weird",
        connect: { method: "GET", path: "https://evil.example/connect" },
        connections: [
          {
            id: "1",
            label: "Page",
            disconnect: { method: "POST", path: "/v1/lead-desk/../me" },
            fix: { method: "GET", path: "https://evil.example/settings" },
          },
          {
            id: "2",
            label: "Asha · Redmi 13 5G",
            fix: { method: "GET", path: "/settings/selling" },
          },
        ],
      },
      { app: "nope" },
    ],
  });
  expect(parsed?.apps).toHaveLength(1);
  expect(parsed?.apps[0]).toMatchObject({ state: "problem", connect: null });
  expect(parsed?.apps[0].connections[0].disconnect).toBeNull();
  // "How to fix" opens a page of this app only (phone personas ph1-23).
  expect(parsed?.apps[0].connections[0].fix).toBeNull();
  expect(parsed?.apps[0].connections[1].fix).toBe("/settings/selling");
  expect(parsed?.apps[0].blockers).toEqual([]);
  expect(parseHealth({ apps: "x" })).toBeNull();
});

it("keeps only whole reasons, and links a fix only to this app's own pages", () => {
  const [app] = parseHealth({
    apps: [
      {
        app: "meta_leads",
        state: "not_connected",
        blockers: [
          { ...AD_LEADS_WAIT, page: "https://evil.example/leads" },
          { short: "Half a reason", reason: "No fix given." },
          { ...AD_LEADS_WAIT, action: null },
          "nope",
        ],
      },
    ],
  })!.apps;
  expect(app.blockers).toHaveLength(2);
  expect(app.blockers.map((item) => [item.page, item.action])).toEqual([
    [null, null],
    [null, null],
  ]);
});

it("says in the sheet why messages don't work for everyone yet, and what to do", async () => {
  routes["GET /v1/lead-desk/integrations/health"] = () =>
    Response.json({
      ...HEALTH,
      apps: [
        {
          ...HEALTH.apps[1],
          state: "not_connected",
          connections: [],
          lastError: null,
          tests: [],
          blockers: [
            {
              short: "Meta approval pending: our testers only for now",
              reason:
                "Meta hasn't approved Sales Xray for messages yet. Until it does, only people on our Meta app can connect.",
              fix: "To try it now, ask us to add you to our Meta app.",
              page: null,
              action: null,
            },
          ],
        },
      ],
    });
  await act(async () => root.render(<ConnectedApps />));
  await flush();
  const whatsapp = card("whatsapp");
  expect(whatsapp.textContent).toContain(
    "Meta approval pending: our testers only for now",
  );
  // The card keeps one quiet line; the reason and the fix are in the sheet.
  expect(whatsapp.textContent).not.toContain("ask us to add you");
  await act(async () => button(whatsapp, "Connect")!.click());
  expect(seen.trips).toEqual(["/v1/lead-desk/whatsapp/start"]);
});

it("lists each reason with its fix in the manage sheet", async () => {
  routes["GET /v1/lead-desk/integrations/health"] = () =>
    Response.json({
      ...HEALTH,
      apps: [
        {
          ...HEALTH.apps[1],
          blockers: [
            {
              short: "No Instagram account on your Pages",
              reason:
                "None of your connected Pages has an Instagram professional account.",
              fix: "Link one to the Page in Meta Business Suite, then connect again.",
              page: "/leads?tab=sources",
              action: "Open lead sources",
            },
          ],
        },
      ],
    });
  await act(async () => root.render(<ConnectedApps />));
  await flush();
  await act(async () => button(card("whatsapp"), "Manage")!.click());
  const part = host.querySelector('[aria-label="Not working fully yet"]')!;
  expect(part.textContent).toContain("has an Instagram professional account");
  expect(part.textContent).toContain("Link one to the Page");
  expect(part.querySelector("a")?.getAttribute("href")).toBe(
    "/leads?tab=sources",
  );
});

it("leads an app that needs attention with Reconnect, the one filled button", async () => {
  await act(async () => root.render(<ConnectedApps />));
  await flush();
  const filled = [
    ...host.querySelectorAll<HTMLButtonElement>(
      'article button[data-variant="primary"]',
    ),
  ];
  expect(filled.map((item) => item.textContent)).toEqual(["Reconnect"]);
  expect(filled[0].closest("article")?.getAttribute("data-app")).toBe(
    "whatsapp",
  );
  await act(async () => filled[0].click());
  expect(seen.trips).toEqual(["/v1/lead-desk/whatsapp/start"]);
  // Connect elsewhere is tinted, not filled.
  expect(
    button(card("google_ads"), "Connect")?.getAttribute("data-variant"),
  ).toBe("secondary");
});

it("says what connecting gives instead of sending people to Settings, and names the workspace", async () => {
  await act(async () => root.render(<ConnectedApps />));
  await flush();
  expect(card("google_ads").textContent).toContain(
    "Leads from your Google Ads lead forms.",
  );
  expect(card("google_ads").textContent).not.toContain("Not connected.");
  expect(host.textContent).not.toMatch(/in Settings\./);
  expect(host.querySelector("h2")?.textContent).toBe("Brightline Sandbox");
  await act(async () =>
    button(card("whatsapp"), "Send a test message")!.click(),
  );
  expect(host.querySelector("dialog")?.textContent).toContain(
    "Runs in Brightline Sandbox",
  );
});

// Owner bugs #43 and #45 (27 Oct 2026): the status sentence became chips that
// count the apps and filter the cards; the filter lives in the address.
it("filters the cards with the summary's status chips, kept in the address", async () => {
  await act(async () => root.render(<ConnectedApps />));
  await flush();
  const chip = (label: string) =>
    [
      ...host.querySelectorAll<HTMLButtonElement>(
        '[aria-label="Show apps"] button',
      ),
    ].find((item) => item.textContent?.endsWith(label))!;
  expect(host.querySelector("h2 + p")?.textContent).toMatch(
    /^6 apps · checked /,
  );
  await act(async () => chip("To fix").click());
  expect(
    [...host.querySelectorAll("article")].map((item) => item.dataset.app),
  ).toEqual(["whatsapp"]);
  expect(chip("To fix").getAttribute("aria-pressed")).toBe("true");
  expect(new URLSearchParams(window.location.search).get("show")).toBe("fix");
  expect(host.textContent).toContain("Showing 1 of 6 apps");
  // The same chip again, or Show all, clears it.
  await act(async () => chip("To fix").click());
  expect(new URLSearchParams(window.location.search).get("show")).toBeNull();
  await act(async () => chip("Connected").click());
  expect(
    [...host.querySelectorAll("article")].map((item) => item.dataset.app),
  ).toEqual(["meta_leads", "phone_calls", "ai_replies"]);
  await act(async () => button(host, "Show all 6 apps")!.click());
  expect(host.querySelectorAll("article").length).toBeGreaterThan(3);
  expect(new URLSearchParams(window.location.search).get("show")).toBeNull();
});

// Owner bug #45: one card shape; the whole card opens it, and a passed test
// says so on its button.
it("opens an app from anywhere on its card, and marks a passed test", async () => {
  routes["POST /v1/lead-desk/integrations/phone_calls/test"] = () =>
    Response.json({
      testId: null,
      app: "phone_calls",
      status: "passed",
      words: "Phones fine.",
      steps: [],
    });
  await act(async () => root.render(<ConnectedApps />));
  await flush();
  // The card's own tap target comes last, under its buttons.
  const open = [
    ...card("phone_calls").querySelectorAll<HTMLButtonElement>("button"),
  ].at(-1)!;
  expect(open.textContent).toBe("Manage Phone call logging (Sales Xray app)");
  await act(async () =>
    button(card("phone_calls"), "Check the phones")!.click(),
  );
  await flush();
  expect(card("phone_calls").hasAttribute("data-passed")).toBe(true);
  expect(
    button(card("phone_calls"), "Check the phones")!.querySelector("svg"),
  ).not.toBeNull();
  await act(async () => open.click());
  expect(host.querySelector("dialog")).not.toBeNull();
});

it("keeps one result at a time, shown once", async () => {
  routes["POST /v1/lead-desk/integrations/phone_calls/test"] = () =>
    Response.json({
      testId: null,
      app: "phone_calls",
      status: "passed",
      words: "Phones fine.",
    });
  routes["POST /v1/lead-desk/integrations/whatsapp/test"] = () =>
    Response.json({
      testId: null,
      app: "whatsapp",
      status: "failed",
      words: "Meta refused.",
    });
  await act(async () => root.render(<ConnectedApps />));
  await flush();
  await act(async () =>
    button(card("phone_calls"), "Check the phones")!.click(),
  );
  await flush();
  expect(card("phone_calls").querySelector('[role="status"]')).not.toBeNull();
  // A test in a sheet shows there only, and the older card result goes.
  await act(async () =>
    button(card("whatsapp"), "Send a test message")!.click(),
  );
  const sheet = host.querySelector("dialog")!;
  const input = sheet.querySelector<HTMLInputElement>('input[type="tel"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, "+91 90000 11111");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button(sheet, "Send a test message")!.click());
  await flush();
  expect(host.querySelectorAll('[data-status="failed"]')).toHaveLength(1);
  expect(card("phone_calls").querySelector('[role="status"]')).toBeNull();
  expect(card("whatsapp").querySelector('[role="status"]')).toBeNull();
  // Closed: the result is in its card, once.
  await act(async () =>
    sheet.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click(),
  );
  await act(async () => new Promise((resolve) => setTimeout(resolve, 700)));
  expect(host.querySelectorAll('[data-status="failed"]')).toHaveLength(1);
  expect(
    card("whatsapp").querySelector('[data-status="failed"]'),
  ).not.toBeNull();
});

it("says once how a connect went on the way back, then drops the query", async () => {
  window.history.replaceState(
    null,
    "",
    "/settings/apps?connected=whatsapp&x=1",
  );
  await act(async () => root.render(<ConnectedApps />));
  await flush();
  expect(seen.notices).toEqual([
    expect.objectContaining({
      tone: "success",
      title: "WhatsApp is connected",
    }),
  ]);
  expect(window.location.search).toBe("?x=1");
  window.history.replaceState(null, "", "/");
});

it("remembers which card a connect started from, for an error that names no app", async () => {
  await act(async () => root.render(<ConnectedApps />));
  await flush();
  await act(async () => button(card("google_ads"), "Connect")!.click());
  expect(window.sessionStorage.getItem("sx.appConnect")).toBe("google_ads");
  expect(
    appReturnNotice("?connect_error=no_accounts", "google_ads"),
  ).toMatchObject({
    tone: "error",
    title: "Couldn’t connect Google Ads",
    message:
      "No accounts were shared. Connect again and choose the accounts to use.",
  });
  expect(
    appReturnNotice("?connect_error=cancelled", "messenger"),
  ).toMatchObject({
    tone: "info",
    title: "Messenger wasn’t connected",
  });
  expect(appReturnNotice("?connect_error=weird", null)).toMatchObject({
    title: "Couldn’t connect the app",
    message: "Try again in a moment.",
  });
  expect(appReturnNotice("", null)).toBeNull();
  window.sessionStorage.clear();
});

it("says why an app isn't switched on here, and offers Ask us", async () => {
  // Phone personas ph1-55 (1 Nov 2026): "Not available here", no reason, no next step.
  routes["GET /v1/lead-desk/integrations/health"] = () =>
    Response.json({
      ...HEALTH,
      apps: HEALTH.apps.map((app) =>
        app.app === "google_ads"
          ? {
              ...app,
              state: "not_set_up",
              configured: false,
              connect: null,
              words:
                "Google Ads lead forms aren't switched on in Sales X-Ray yet. Ask us, and we'll turn them on for you.",
            }
          : app,
      ),
    });
  await act(async () => root.render(<ConnectedApps />));
  await flush();
  const google = card("google_ads");
  expect(google.textContent).toContain("Not switched on");
  expect(google.textContent).toContain(
    "Google Ads lead forms aren't switched on in Sales X-Ray yet.",
  );
  const ask = [...google.querySelectorAll("a")].find(
    (link) => link.textContent === "Ask us",
  );
  expect(ask?.getAttribute("href")).toBe(
    "mailto:support@authorityclosers.com?subject=Please%20switch%20on%20Google%20Ads%20lead%20forms",
  );
  expect(button(google, "Connect")).toBeUndefined();
});

it("opens lead stages on their own page, and follows only this app's pages", async () => {
  await act(async () => root.render(<ConnectedApps />));
  await flush();
  const link = card("lead_stages").querySelector("a")!;
  expect(link.getAttribute("href")).toBe("/leads?tab=stages");
  expect(link.textContent).toBe("Set up");
  expect(link.getAttribute("data-variant")).toBe("tinted");
  expect(card("lead_stages").textContent).toContain(
    "Tell Meta and Google which leads became customers",
  );
  // Set up on its own page: not set up, never "Not connected" like an app (ph1-55).
  expect(card("lead_stages").textContent).toContain("Not set up");
  expect(card("lead_stages").textContent).not.toContain("Not connected");
  expect(button(card("lead_stages"), "Connect")).toBeUndefined();
  for (const page of [
    "https://elsewhere.example/x",
    "//elsewhere.example",
    "/a/../b",
    7,
  ])
    expect(
      parseHealth({ apps: [{ app: "lead_stages", state: "ready", page }] })
        ?.apps[0].page,
    ).toBeNull();
});

it("finishes a WhatsApp connect the phone app brings back here, and says how it went", async () => {
  const verifier = "v".repeat(43);
  window.localStorage.setItem(
    "sx.appConnect",
    JSON.stringify({ provider: "whatsapp", verifier, at: Date.now() }),
  );
  window.history.replaceState(
    null,
    "",
    `/settings/apps#connect=whatsapp&handoff=${"h".repeat(40)}`,
  );
  routes["POST /v1/lead-desk/whatsapp/app-complete"] = () =>
    Response.json({ result: "connected" });
  await act(async () => root.render(<ConnectedApps />));
  await flush();
  expect(
    calls.find(
      (call) => call.key === "POST /v1/lead-desk/whatsapp/app-complete",
    )?.body,
  ).toEqual({ handoff: "h".repeat(40), verifier });
  expect(seen.notices.map((notice) => notice.title)).toContain(
    "WhatsApp is connected",
  );
  expect(window.location.hash).toBe("");
});

it("says a Messenger connect stopped in the phone's browser wasn't made", async () => {
  window.history.replaceState(
    null,
    "",
    "/settings/apps#connect=messaging&result=cancelled",
  );
  await act(async () => root.render(<ConnectedApps />));
  await flush();
  expect(seen.notices.map((notice) => notice.title)).toContain(
    "Messenger wasn’t connected",
  );
  expect(outcomeSearch("whatsapp", { result: "nonumbers" })).toBe(
    "?connect_error=no_numbers",
  );
  expect(outcomeSearch("messenger", { result: "<odd>" })).toBe(
    "?connect_error=failed",
  );
});

// IA-fix (11 Dec 2026): a new admin's rage clicks (9 Dec) landed on these
// cards' words. Every card on the page opens on any click on its own area,
// to the same place as its main link or button; its other buttons stay theirs.
it("opens a sign-in card from anywhere on it, to its own Manage or Connect", async () => {
  await act(async () => root.render(<ConnectedApps />));
  await flush();
  for (const kind of ["google", "facebook"]) {
    const signIn = card(`sign-in-${kind}`);
    const link = signIn.querySelector<HTMLAnchorElement>("a[href]")!;
    // One link on the card, the one keyboards and screen readers reach.
    expect(signIn.querySelectorAll("a, button")).toHaveLength(1);
    const opened: string[] = [];
    link.addEventListener("click", (event) => {
      event.preventDefault();
      opened.push(link.getAttribute("href")!);
    });
    for (const part of [
      signIn.querySelector("h3")!,
      signIn.querySelector("p")!,
      signIn,
    ])
      await act(async () => (part as HTMLElement).click());
    expect(opened).toEqual([
      "/settings/security",
      "/settings/security",
      "/settings/security",
    ]);
    // Its own link opens once, not twice.
    opened.length = 0;
    await act(async () => link.click());
    expect(opened).toEqual(["/settings/security"]);
  }
});

it("opens an app card from its edges too, and leaves its own buttons theirs", async () => {
  routes["POST /v1/lead-desk/integrations/phone_calls/test"] = () =>
    Response.json({
      testId: null,
      app: "phone_calls",
      status: "passed",
      words: "Phones fine.",
      steps: [],
    });
  await act(async () => root.render(<ConnectedApps />));
  await flush();
  // Its test button runs the test; the sheet stays shut.
  await act(async () =>
    button(card("phone_calls"), "Check the phones")!.click(),
  );
  await flush();
  expect(calls.some((call) => call.key.endsWith("/phone_calls/test"))).toBe(
    true,
  );
  expect(host.querySelector("dialog")).toBeNull();
  // A click on the card itself (its padding, past the cover's grid area)
  // opens it as the cover does.
  await act(async () => card("phone_calls").click());
  expect(host.querySelector("dialog")).not.toBeNull();
  // A card set up on its own page goes there, as its cover link does.
  const stages = card("lead_stages");
  const cover = stages.querySelector<HTMLAnchorElement>("a[data-card-main]")!;
  expect(cover.getAttribute("href")).toBe("/leads?tab=stages");
  const opened: string[] = [];
  cover.addEventListener("click", (event) => {
    event.preventDefault();
    opened.push(cover.getAttribute("href")!);
  });
  await act(async () => stages.click());
  expect(opened).toEqual(["/leads?tab=stages"]);
  // Its Set up link is its own (the same page), never a second click.
  const setUp = [...stages.querySelectorAll<HTMLAnchorElement>("a")].find(
    (item) => item.textContent === "Set up",
  )!;
  setUp.addEventListener("click", (event) => event.preventDefault());
  opened.length = 0;
  await act(async () => setUp.click());
  expect(opened).toEqual([]);
});
