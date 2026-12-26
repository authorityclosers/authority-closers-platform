import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { leadsLine, problemFix, runLine } from "./meta-accounts";
import { OrganisationSources } from "./sources";
const { address, push } = vi.hoisted(() => ({
  address: { search: "" },
  push: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(address.search),
  useRouter: () => ({ push }),
}));
vi.mock("../../leads/app-connect", () => ({ useAppConnect: () => () => {} }));
vi.mock("./microphone", () => ({ MicrophoneAccess: () => null }));
vi.mock("../../notice-center", () => ({ notify: vi.fn() }));
(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// Owner, 2 Nov 2026: Facebook & Instagram by the account that shared each Page,
// the Pages bringing leads first, a wrong account disconnected and old Pages
// removed, older leads only when asked. Made-up accounts and Pages only.
let host: HTMLDivElement, root: Root;
const calls: { path: string; body: Record<string, unknown> | null }[] = [];
let real = false;
const hourAgo = new Date(Date.now() - 2 * 3600_000).toISOString();
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  calls.length = 0;
  real = false;
  // Most of these are about one place: Facebook, opened by its address.
  address.search = "from=facebook";
  push.mockClear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const path = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      calls.push({ path, body });
      if (path.endsWith("/status"))
        return Response.json({
          configured: true,
          pages: [
            {
              pageId: "p1",
              name: "Sample One",
              account: {
                id: "77",
                name: "Mira Fictional",
                connectedAt: "2026-10-12T05:00:00Z",
              },
              active: true,
              received: 2,
              lastReceivedAt: hourAgo,
              realLeads: real,
              forms: ["one"],
              formsCovered: [{ id: "one", name: "New form", status: "ACTIVE" }],
              formsOnPage: [
                { id: "old", name: "Cached form", status: "ACTIVE" },
              ],
            },
            {
              pageId: "p2",
              name: "Old Brand Page",
              account: { id: "77", name: "Mira Fictional" },
              active: false,
              received: 0,
              formsOnPage: [{ id: "x", name: "Form", status: "ARCHIVED" }],
            },
            {
              pageId: "p3",
              name: "Sample Three",
              account: { id: "88", name: "Tali Example" },
              active: false,
              received: 0,
              removed: true,
            },
          ],
        });
      if (path.endsWith("/p1/forms"))
        return Response.json([
          { id: "one", name: "New form", status: "ACTIVE" },
          { id: "two", name: "Second form", status: "ACTIVE" },
          { id: "archived", name: "Earlier campaign", status: "ARCHIVED" },
        ]);
      if (path.endsWith("/v1/lead-desk/team"))
        return Response.json({
          reps: [
            { person_id: "s1", name: "Asha Seller", available: true },
            { person_id: "o1", name: "Owner Person", available: false },
          ],
        });
      if (path.endsWith("/p1/older"))
        return Response.json({
          until: "2026-11-02T05:00:00Z",
          counts: [
            { days: 7, leads: 2 },
            { days: 30, leads: 9 },
            { days: 90, leads: 40 },
          ],
          capped: false,
        });
      return Response.json({ pages: [] });
    }),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    for (let i = 0; i < 12; i++) await Promise.resolve();
  });
}
async function render() {
  await act(async () => {
    root.render(<OrganisationSources />);
  });
  await settle();
}
async function tap(text: string, within: ParentNode = host) {
  const button = [...within.querySelectorAll("button")].find(
    (item) => item.textContent?.trim() === text,
  );
  expect(button, text).toBeDefined();
  await act(async () => button!.click());
  await settle();
}
const account = (name: string) =>
  host.querySelector(`section[aria-label="Facebook account ${name}"]`)!;

it("says what is connected and working, by account, without saving on load", async () => {
  await render();
  expect(host.textContent).toContain(
    "2 Facebook accounts · 1 Page bringing leads · last lead 2 h ago",
  );
  const mira = account("Mira Fictional");
  expect(mira.textContent).toContain("Connected");
  expect(mira.textContent).toContain("Sample One");
  expect(mira.textContent).toContain(
    "On · 1 form · last lead 2 h ago · 2 leads",
  );
  // Fresh forms from Meta, active ones; archived behind their fold.
  expect(mira.textContent).toContain("Second form");
  expect(mira.textContent).not.toContain("Cached form");
  // Archived forms are behind "Only active forms", not a fold.
  expect(mira.textContent).not.toContain("Earlier campaign");
  expect(mira.textContent).toContain("Only active forms");
  expect(mira.textContent).toContain("Other Pages from this account (1)");
  expect(account("Tali Example").textContent).toContain("Removed Pages (1)");
  expect(calls.every((call) => call.body === null)).toBe(true);
  // No real form has sent a lead yet: said plainly.
  expect(host.textContent).toContain(
    "Only Meta test leads so far: no real form has sent a lead yet",
  );
});

