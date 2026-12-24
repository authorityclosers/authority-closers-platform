import { act, Activity } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import { SideGlass } from "./growth-phone";
import {
  PerformanceView,
  flags,
  percent,
  sellerLine,
} from "./performance-view";
import type { Effort, SellerEffort, SideEffort } from "./performance-client";
import { exportCsv, sortSellers } from "./seller-table";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const side = (extra: Partial<SideEffort> = {}): SideEffort => ({
  attempted: 0,
  connected: 0,
  talk_seconds: 0,
  leads_attempted: 0,
  reached: 0,
  interested: 0,
  meetings: 0,
  won: 0,
  worked_interested: 0,
  backlog: 0,
  eligible: 0,
  first_call_minutes: null,
  late: 0,
  missed_calls: 0,
  not_called_back: 0,
  ...extra,
});

// Fictional sellers and numbers.
const inbound = side({
  attempted: 40,
  connected: 16,
  talk_seconds: 4800,
  leads_attempted: 30,
  reached: 14,
  interested: 5,
  meetings: 2,
  won: 1,
  worked_interested: 6,
  backlog: 3,
  eligible: 40,
  first_call_minutes: 7,
  late: 2,
  missed_calls: 3,
  not_called_back: 1,
});
const cold = side({
  attempted: 60,
  connected: 12,
  talk_seconds: 1800,
  leads_attempted: 55,
  reached: 11,
  interested: 2,
  worked_interested: 2,
  backlog: 900,
  eligible: 1000,
  late: 1,
});

const seller = (extra: Partial<SellerEffort> = {}): SellerEffort => ({
  person_id: "00000000-0000-4000-8000-000000000001",
  name: "Asha Fictional",
  inbound,
  cold,
  breaks: [
    {
      start: "2026-10-30T05:10:00Z",
      end: "2026-10-30T06:30:00Z",
      minutes: 80,
      planned: false,
      approximate: true,
    },
  ],
  unplanned_break_minutes: 135,
  first_call_at: "2026-10-30T04:35:00Z",
  last_call_at: "2026-10-30T12:10:00Z",
  tasks_late: 1,
  missing_recordings: 2,
  ...extra,
});

const effort = (team: boolean): Effort => ({
  days: 1,
  start: "2026-10-29T18:30:00Z",
  end: "2026-10-30T12:00:00Z",
  team,
  sellers: [seller()],
  inbound,
  cold,
  missing_recordings: 2,
});

// The New layout on a computer; off by default.
const desktopUi = vi.hoisted(() => ({ calm: false }));
vi.mock("../shell/calm/desktop-ui", async (original) => ({
  ...(await original<typeof import("../shell/calm/desktop-ui")>()),
  useDesktopUi: () => desktopUi.calm,
}));

let root: Root;
let host: HTMLDivElement;
let asked: string[];

function answer(value: Effort) {
  asked = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input) => {
      asked.push(String(input));
      // Nothing won yet: the revenue split stays out of the way.
      if (String(input).includes("/revenue/")) {
        return new Response("{}", { status: 404 });
      }
      if (String(input).includes("/activity?")) return noCalls();
      // The team's overdue leads, as Home counts them.
      if (String(input).includes("/leads?scope=team&due=late"))
        return new Response(JSON.stringify({ leads: [], total: 58 }));
      if (String(input).includes("/leads?scope=team&side=inbound&due=late"))
        return Response.json({ leads: [], total: 3 });
      // One new Inbound lead has no seller yet; one is late as well.
      if (String(input).includes("&stage=new"))
        return Response.json({
          leads: [],
          total: String(input).includes("side=cold") ? 900 : 4,
        });
      return new Response(JSON.stringify(value));
    }),
  );
}

/** The day's calls by hour: none yet. */
const noCalls = () =>
  new Response(
    JSON.stringify({ items: [], next_before: null, timezone: "Asia/Kolkata" }),
  );

async function mount(visual = false) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<PerformanceView visual={visual} />));
  await act(async () => Promise.resolve());
}

afterEach(async () => {
  desktopUi.calm = false;
  await act(async () => root?.unmount());
  host?.remove();
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
});

