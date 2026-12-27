// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const here = vi.hoisted(() => ({
  role: "owner",
  search: "",
  notes: [] as { title: string; message?: string }[],
  replace: vi.fn(),
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a {...props} href={href}>
      {children}
    </a>
  ),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: here.replace }),
  usePathname: () => "/reports/campaigns",
  useSearchParams: () => new URLSearchParams(here.search),
}));
vi.mock("../acquisition-shell", () => ({
  AcquisitionShell: ({ children }: { children: React.ReactNode }) => (
    <main>{children}</main>
  ),
}));
vi.mock("../ui/sheet", () => ({
  Sheet: ({
    open,
    title,
    footer,
    children,
  }: {
    open: boolean;
    title: string;
    footer?: React.ReactNode;
    children: React.ReactNode;
  }) =>
    open ? (
      <section role="dialog" aria-label={title}>
        {children}
        {footer}
      </section>
    ) : null,
}));
vi.mock("../notice-center", () => ({
  notify: (note: { title: string; message?: string }) => here.notes.push(note),
}));
vi.mock("../workspace-access", () => ({
  useWorkspaceAccess: () => ({
    authenticated: true,
    status: "ready",
    context: { personId: "p", tenantId: "t", sessionId: "s" },
    workspaces: [{ tenant_id: "t", kind: "organisation", role: here.role }],
  }),
}));

import { CampaignsRoute } from "./campaigns-page";
import { TrackingRoute } from "./tracking-page";

const numbers = {
  leads: 0,
  good: 0,
  sales: 0,
  untouched: 0,
  perLead: null,
  perGood: null,
  perSale: null,
};
const board = (google: string) => ({
  days: 30,
  currency: "INR",
  advice: {
    kind: "early",
    stop: null,
    feed: null,
    leads: 20,
    good: 4,
    untouched: 0,
    needed: 6,
  },
  platforms: [
    {
      ...numbers,
      platform: "meta",
      state: "on",
      account: "A",
      spend: [{ currency: "INR", amount: 9000 }],
      readAt: null,
      problem: null,
      unnamed: 0,
      teaches: true,
      leads: 20,
      good: 4,
      perLead: 450,
      perGood: 2250,
    },
    {
      ...numbers,
      platform: "google",
      state: google,
      account: null,
      spend: [],
      readAt: null,
      problem: null,
      unnamed: 0,
      teaches: false,
    },
  ],
  campaigns: [
    {
      ...numbers,
      key: "meta:1",
      platform: "meta",
      name: "Two rooms",
      spend: { currency: "INR", amount: 9000 },
      leads: 20,
      good: 4,
      perLead: 450,
      perGood: 2250,
    },
  ],
});
const row = (key: string, name: string, extra = {}) => ({
  key,
  name,
  state: "working",
  words: `${name} is heard.`,
  lastAt: null,
  seenBy: null,
  fault: null,
  repair: null,
  test: null,
  tested: null,
  ...extra,
});
const tracking = {
  rows: [
    row("pixel", "Meta Pixel"),
    row("website", "Website", {
      test: {
        kind: "website",
        label: "Send a test",
        value: "site-1",
        note: "",
      },
    }),
    row("forms", "Lead forms"),
    row("conversions", "Conversions API", {
      tested: {
        at: new Date(Date.now() - 2 * 3_600_000).toISOString(),
        ok: true,
        words: "Meta took it.",
      },
      test: {
        kind: "conversions",
        label: "Send a test",
        value: null,
        note: "",
      },
    }),
    row("google", "Google Ads", {
      state: "fault",
      words: "Your stages wait here.",
      fault: "Accept the customer data terms.",
      lastAt: new Date(Date.now() - 3 * 3_600_000).toISOString(),
      seenBy: "Google",
      repair: {
        kind: "open",
        label: "Open Google Ads",
        href: "https://ads.google.com/aw/conversions",
        value: null,
      },
    }),
  ],
  pixel: "284619350772018",
  dataset: "284619350772018",
  datasetName: "Shop",
  sites: 1,
  metaConnected: false,
  checkedAt: null,
};

let root: Root;
let host: HTMLElement;
let asked: [string, string, unknown][];
let google: string;

beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  here.role = "owner";
  here.search = "";
  here.notes.length = 0;
  here.replace.mockClear();
  asked = [];
  google = "connect";
  vi.stubGlobal("fetch", async (input: string, init: RequestInit = {}) => {
    const path = String(input).replace("/v1/lead-desk", "");
    const method = init.method ?? "GET";
    asked.push([
      method,
      path,
      init.body ? JSON.parse(String(init.body)) : undefined,
    ]);
    const body = path.startsWith("/tracking/tests")
      ? { ok: true, waiting: false, words: "It is here.", testId: null }
      : path.startsWith("/tracking")
        ? tracking
        : path === "/google/status"
          ? {
              configured: true,
              accounts: [
                { customerId: "1112223333", name: "Shop", active: false },
              ],
            }
          : path.startsWith("/campaigns")
            ? board(google)
            : {};
    return new Response(JSON.stringify(body), { status: 200 });
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const show = async (page: React.ReactElement) => {
  await act(async () => root.render(page));
  await act(async () => new Promise((next) => setTimeout(next, 0)));
};
const press = async (label: string) => {
  const found = [...host.querySelectorAll<HTMLElement>("button, a")].filter(
    (item) => item.textContent?.trim() === label,
  );
  expect(found.length, label).toBeGreaterThan(0);
  await act(async () => found[0].click());
  await act(async () => new Promise((next) => setTimeout(next, 0)));
};

it("shows both platforms, one connected and one with its one button", async () => {
  await show(<CampaignsRoute />);
  expect(host.textContent).toContain("₹9,000 spent, 4 good leads.");
  expect(host.textContent).toContain("₹2,250 each");
  const connect = [...host.querySelectorAll("a")].filter(
    (link) => link.textContent === "Connect",
  );
  expect(connect.map((link) => link.getAttribute("href"))).toEqual([
    "/v1/lead-desk/google/connect-campaigns",
  ]);
});

it("goes back to the days on screen when the others don't load", async () => {
  await show(<CampaignsRoute />);
  const online = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    if (String(input).includes("days=7")) throw new TypeError("no net");
    return online(input, init);
  });
  await press("7 days");
  await act(async () => new Promise((next) => setTimeout(next, 0)));
  expect(here.notes).toMatchObject([{ title: "The other days didn't load" }]);
  const chosen = [...host.querySelectorAll("button")].find((item) =>
    ["aria-pressed", "aria-checked", "aria-selected"].some(
      (name) => item.getAttribute(name) === "true",
    ),
  );
  expect(chosen?.textContent).toBe("30 days");
  expect(host.querySelector("[data-old]")).toBeNull();
});

it("asks a salesperson's page for nothing", async () => {
  here.role = "member";
  await show(<CampaignsRoute />);
  expect(host.textContent).toContain("Your owner sees this page");
  expect(asked).toEqual([]);
  await show(<TrackingRoute />);
  expect(asked).toEqual([]);
});

it("connects Google with one account and the statement, never without it", async () => {
  here.search = "google=connected";
  google = "choose";
  await show(<CampaignsRoute />);
  // The address is said once: a reload doesn't open the sheet again.
  expect(here.replace).toHaveBeenCalledWith("/reports/campaigns", {
    scroll: false,
  });
  const start = () =>
    [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent === "Connect this account",
    )!;
  // The only account is picked already; the statement is not.
  expect(
    host.querySelector('[role="radio"]')?.getAttribute("aria-checked"),
  ).toBe("true");
  expect(start().disabled).toBe(true);
  await act(async () =>
    host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(),
  );
  expect(start().disabled).toBe(false);
  asked.length = 0;
  await press("Connect this account");
  expect(asked.slice(0, 3)).toEqual([
    ["POST", "/google/accounts/1112223333", undefined],
    [
      "PUT",
      "/journey/ads/google_ads",
      {
        destinationId: "1112223333",
        destinationName: "Shop",
        on: true,
        consent: true,
      },
    ],
    ["POST", "/campaigns/refresh?days=30", undefined],
  ]);
  expect(here.notes[0]?.title).toBe("Google Ads is connected");
});