it("drops the test-leads line once a real form has sent a lead", async () => {
  real = true;
  await render();
  expect(host.textContent).not.toContain("Only Meta test leads");
});

it("asks before disconnecting an account, naming what stops", async () => {
  await render();
  const mira = account("Mira Fictional");
  await tap("Disconnect", mira);
  expect(calls.some((call) => call.path.includes("/disconnect"))).toBe(false);
  expect(mira.textContent).toContain(
    "Disconnect Mira Fictional? 2 Pages and 1 form stop bringing leads. Leads already here stay.",
  );
  await tap("Keep", mira);
  expect(calls.some((call) => call.path.includes("/disconnect"))).toBe(false);
  await tap("Disconnect", mira);
  await tap("Disconnect", mira.querySelector('[role="alertdialog"]')!);
  expect(
    calls.find((call) => call.path.endsWith("/accounts/77/disconnect"))?.body,
  ).toEqual({});
});

it("turns another Page on, removes one and puts one back", async () => {
  await render();
  const mira = account("Mira Fictional");
  await tap("Turn on", mira);
  expect(calls.find((call) => call.path.endsWith("/pages/p2"))?.body).toEqual({
    forms: "all",
  });
  await tap("Remove", mira);
  expect(calls.some((call) => call.path.endsWith("/pages/p2/remove"))).toBe(
    true,
  );
  await tap("Put back", account("Tali Example"));
  expect(calls.some((call) => call.path.endsWith("/pages/p3/restore"))).toBe(
    true,
  );
});

it("counts older leads first and brings in only the days picked", async () => {
  await render();
  const mira = account("Mira Fictional");
  await tap("Bring in older leads", mira);
  expect(calls.some((call) => call.path.endsWith("/pages/p1/older"))).toBe(
    true,
  );
  expect(mira.textContent).toContain("Last 7 days · 2 leads");
  expect(mira.textContent).toContain("Last 90 days · 40 leads");
  const radios = mira.querySelectorAll<HTMLInputElement>('input[type="radio"]');
  await act(async () => radios[1].click());
  await tap("Bring in 9 leads", mira);
  expect(
    calls.find((call) => call.path.endsWith("/pages/p1/backfill"))?.body,
  ).toEqual({ days: 30 });
});

it("keeps every form with one switch", async () => {
  await render();
  const mira = account("Mira Fictional");
  const all = mira.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  expect(all.checked).toBe(false);
  await act(async () => all.click());
  await settle();
  expect(calls.find((call) => call.path.endsWith("/pages/p1"))?.body).toEqual({
    forms: "all",
  });
});

const formBox = (within: ParentNode, name: string) =>
  [...within.querySelectorAll("label")]
    .find((label) => label.querySelector("strong")?.textContent === name)!
    .querySelector<HTMLInputElement>('input[type="checkbox"]')!;
const buttonIn = (within: ParentNode, text: string) =>
  [...within.querySelectorAll("button")].find(
    (item) => item.textContent?.trim() === text,
  )!;
const saves = () =>
  calls.filter((call) => call.path.endsWith("/pages/p1") && call.body !== null);

it("picks forms in a draft and saves them once", async () => {
  await render();
  const mira = account("Mira Fictional");
  expect(mira.textContent).toContain("1 of 3 selected");
  // Archived forms are hidden to begin with; "Select all" is for the rest.
  expect(mira.textContent).not.toContain("Earlier campaign");
  calls.length = 0;
  // The last form can be unpicked in the draft, but cannot be saved empty.
  await act(async () => formBox(mira, "New form").click());
  expect(mira.textContent).toContain("0 of 3 selected");
  expect(mira.textContent).toContain("at least one form");
  expect(buttonIn(mira, "Save 0 forms").disabled).toBe(true);
  expect(saves()).toEqual([]);
  // Several can be on (ux-audit): nothing is sent until Save.
  await act(async () => formBox(mira, "Second form").click());
  await act(async () => formBox(mira, "New form").click());
  expect(saves()).toEqual([]);
  expect(mira.textContent).toContain("2 of 3 selected");
  await act(async () => buttonIn(mira, "Save 2 forms").click());
  await settle();
  expect(saves().map((call) => call.body)).toEqual([{ forms: ["two", "one"] }]);
});