/** Each number's row, Inbound then Cold: "Connected" -> ["16 40%", "12 20%"]. */
function numbers(within: ParentNode = host) {
  const words = (cell: Element | null) =>
    cell?.textContent
      ?.replace(/^(Inbound|Cold) /, "")
      .replace(/\s+/g, " ")
      .trim();
  return Object.fromEntries(
    [...within.querySelectorAll("dl > div")].map((row) => [
      row.querySelector("dt")?.textContent,
      [
        words(row.querySelector('dd[data-side="inbound"]')),
        words(row.querySelector('dd[data-side="cold"]')),
      ],
    ]),
  );
}

async function show(value: Effort, past = false) {
  answer(value);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(<SideGlass effort={value} open past={past} />),
  );
  await act(async () => new Promise((done) => setTimeout(done, 0)));
}

it("keeps every number of the old tables, Inbound and Cold apart", async () => {
  await show(effort(true));
  expect(numbers()).toEqual({
    Connected: ["16 40%", "12 20%"],
    "Talk time": ["1 h 20 min", "30 min"],
    "Leads reached": ["14", "11"],
    "Leads called": ["30 75%", "55 6%"],
    Interested: ["5 20%", "2 4%"],
    Meetings: ["2", "0"],
    Won: ["1", "0"],
    "Missed calls": ["3", "0"],
    "Not called back": ["1", "0"],
    // A Cold list has no promised time, so its one late lead still counts.
    // Inbound's are their lists' own: a lead with no seller yet is in both.
    Overdue: ["3", "1"],
    "Still new": ["4", "900"],
  });
  // Each number that has a list opens it, on its own side.
  const open = [...host.querySelectorAll("dd a")].map((link) =>
    link.getAttribute("href"),
  );
  expect(open).toEqual(
    expect.arrayContaining([
      "/leads?tab=all&view=all&moved=interested&moved_from=2026-10-30&moved_to=2026-10-30",
      "/leads?tab=all&view=all&moved=won&moved_from=2026-10-30&moved_to=2026-10-30",
      "/leads?tab=all&stage=new&side=cold",
      "/leads?tab=all&due=late",
      "/leads?tab=all&due=late&side=cold",
    ]),
  );
  expect(percent(1, 0)).toBe("–");
  expect(sellerLine(seller())).toBe(
    "100 calls · 28% connected · 1 h 50 min talk",
  );
});

it("names what is still zero once, and leaves out how leads stand now on a past day", async () => {
  await show(
    {
      ...effort(true),
      inbound: { ...inbound, won: 0, missed_calls: 0 },
      cold,
    },
    true,
  );
  expect(Object.keys(numbers())).not.toContain("Won");
  expect(Object.keys(numbers())).not.toContain("Still new");
  expect(host.textContent).toContain("0 Won · Missed calls");
  expect(Object.keys(numbers())).not.toContain("Overdue");
});

it("flags only what needs the owner's eye", () => {
  expect(flags(seller())).toEqual([
    "2 leads late",
    "1 not called back",
    "1 task overdue",
    "2 calls without a recording",
  ]);
  const calm = side();
  expect(
    flags(
      seller({
        inbound: calm,
        cold: calm,
        tasks_late: 0,
        missing_recordings: 0,
      }),
    ),
  ).toEqual([]);
});

// 22 Dec 2026: the New layout's lists on a computer leave older leads out.
it("says one late number on a person's sheet in the New layout: their list's", async () => {
  desktopUi.calm = true;
  answer(effort(true));
  const others = fetch;
  let land = () => {};
  const read = new Promise<void>((done) => (land = done));
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input) => {
      if (!String(input).includes("&owner=")) return others(input);
      await read;
      return Response.json({ leads: [], total: 1 });
    }),
  );
  await mount();
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>(
        'table[aria-label="Each seller"] tbody th button',
      )
      ?.click(),
  );
  const sheet = (part: string) =>
    document.querySelector(`dialog[open] details ${part}`)?.textContent;
  // On its way: its place is kept, and no larger number comes first.
  expect(sheet("summary li")).toBe("– leads late");
  expect(sheet('[data-need="late"]')).toBe("Overdue–");
  await act(async () => {
    land();
    await new Promise((done) => setTimeout(done, 0));
  });
  expect(sheet("summary li")).toBe("1 lead late");
  expect(sheet('[data-need="late"]')).toBe("Overdue1");
});