it("keeps the days picked while Google connects", async () => {
  here.search = "google=connected";
  google = "choose";
  await show(<CampaignsRoute />);
  const online = globalThis.fetch;
  let answer = () => undefined as void;
  const slow = new Promise<void>((next) => (answer = next));
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const days = /days=(\d+)/.exec(String(input))?.[1];
    if (String(input).includes("/campaigns/refresh")) await slow;
    const reply = await online(input, init);
    return days
      ? Response.json({ ...(await reply.json()), days: Number(days) })
      : reply;
  });
  await act(async () =>
    host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(),
  );
  await press("Connect this account");
  await press("7 days");
  await act(async () => answer());
  await act(async () => new Promise((next) => setTimeout(next, 0)));
  expect(here.notes[0]?.title).toBe("Google Ads is connected");
  // Not dimmed: the numbers are those of the days chosen.
  expect(host.querySelector("[data-old]")).toBeNull();
});

it("says why Meta's sign-in didn't open in the app, on both pages", async () => {
  const online = globalThis.fetch;
  vi.stubGlobal("SXComputer", {});
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    if (String(input).includes("/meta/connect"))
      return Response.json({ detail: "Not here yet." }, { status: 409 });
    const reply = await online(input, init);
    const body = await reply.json();
    for (const item of body.platforms ?? [])
      if (item.platform === "meta") item.state = "connect";
    if (body.rows)
      body.rows = [
        row("pixel", "Meta Pixel", {
          state: "fault",
          fault: "Connect Meta.",
          repair: { kind: "meta", label: "Connect Meta", href: null },
        }),
      ];
    return Response.json(body);
  });
  await show(<CampaignsRoute />);
  await press("Connect");
  await vi.waitFor(() =>
    expect(here.notes).toMatchObject([
      { title: "Meta didn't finish connecting", message: "Not here yet." },
    ]),
  );
  here.notes.length = 0;
  await show(<TrackingRoute />);
  await press("Connect Meta");
  await vi.waitFor(() =>
    expect(here.notes).toMatchObject([{ message: "Not here yet." }]),
  );
});

it("says plainly when Google's sign-in had no Ads account", async () => {
  here.search = "google=noaccounts";
  await show(<CampaignsRoute />);
  expect(here.notes).toMatchObject([{ title: "No Google Ads account there" }]);
  expect(host.querySelector('[role="dialog"]')).toBeNull();
});

it("puts the fault first, with who heard what and its one repair", async () => {
  await show(<TrackingRoute />);
  expect(host.querySelector("h2")?.textContent).toBe("1 thing to put right");
  const first = host.querySelector("li")!;
  expect(first.textContent).toContain("Google Ads");
  expect(first.textContent).toContain("Last heard 3 h ago, by Google");
  expect(first.querySelector("a")?.getAttribute("href")).toBe(
    "https://ads.google.com/aw/conversions",
  );
  expect(host.textContent).toContain("Last test passed, 2 h ago");
});

it("sends one marked test to the website it is for", async () => {
  await show(<TrackingRoute />);
  asked.length = 0;
  await press("Send a test");
  expect(asked[0]).toEqual([
    "POST",
    "/tracking/tests/website",
    { siteId: "site-1" },
  ]);
  expect(here.notes).toMatchObject([{ title: "The test arrived" }]);
});

it("sends Meta nothing until its test code is there", async () => {
  await show(<TrackingRoute />);
  const row = [...host.querySelectorAll("li")].find((item) =>
    item.textContent?.includes("Conversions API"),
  )!;
  asked.length = 0;
  await act(async () => row.querySelector("button")!.click());
  expect(asked).toEqual([]);
  const sheet = host.querySelector('[role="dialog"]')!;
  const send = [...sheet.querySelectorAll("button")].at(-1)!;
  expect(send.disabled).toBe(true);
  const input = sheet.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, " TEST4821 ");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => send.click());
  await act(async () => new Promise((next) => setTimeout(next, 0)));
  expect(asked[0]).toEqual([
    "POST",
    "/tracking/tests/conversions",
    { code: "TEST4821" },
  ]);
});