it("searches, selects all, deselects all and undoes", async () => {
  await render();
  const mira = account("Mira Fictional");
  const search = mira.querySelector<HTMLInputElement>('input[type="search"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(search, "second");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(mira.textContent).toContain("1 shown");
  expect(mira.textContent).not.toContain("New form");
  await act(async () => buttonIn(mira, "Select all 1 shown").click());
  expect(mira.textContent).toContain("2 of 3 selected");
  await act(async () => buttonIn(mira, "Deselect all 1 shown").click());
  expect(mira.textContent).toContain("1 of 3 selected");
  expect(mira.textContent).not.toContain("Save 1 form");
  // Search cleared: Select all takes the two active forms, not the archived one.
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(search, "");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => buttonIn(mira, "Select all 2 shown").click());
  expect(mira.textContent).toContain("2 of 3 selected");
  expect(mira.textContent).toContain("Save 2 forms");
  await act(async () => buttonIn(mira, "Undo").click());
  expect(mira.textContent).toContain("1 of 3 selected");
  expect(saves()).toEqual([]);
});

it("saves all of hundreds of forms, not a hundred", async () => {
  const hundreds = Array.from({ length: 300 }, (_, index) => ({
    // The Page's saved form is among them.
    id: index === 0 ? "one" : `f${index}`,
    name: `Fictional form ${index}`,
    status: "ACTIVE",
  }));
  const before = fetch;
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) =>
    String(input).endsWith("/p1/forms")
      ? Response.json(hundreds)
      : before(input, init),
  );
  await render();
  const mira = account("Mira Fictional");
  expect(mira.textContent).toContain("1 of 300 selected");
  await act(async () => buttonIn(mira, "Select all").click());
  expect(mira.textContent).toContain("300 of 300 selected");
  await act(async () => buttonIn(mira, "Save 300 forms").click());
  await settle();
  const [sent] = saves();
  expect((sent.body as { forms: string[] }).forms).toHaveLength(300);
});

it("adds Pages within each account and another account at the end", async () => {
  await render();
  const links = [...host.querySelectorAll("a")].map((link) => [
    link.textContent,
    link.getAttribute("href"),
  ]);
  expect(links).toEqual(
    expect.arrayContaining([
      ["Add Pages", "/v1/lead-desk/meta/connect-sources"],
      [
        "Connect another Facebook account",
        "/v1/lead-desk/meta/connect-another",
      ],
    ]),
  );
  expect(
    account("Mira Fictional").querySelector(
      'a[href="/v1/lead-desk/meta/connect-sources"]',
    ),
  ).not.toBeNull();
});

// Orchestrator, 2 Nov 2026 (the live run on dev): with none new, the line says
// how many were already here, never "0 older leads brought in · on Cold".
it("says what a run of older leads brought, or that they were already here", () => {
  const done = { state: "done" as const, seen: 2 };
  expect(runLine({ ...done, created: 0, known: 2 })).toBe(
    "2 older leads already here",
  );
  expect(runLine({ ...done, created: 0, linked: 1 })).toBe(
    "1 older lead already here",
  );
  expect(runLine({ ...done, created: 0 })).toBe("No older leads in those days");
  expect(runLine({ ...done, created: 9, known: 2 })).toBe(
    "9 older leads brought in · on Cold",
  );
  expect(runLine({ state: "running", created: 3, seen: 5 })).toBe(
    "Bringing in older leads… 3 so far",
  );
});