it("shows an owner Growth's pictures, every number, then each seller", async () => {
  answer(effort(true));
  await mount();
  expect(asked).toContain("/v1/lead-desk/performance/sellers?days=1");
  const titles = Array.from(host.querySelectorAll("h2"), (h) => h.textContent);
  expect(titles).toEqual(
    expect.arrayContaining([
      "Reach",
      "Team",
      "Inbound and Cold",
      "How sales are going",
      "Each seller",
    ]),
  );
  // Every number, two sides; the one table left is the sellers', to sort.
  expect(numbers()["Still new"]).toEqual(["4", "900"]);
  expect(host.querySelectorAll("table")).toHaveLength(1);
  // What needs someone opens the list it counts.
  expect(
    Array.from(host.querySelectorAll("[data-need]"), (link) => [
      link.getAttribute("data-need"),
      link.getAttribute("href"),
    ]),
  ).toEqual([
    ["late", "/leads?tab=all&due=late&side=all"],
    ["backlog", "/leads?tab=all&stage=new&side=all"],
    ["missed", "/analysis/calls?day=today&team=1&outcome=missed"],
    ["recordings", "/analysis/calls?day=today&team=1&outcome=no_recording"],
  ]);
  // Overdue is the number Home says, over the list Home opens.
  expect(host.querySelector('[data-need="late"]')?.textContent).toBe(
    "Overdue58",
  );
  // One row a seller (competitor teardown #18); a tap opens their card and day.
  const row = host.querySelector('table[aria-label="Each seller"] tbody tr');
  expect(row?.querySelector("th")?.textContent).toBe("Asha Fictional");
  await act(async () =>
    row?.querySelector<HTMLButtonElement>("th button")?.click(),
  );
  await act(async () => Promise.resolve());
  const card = document.querySelector<HTMLDetailsElement>(
    "dialog[open] details",
  );
  expect(card?.open).toBe(true);
  const summary = card?.querySelector("summary");
  expect(summary?.querySelector("strong")?.textContent).toBe("Asha Fictional");
  // The red flags come first.
  expect(
    Array.from(
      summary?.querySelectorAll("li") ?? [],
      (item) => item.textContent,
    ),
  ).toEqual([
    "2 leads late",
    "1 not called back",
    "1 task overdue",
    "2 calls without a recording",
  ]);
  // Their own numbers, every one, and the calls and leads they count.
  expect(numbers(card!)["Leads called"]).toEqual(["30 75%", "55 6%"]);
  expect(
    card?.querySelector('[data-need="missed"]')?.getAttribute("href"),
  ).toBe(
    "/analysis/calls?day=today&person=00000000-0000-4000-8000-000000000001&outcome=missed",
  );
  expect(card?.querySelector('[data-need="late"]')?.getAttribute("href")).toBe(
    "/leads?tab=all&due=late&seller=00000000-0000-4000-8000-000000000001&side=all",
  );
  // The same in every number, each lead type its own list: theirs, not the team's.
  expect(
    Array.from(
      card?.querySelectorAll('dd[data-side] a[href*="due=late"]') ?? [],
      (link) => [link.getAttribute("href"), link.textContent],
    ),
  ).toEqual([
    [
      "/leads?tab=all&due=late&seller=00000000-0000-4000-8000-000000000001",
      "2",
    ],
    [
      "/leads?tab=all&due=late&seller=00000000-0000-4000-8000-000000000001&side=cold",
      "1",
    ],
  ]);
  // Breaks: red unless set; ≈ next to a call from the app's Call button.
  const gap = card?.querySelector('[aria-label="3 longest breaks"] li');
  expect(gap?.hasAttribute("data-red")).toBe(true);
  expect(gap?.textContent).toContain("≈ 1 h 20 min");
  expect(card?.textContent?.replace(/\s+/g, " ")).toContain(
    "Today: first call 10:05 AM, last call ends 5:40 PM",
  );
  expect(card?.textContent).toContain(
    "Between calls, outside set breaks: 2 h 15 min",
  );
  expect(host.textContent).toContain("≈ Next to a call from the app");
});

