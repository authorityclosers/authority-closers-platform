import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import {
  PerformanceView,
  flags,
  measures,
  missed,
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
      return new Response(JSON.stringify(value));
    }),
  );
}

async function mount(visual = false) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<PerformanceView visual={visual} />));
  await act(async () => Promise.resolve());
}

afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
  vi.unstubAllGlobals();
});

const table = (rows: { label: string; inbound: string; cold: string }[]) =>
  Object.fromEntries(
    rows.map((item) => [item.label, [item.inbound, item.cold]]),
  );

it("measures Inbound and Cold apart, as Dipak's table does", () => {
  const work = table(measures(inbound, cold));
  expect(work["Calls attempted"]).toEqual(["40", "60"]);
  expect(work["Connection rate"]).toEqual(["40%", "20%"]);
  expect(work["Talk time"]).toEqual(["1 h 20 min", "30 min"]);
  expect(work["Contact coverage"]).toEqual(["75%", "6%"]);
  expect(work["Worked → Interested"]).toEqual(["20%", "4%"]);
  // First-call speed is Inbound's: a Cold list's import time says nothing.
  expect(work["First call in"]).toEqual(["7 min", "Not measured"]);
  const gone = table(missed(inbound, cold));
  expect(gone["Late now (follow-up time passed)"]).toEqual(["2", "–"]);
  expect(gone["Missed calls"]).toEqual(["3", "0"]);
  expect(gone["Not called back"]).toEqual(["1", "0"]);
  expect(gone["Not called yet"]).toEqual(["3", "900"]);
  expect(percent(1, 0)).toBe("–");
  expect(sellerLine(seller())).toBe(
    "100 calls · 28% connected · 1 h 50 min talk",
  );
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

it("shows an owner the team and each seller, flags first", async () => {
  answer(effort(true));
  await mount();
  expect(asked).toEqual(["/v1/lead-desk/performance/sellers?days=1"]);
  const team = host.querySelector('[aria-labelledby="team-title"]');
  expect(
    Array.from(team?.querySelectorAll("table") ?? [], (item) =>
      item.getAttribute("aria-label"),
    ),
  ).toEqual([
    "The team's work, Inbound and Cold",
    "The team's missed work, Inbound and Cold",
  ]);
  expect(team?.textContent).toContain("2 calls without a recording today");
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
  // The red flags show before the card opens.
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
it("shows on Growth what left Home: reach, Inbound and Cold, how sales go", async () => {
  answer(effort(true));
  await mount(true);
  await act(async () => Promise.resolve());
  const titles = Array.from(host.querySelectorAll("h2"), (h) => h.textContent);
  expect(titles).toEqual(
    expect.arrayContaining([
      "Reach",
      "Inbound and Cold",
      "How sales are going",
    ]),
  );
  expect(
    Array.from(host.querySelectorAll("#reach-title + * [data-figure]"), (row) =>
      row.getAttribute("data-figure"),
    ),
  ).toEqual(["interested", "reached", "meetings", "coverage"]);
  expect(
    host.querySelector('[aria-label^="Connected: Inbound"]'),
  ).not.toBeNull();
  // One period switch on the page: the tiles' own stays hidden.
  expect(host.querySelectorAll('[aria-label="Period"]').length).toBe(0);
});

it("shows a seller only their own, and reads 7 days on request", async () => {
  answer(effort(false));
  await mount();
  expect(host.querySelector('[aria-labelledby="team-title"]')).toBeNull();
  const own = host.querySelector("details");
  expect(own?.open).toBe(true);
  expect(own?.querySelector("summary strong")?.textContent).toBe("You");
  // Five headline numbers, the rest one tap away, and no line repeating a
  // chip (simplify pass, owner approved 2 Nov 2026).
  expect(
    own?.querySelectorAll(
      'table[aria-label="Your work, Inbound and Cold"] tbody tr',
    ),
  ).toHaveLength(5);
  expect(
    Array.from(
      own?.querySelectorAll("summary") ?? [],
      (item) => item.textContent,
    ),
  ).toContain("More numbers");
  expect(own?.textContent).not.toContain("No tasks overdue");
  expect(own?.textContent).not.toContain("today has its recording");
  const week = Array.from(host.querySelectorAll("button")).find(
    (button) => button.textContent === "7 days",
  );
  await act(async () => week?.click());
  await act(async () => Promise.resolve());
  expect(asked).toContain("/v1/lead-desk/performance/sellers?days=7");
  // The revenue split reads its own numbers for the same 7 days.
  expect(asked).toContain("/v1/lead-desk/revenue/breakdown?days=7");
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
  expect(host.querySelector("details")?.open).toBe(true);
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

it("rates connections over the calls whose outcome the phone told us", () => {
  // Owner and Dipak, 2 Nov 2026: 35 of 36 dials the phone never matched.
  const work = table(
    measures({ ...inbound, attempted: 36, connected: 1, unknown: 35 }, cold),
  );
  expect(work["Connection rate"]).toEqual(["100%", "20%"]);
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
      if (fail) return new Response("{}", { status: 500 });
      return new Response(JSON.stringify(effort(false)));
    }),
  );
  await mount();
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(
    "Performance didn't load. Try again",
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
  expect(host.textContent).toContain("100 calls");
  expect(
    asked.filter((url) => url.includes("/performance/sellers")),
  ).toHaveLength(2);
});