// Owner, 2 Nov 2026: leads go to sellers, never to owners; a Page asks "Who gets
// these leads?" with three answers.
it("says who gets a Page's new leads, and changes it to one seller", async () => {
  await render();
  const mira = account("Mira Fictional");
  expect(mira.textContent).toContain("New leads: shared between your sellers");
  await tap("Change", mira);
  const choice = mira.querySelector("fieldset")!;
  expect(choice.textContent).toContain("Who gets these leads?");
  const radio = (words: string) =>
    [...choice.querySelectorAll("label")]
      .find((label) => label.textContent === words)!
      .querySelector<HTMLInputElement>('input[type="radio"]')!;
  await act(async () => radio("One seller").click());
  // Sellers only: the owner, who doesn't take new leads, isn't offered.
  expect(choice.textContent).toContain("Asha Seller");
  expect(choice.textContent).not.toContain("Owner Person");
  // The sellers sit under "One seller", before the last answer (ux-audit, 2 Nov 2026).
  expect(
    [...choice.querySelectorAll(":scope > label, :scope > ul")].map((item) =>
      item.tagName === "UL" ? "sellers" : item.textContent,
    ),
  ).toEqual([
    "Share between my sellers",
    "One seller",
    "sellers",
    "Leave them for me to assign",
  ]);
  const save = [...choice.querySelectorAll("button")].find(
    (button) => button.textContent === "Save",
  )!;
  expect(save.disabled).toBe(true);
  await act(async () => radio("Asha Seller").click());
  await tap("Save", choice);
  expect(
    calls.find((call) => call.path.endsWith("/pages/p1/assign"))?.body,
  ).toEqual({ mode: "one", personId: "s1" });
});

const door = (name: string) =>
  [...host.querySelectorAll("button")].find(
    (item) => item.querySelector("b")?.textContent === name,
  )!;
const website = (over: object) => ({
  site_id: "w1",
  host: "fictional-homes.example.com",
  label: "",
  status: "active",
  platform: null,
  added: "seen",
  first_seen_at: hourAgo,
  last_seen_at: hourAgo,
  last_page: null,
  last_lead_at: null,
  test: false,
  views: 4,
  forms: 1,
  fills: 0,
  leads: 0,
  blocked: 0,
  rate: null,
  pages: [],
  ...over,
});
/** Every place answers; ``over`` changes one path's answer. */
const answers = (over: Record<string, unknown> = {}) =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const path = String(input);
      calls.push({
        path,
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      const found: Record<string, unknown> = {
        "/v1/lead-desk/meta/status": {
          configured: true,
          pages: [
            {
              pageId: "p1",
              name: "Sample One",
              active: true,
              received: 3,
              lastReceivedAt: hourAgo,
            },
          ],
        },
        "/v1/lead-desk/google/status": { configured: true, accounts: [] },
        "/v1/lead-desk/sources": { sources: [], meta: "ready" },
        "/v1/lead-desk/websites": {
          on: true,
          key: "sxw_FictionalFixtureKey",
          script_url: "https://example.com/sx.js",
          snippet: null,
          period_days: 30,
          sites: [],
          views: 0,
          leads: 0,
          rate: null,
          now: new Date().toISOString(),
        },
        ...over,
      };
      return path in found
        ? Response.json(found[path])
        : Response.json({}, { status: 404 });
    }),
  );

it("says how many places bring leads, and where the last one came from", async () => {
  address.search = "";
  const now = new Date();
  const recent = new Date(now.getTime() - 5 * 60_000).toISOString();
  answers({
    "/v1/lead-desk/websites": {
      on: true,
      key: "sxw_FictionalFixtureKey",
      script_url: "https://example.com/sx.js",
      snippet: null,
      period_days: 30,
      sites: [website({ last_lead_at: recent, leads: 2 })],
      views: 4,
      leads: 2,
      rate: null,
      now: now.toISOString(),
    },
    "/v1/lead-desk/sources": {
      meta: "ready",
      sources: [
        {
          source_id: "s1",
          kind: "sheet",
          label: "Google Sheet",
          active: true,
          received: 0,
          last_received_at: null,
          endpoint: null,
          sheet_url: null,
          token: null,
        },
      ],
    },
  });
  await render();
  expect(host.querySelector("h2")!.textContent).toBe(
    "Leads come in from 3 places",
  );
  expect(host.textContent).toContain(
    "The last one 5 min ago, from your website",
  );
  expect(door("Facebook & Instagram").textContent).toContain(
    "Last lead 2 h ago",
  );
  expect(door("Google Ads").textContent).toContain("Not connected");
  expect(door("Google Sheet").textContent).toContain("No new row yet");
  expect(host.textContent).toContain("fictional-homes.example.com");
});