it("opens a seller's day on Growth as tiles, with no table anywhere", async () => {
  // Owner, 10 Nov 2026: "In 2026 we don't work with tables"; the day's sheet
  // still had Work done and Missed as tables.
  answer(effort(true));
  await mount(true);
  expect(host.querySelector("table")).toBeNull();
  const row = host.querySelector<HTMLButtonElement>(
    '[aria-label="Each seller\'s calls"] button',
  );
  await act(async () => row?.click());
  await act(async () => Promise.resolve());
  const sheet = document.querySelector("dialog[open]");
  expect(sheet?.querySelector("table")).toBeNull();
  expect(
    sheet?.querySelector('[data-growth-view="tiles"] h2')?.textContent,
  ).toBe("Work done");
  // The breaks stay, as a list.
  expect(
    sheet?.querySelector('[aria-label="3 longest breaks"]'),
  ).not.toBeNull();
});

// Owner, live bench, 11 Dec 2026: Home is what to do now, Growth is how it's
// going; reach, Inbound against Cold and the period's outcomes moved here.
it("shows on Growth what left Home: from calls to meetings, Inbound and Cold, how sales go", async () => {
  answer(effort(true));
  await mount(true);
  await act(async () => Promise.resolve());
  const titles = Array.from(host.querySelectorAll("h2"), (h) => h.textContent);
  expect(titles).toEqual(
    expect.arrayContaining(["Inbound and Cold", "How sales are going"]),
  );
  expect(
    host.querySelectorAll('[aria-label="From calls to meetings"] strong'),
  ).toHaveLength(5);
  // One period switch on the page: the tiles' own stays hidden.
  expect(host.querySelectorAll('[aria-label="Period"]').length).toBe(0);
});

it.each([true, false])(
  "asks how the team's sales are going only for who sees the team (visual=%s)",
  async (visual) => {
    const sales = () =>
      asked.filter((path) => path.includes("/reports/performance"));
    answer(effort(false));
    await mount(visual);
    await act(async () => Promise.resolve());
    expect(host.textContent).toContain("Inbound and Cold");
    expect(host.textContent).not.toContain("How sales are going");
    expect(host.textContent).not.toContain("didn't load");
    expect(sales()).toEqual([]);
    await act(async () => root.unmount());
    host.remove();
    answer(effort(true));
    await mount(visual);
    await act(async () => Promise.resolve());
    expect(host.textContent).toContain("How sales are going");
    expect(sales().length).toBeGreaterThan(0);
  },
);

it("shows a seller only their own, and reads 7 days on request", async () => {
  answer(effort(false));
  await mount();
  expect(host.querySelector("table")).toBeNull();
  const titles = () =>
    Array.from(host.querySelectorAll("h2"), (h) => h.textContent);
  expect(titles()).toEqual(
    expect.arrayContaining(["Your work", "Inbound and Cold", "Breaks"]),
  );
  expect(titles()).not.toContain("Each seller");
  expect(host.querySelector('[aria-label="3 longest breaks"]')).not.toBeNull();
  expect(host.textContent).not.toContain("No tasks overdue");
  answer({ ...effort(false), days: 7 });
  const week = Array.from(host.querySelectorAll("button")).find(
    (button) => button.textContent === "7 days",
  );
  await act(async () => week?.click());
  await act(async () => Promise.resolve());
  expect(asked).toContain("/v1/lead-desk/performance/sellers?days=7");
  // The revenue split reads its own numbers for the same 7 days.
  expect(asked).toContain("/v1/lead-desk/revenue/breakdown?days=7");
  // Seven days of calls open as seven days of calls.
  expect(
    host.querySelector('a[href="/analysis/calls?day=week"]'),
  ).not.toBeNull();
});

it("opens a seller's sheet over the period on screen, with follow-ups and wins", async () => {
  answer({
    ...effort(true),
    days: 7,
    sellers: [seller({ follow_ups_done: 4, won_amount: 250000 })],
  });
  await mount();
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>(
        'table[aria-label="Each seller"] tbody th button',
      )
      ?.click(),
  );
  await act(async () => Promise.resolve());
  const card = document.querySelector("dialog[open] details");
  expect(card?.textContent).toContain("Follow-ups done4");
  expect(card?.textContent).toContain("Won₹2.5 L");
  // The seller's week, not today.
  expect(
    card
      ?.querySelector('[data-growth-view="tiles"] a[href*="connected"]')
      ?.getAttribute("href"),
  ).toBe(
    "/analysis/calls?day=week&person=00000000-0000-4000-8000-000000000001&outcome=connected",
  );
});