it("asks where leads come from while nothing is connected", async () => {
  address.search = "";
  answers({
    "/v1/lead-desk/meta/status": { configured: true, pages: [] },
  });
  await render();
  expect(host.querySelector("h2")!.textContent).toBe(
    "Where do your leads come from?",
  );
});

it("says a stopped Page first, with the one step that brings it back", async () => {
  address.search = "";
  answers({
    "/v1/lead-desk/meta/status": {
      configured: true,
      pages: [
        {
          pageId: "p1",
          name: "Sample One",
          active: true,
          received: 3,
          problem: { kind: "token", text: "Signed out" },
        },
      ],
    },
  });
  await render();
  expect(host.textContent).toContain("New leads from Sample One have stopped.");
  const repair = host.querySelector<HTMLAnchorElement>(
    '[data-sx-feature="org_setup_sources_fix"]',
  )!;
  expect(repair.getAttribute("href")).toBe(
    "/v1/lead-desk/meta/connect-sources",
  );
});

// /settings/sources is this page: linking to it here would go nowhere.
it("opens each place's own controls with one tap, and asks Facebook once", async () => {
  address.search = "";
  answers();
  await render();
  expect(host.querySelector('a[href="/settings/sources"]')).toBeNull();
  await act(async () => door("Google Ads").click());
  await settle();
  expect(host.querySelector('[data-brand="google"]')).not.toBeNull();
  await act(async () => door("Your own app or CRM").click());
  await settle();
  expect(host.textContent).toContain("One address and one key.");
  expect(
    calls.filter((call) => call.path.endsWith("/meta/status")),
  ).toHaveLength(1);
  await act(async () => door("Upload a file").click());
  expect(push).toHaveBeenCalledWith("/leads?import=file");
});

it("does not send people to an unavailable Facebook connector", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ configured: false, pages: [] })),
  );
  await render();
  expect(
    host.querySelector('a[href="/v1/lead-desk/meta/connect-sources"]'),
  ).toBeNull();
  expect(host.textContent).toContain("not set up in this environment");
});

const onPhone = () =>
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));

it("shows a Page on a phone as rows that open under themselves, one at a time", async () => {
  onPhone();
  await render();
  const page = host.querySelector('[aria-label="Page Sample One"]')!;
  expect(page.textContent).toContain("Last lead 2 h ago · 2 leads");
  const rows = [...page.querySelectorAll("button[aria-expanded]")].map(
    (row) => row.textContent,
  );
  expect(rows).toEqual([
    "Forms1 of 3",
    "Who gets its leadsShared",
    "Older leadsBring in",
    "Remove this Page",
  ]);
  // Nothing is removed by opening the row: it asks first.
  await tap("Remove this Page");
  expect(calls.filter((call) => call.body)).toEqual([]);
  expect(page.textContent).toContain("Leads already here stay.");
  // The account's own rows come once, last.
  const own = host.querySelector('[aria-label="Facebook account"]')!;
  expect(
    [...own.querySelectorAll("a")].map((link) => link.textContent),
  ).toEqual(["Add Pages", "Connect another account"]);
});

it("says what stopped a Page and the one step that brings it back", () => {
  const page = { pageId: "p1", name: "Sample One", active: true };
  expect(leadsLine({ ...page } as never)).toBe("no lead yet");
  expect(problemFix({ ...page } as never)).toBeNull();
  for (const kind of ["token", "permission"])
    expect(
      problemFix({ ...page, problem: { kind, text: "x" } } as never),
    ).toMatchObject({
      words: "Sign in",
      href: "/v1/lead-desk/meta/connect-sources",
      signIn: true,
    });
  expect(
    problemFix({
      ...page,
      problem: { kind: "lead_access", text: "x" },
    } as never),
  ).toMatchObject({ words: "Allow", signIn: false });
  // Nothing to tap when only waiting helps: the words alone.
  expect(
    problemFix({ ...page, problem: { kind: "other", text: "x" } } as never),
  ).toBeNull();
});

it("offers to try again, and counts nothing, when a place could not be read", async () => {
  address.search = "";
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    }),
  );
  await render();
  expect(host.textContent).toContain("Some places didn't load");
  expect(host.textContent).not.toContain("Where do your leads come from?");
  answers({});
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>(
        '[data-sx-feature="org_setup_sources_read_again"]',
      )!
      .click(),
  );
  await settle();
  expect(host.textContent).not.toContain("Some places didn't load");
});