it("shows an open seller the numbers of the period named, and never opens one by itself", async () => {
  const of = (attempted: number) => ({
    ...effort(true),
    sellers: [seller({ inbound: side({ attempted }), cold: side() })],
  });
  let week: (reply: Response) => void = () => undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input) => {
      const path = String(input);
      if (path.includes("/revenue/"))
        return new Response("{}", { status: 404 });
      if (path.includes("/activity?")) return noCalls();
      if (path.includes("/leads?"))
        return new Response(JSON.stringify({ leads: [], total: 0 }));
      if (path.includes("days=7"))
        return new Promise<Response>((answered) => {
          week = answered;
        });
      return new Response(JSON.stringify(of(11)));
    }),
  );
  await mount();
  const press = (words: string) =>
    act(async () =>
      [...document.querySelectorAll("button")]
        .find((button) => button.textContent === words)
        ?.click(),
    );
  const open = () =>
    act(async () =>
      host
        .querySelector<HTMLButtonElement>(
          'table[aria-label="Each seller"] tbody th button',
        )
        ?.click(),
    );
  const sheet = () => document.querySelector("dialog[open]")?.textContent;
  // Opened over the old numbers, while the week's are on their way.
  await press("7 days");
  await open();
  expect(sheet()).toContain("11 calls");
  expect(sheet()).not.toContain("Last 7 days");
  await act(async () =>
    week(new Response(JSON.stringify({ ...of(77), days: 7 }))),
  );
  expect(sheet()).toContain("Last 7 days");
  expect(sheet()).toContain("77 calls");
  expect(sheet()).not.toContain("11 calls");
  // A read that fails takes the sheet with the page: Try again brings the
  // page back, and a seller only opens on a tap.
  await press("Today");
  await press("7 days");
  await open();
  expect(sheet()).toContain("Asha Fictional");
  await act(async () => week(new Response("{}", { status: 500 })));
  expect(host.textContent).toContain("didn't load");
  await press("Try again");
  await act(async () =>
    week(new Response(JSON.stringify({ ...of(77), days: 7 }))),
  );
  expect(host.textContent).not.toContain("didn't load");
  expect(sheet()).toBeUndefined();
});

it("keeps the numbers on screen when reading them again fails", async () => {
  // The Growth tab stays open behind the others and reads again on return.
  answer(effort(true));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const at = (mode: "visible" | "hidden") =>
    act(async () =>
      root.render(
        <Activity mode={mode}>
          <PerformanceView visual />
        </Activity>,
      ),
    );
  await at("visible");
  await act(async () => Promise.resolve());
  expect(
    host.querySelector('[aria-label="From calls to meetings"]'),
  ).not.toBeNull();
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async () => new Response("{}", { status: 500 })),
  );
  await at("hidden");
  await at("visible");
  await act(async () => Promise.resolve());
  await act(async () => Promise.resolve());
  expect(fetch).toHaveBeenCalled();
  expect(
    host.querySelector('[aria-label="From calls to meetings"]'),
  ).not.toBeNull();
  expect(host.textContent).not.toContain("didn't load");
});

it("keeps the period shown when it is tapped again, never a skeleton", async () => {
  // Redmi QA on the owner's production build, 13 Nov 2026: tapping Today on
  // Growth, which opens on Today, left its skeleton up for good.
  answer(effort(false));
  await mount();
  const reads = asked.length;
  const today = Array.from(host.querySelectorAll("button")).find(
    (button) => button.textContent === "Today",
  );
  await act(async () => today?.click());
  await act(async () => Promise.resolve());
  expect(host.querySelector("[data-loading]")).toBeNull();
  expect(host.querySelector('[data-growth-view="tiles"]')).not.toBeNull();
  expect(asked).toHaveLength(reads);
});

// Competitor teardown #18 (1 Nov 2026): a column's head sorts the sellers,
// Export takes them as sorted, and Month reads this month so far.
it("sorts the sellers by a column, exports them, and reads the month", async () => {
  const two: Effort = {
    ...effort(true),
    sellers: [
      seller({
        person_id: "00000000-0000-4000-8000-0000000000a1",
        name: "Asha Fictional",
        follow_ups_done: 4,
        won_amount: 250000,
      }),
      seller({
        person_id: "00000000-0000-4000-8000-0000000000b2",
        name: "Ravi Fictional",
        inbound: { ...inbound, attempted: 90 },
        follow_ups_done: 9,
        won_amount: 0,
      }),
    ],
  };
  answer(two);
  await mount();
  const names = () =>
    Array.from(
      host.querySelectorAll('table[aria-label="Each seller"] tbody th'),
      (cell) => cell.textContent,
    );
  const head = (label: string) =>
    Array.from(
      host.querySelectorAll<HTMLButtonElement>(
        'table[aria-label="Each seller"] thead button',
      ),
    ).find((button) => button.textContent?.startsWith(label));
  // By name until a column is picked: never a ranking by default.
  expect(names()).toEqual(["Asha Fictional", "Ravi Fictional"]);
  await act(async () => head("Tried")?.click());
  expect(names()).toEqual(["Ravi Fictional", "Asha Fictional"]);
  await act(async () => head("Wins ₹")?.click());
  expect(names()).toEqual(["Asha Fictional", "Ravi Fictional"]);
  expect(
    host.querySelector(
      'table[aria-label="Each seller"] tbody tr td:nth-of-type(5)',
    )?.textContent,
  ).toBe("₹2.5 L");
  const csv = exportCsv(sortSellers(two.sellers, "won", true)).split("\n");
  expect(csv[0]).toBe(
    "Seller,Tried,Connected,Talk time (min),Follow-ups done,Wins (₹),Longest break (min),Calls without a recording today",
  );
  expect(csv[1].startsWith("Asha Fictional,100,28,110,4,250000,80,2")).toBe(
    true,
  );
  const month = Array.from(host.querySelectorAll("button")).find(
    (button) => button.textContent === "Month",
  );
  await act(async () => month?.click());
  await act(async () => Promise.resolve());
  expect(asked).toContain(
    "/v1/lead-desk/performance/sellers?days=30&month=true",
  );
});

it("exports a seller name that looks like a formula as text (B30)", () => {
  const names = exportCsv([
    seller({ name: '=HYPERLINK("https://x.test","go")' }),
    seller({ name: "@SUM(A1)" }),
    seller({ name: " +91 98" }),
    seller({ name: "-Ravi" }),
    seller({ name: "Asha, Fictional" }),
    seller({ name: "Ravi Fictional" }),
  ])
    .split("\n")
    .slice(1);
  expect(names).toHaveLength(6);
  expect(names[0].startsWith(`"'=HYPERLINK(""https://x.test"",""go"")",`)).toBe(
    true,
  );
  expect(names[1].startsWith("'@SUM(A1),")).toBe(true);
  expect(names[2].startsWith("' +91 98,")).toBe(true);
  expect(names[3].startsWith("'-Ravi,")).toBe(true);
  expect(names[4].startsWith('"Asha, Fictional",')).toBe(true);
  expect(names[5].startsWith("Ravi Fictional,")).toBe(true);
});

it("rates connections over the calls whose outcome the phone told us", async () => {
  // Owner and Dipak, 2 Nov 2026: 35 of 36 dials the phone never matched.
  await show({
    ...effort(true),
    inbound: { ...inbound, attempted: 36, connected: 1, unknown: 35 },
  });
  expect(numbers()["Connected"]).toEqual(["1 100%", "12 20%"]);
  expect(numbers()["Unknown outcomes"]).toEqual(["35", "0"]);
});

it("says so with Try again when its read fails, never that there is nothing", async () => {
  // The orchestrator, 3 Nov 2026 (the test robot's 192398ee): a failed load shows its
  // error with Retry, never an empty state.
  let fail = true;
  asked = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input) => {
      asked.push(String(input));
      if (String(input).includes("/revenue/"))
        return new Response("{}", { status: 404 });
      if (String(input).includes("/activity?")) return noCalls();
      if (fail) return new Response("{}", { status: 500 });
      return new Response(JSON.stringify(effort(false)));
    }),
  );
  await mount();
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(
    "Growth didn't load. Try again",
  );
  expect(host.textContent).not.toMatch(/No calls/);
  fail = false;
  const again = Array.from(host.querySelectorAll("button")).find(
    (button) => button.textContent === "Try again",
  );
  await act(async () => again?.click());
  await act(async () => Promise.resolve());
  await act(async () => Promise.resolve());
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.querySelector('[data-growth-view="tiles"]')).not.toBeNull();
  expect(
    asked.filter((url) => url.includes("/performance/sellers")),
  ).toHaveLength(2);
});
