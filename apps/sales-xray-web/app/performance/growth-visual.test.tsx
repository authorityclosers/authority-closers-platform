import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  busiest,
  DayRhythm,
  daySlots,
  GROWTH_VIEWS,
  hourSlots,
  needHref,
  PulseTiles,
  SellerRows,
  sellerEffort,
  SpeedTile,
  tileLinks,
} from "./growth-visual";
import type { Effort, SellerEffort, SideEffort } from "./performance-client";

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: ReactNode;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
// The New layout on a computer; off by default.
const desktopUi = vi.hoisted(() => ({ calm: false }));
vi.mock("../shell/calm/desktop-ui", async (original) => ({
  ...(await original<typeof import("../shell/calm/desktop-ui")>()),
  useDesktopUi: () => desktopUi.calm,
}));
vi.mock("../leads/leads-client", async (original) => ({
  ...(await original<typeof import("../leads/leads-client")>()),
  readDayCalls: vi.fn(),
}));
import { readDayCalls } from "../leads/leads-client";

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  desktopUi.calm = false;
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const side = (values: Partial<SideEffort> = {}): SideEffort => ({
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
  ...values,
});
const seller = (
  id: string,
  name: string,
  inbound: Partial<SideEffort>,
  cold: Partial<SideEffort> = {},
): SellerEffort => ({
  person_id: id,
  name,
  inbound: side(inbound),
  cold: side(cold),
  breaks: [],
  unplanned_break_minutes: 0,
  first_call_at: null,
  last_call_at: null,
  tasks_late: 0,
  missing_recordings: 0,
});
// Fictional team, real shapes.
const effort: Effort = {
  days: 1,
  start: "2026-11-10",
  end: "2026-11-10",
  team: true,
  sellers: [
    seller("p-2", "rohan deshmukh", {
      attempted: 20,
      connected: 5,
      talk_seconds: 1800,
    }),
    seller(
      "p-1",
      "Priya Kulkarni",
      { attempted: 30, connected: 12, talk_seconds: 3600 },
      { attempted: 22, connected: 6 },
    ),
  ],
  inbound: side({
    attempted: 86,
    connected: 41,
    talk_seconds: 11520,
    interested: 9,
    leads_attempted: 70,
    reached: 30,
    meetings: 1,
    late: 55,
    backlog: 127,
    first_call_minutes: 12,
  }),
  cold: side({
    attempted: 142,
    connected: 37,
    talk_seconds: 7500,
    interested: 6,
    leads_attempted: 120,
    reached: 25,
    backlog: 900,
    missed_calls: 3,
  }),
  missing_recordings: 0,
};

it("shows the tiles first and the day rhythm after, in one list a choice can reorder", () => {
  expect(GROWTH_VIEWS).toEqual(["tiles", "rhythm"]);
});

it("draws G1's four tiles from the real totals, with no table", async () => {
  const opened = vi.fn();
  // The team's overdue leads, as Home counts them, both lead types.
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) =>
      // Still new is the day's own number: it leaves test leads out, and no
      // list is read for it (All Leads shows them; owner, 17 Nov 2026).
      Response.json({ leads: [], total: input.includes("stage=new") ? 1 : 61 }),
    ),
  );
  act(() => root.render(<PulseTiles effort={effort} onOpen={opened} />));
  // On its way: no smaller number first.
  expect(host.querySelector('[data-need="late"] b')?.textContent).toBe("–");
  expect(host.querySelector('[data-need="backlog"] b')?.textContent).toBe(
    "1,027",
  );
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(host.querySelector("table")).toBeNull();
  const tiles = [
    ...host.querySelectorAll(
      '[data-growth-view="tiles"] > div:first-of-type > a',
    ),
  ];
  // One total a tile, no Inbound | Cold split (owner, 10 Nov 2026).
  expect(tiles.map((tile) => tile.textContent)).toEqual([
    "Attempted228190leads called",
    "Connected7834%55 reached",
    "Talk time5 h 17 min4 mina call",
    "Interested151meeting",
  ]);
  // Each tile opens its list (orchestrator, 13 Nov 2026: "clickable must
  // look clickable"): today's team calls, the connected ones, those whose
  // talk adds up, the leads at Interested.
  expect(tiles.map((tile) => tile.getAttribute("href"))).toEqual([
    "/analysis/calls?day=today&team=1",
    "/analysis/calls?day=today&team=1&outcome=connected",
    "/analysis/calls?day=today&team=1&outcome=connected",
    "/leads?tab=all&stage=interested&side=inbound",
  ]);
  // Every tile has its right half (owner, 13 Nov 2026: "symmetric").
  expect(tiles.every((tile) => tile.querySelector("[class*=side]"))).toBe(true);
  expect(
    host.querySelector('[data-growth-view="tiles"]')?.textContent,
  ).not.toMatch(/Inbound|Cold/);
  // Only what is above zero needs attention, and each opens its own list.
  const needs = [...host.querySelectorAll("[data-need]")];
  expect(needs.map((row) => row.textContent)).toEqual([
    "Overdue61",
    "Still new1,027",
    "Missed calls3",
  ]);
  expect(needs.map((row) => row.getAttribute("href"))).toEqual([
    "/leads?tab=all&due=late&side=all",
    "/leads?tab=all&stage=new&side=all",
    "/analysis/calls?day=today&team=1&outcome=missed",
  ]);
  // Sellers by calls, names with capitals; a tap opens their day.
  const rows = [
    ...host.querySelectorAll('[aria-label="Each seller\'s calls"] button'),
  ];
  expect(
    rows.map((row) => row.querySelector("span span")?.textContent),
  ).toEqual(["Priya Kulkarni", "Rohan Deshmukh"]);
  expect(rows[0].textContent).toContain("52 attempted · 18 connected");
  // Each bar is the seller's share of the team's calls, said in words too.
  expect(rows[0].textContent).toMatch(/\d+% of the team's calls$/);
  // Today on a computer it says how many of those calls have a recording.
  const line = (missing: number) =>
    renderToStaticMarkup(
      <SellerRows
        recorded
        sellers={[{ ...effort.sellers[0], missing_recordings: missing }]}
      />,
    );
  expect(line(3)).toMatch(/connected · \d+ recorded/);
  expect(line(3)).not.toContain("of the team");
  expect(line(9_999)).toContain("none recorded");
  // Who made the calls the tiles count (owner's review, 17 Nov 2026).
  expect(host.querySelector("[data-who-called]")?.textContent).toMatch(
    /^Called by Priya Kulkarni 52 · Rohan Deshmukh \d+$/,
  );
  act(() => (rows[1] as HTMLButtonElement).click());
  expect(opened).toHaveBeenCalledWith(effort.sellers[0]);
});

it("opens the calls each number counts, for the period on screen", () => {
  const week = tileLinks({ ...effort, days: 7 }, null);
  expect(week.attempted).toBe("/analysis/calls?day=week&team=1");
  expect(week.missed).toBe("/analysis/calls?day=week&team=1&outcome=missed");
  // A recording is looked for on the day itself.
  expect(week.recordings).toBe(
    "/analysis/calls?day=today&team=1&outcome=no_recording",
  );
  // One seller, from their sheet.
  const own = sellerEffort(effort.sellers[0]!, 7);
  expect(tileLinks(own, "p-2").connected).toBe(
    "/analysis/calls?day=week&person=p-2&outcome=connected",
  );
  // Days that are no month, and an older day: Calls has no such list, and
  // every call there is would be another number.
  expect(tileLinks({ ...effort, days: 22 }, null).attempted).toBeNull();
  const older = tileLinks(effort, null, "2026-11-02");
  for (const key of ["attempted", "connected", "talk", "missed"] as const)
    expect(older[key]).toBeNull();
  // A whole month opens that month's calls, a seller's from their sheet.
  const october = {
    start: "2026-10-01T00:00:00+05:30",
    end: "2026-11-01T00:00:00+05:30",
  };
  const month = tileLinks({ ...effort, ...october, days: 31 }, null);
  expect(month.attempted).toBe("/analysis/calls?day=2026-10&team=1");
  expect(month.connected).toBe(
    "/analysis/calls?day=2026-10&team=1&outcome=connected",
  );
  expect(month.missed).toBeNull();
  expect(
    tileLinks(
      sellerEffort(effort.sellers[0]!, 31, { ...effort, ...october }),
      "p-2",
    ).attempted,
  ).toBe("/analysis/calls?day=2026-10&person=p-2");
});

it("shows an older day's calls and a month's missed ones as numbers, not doors", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ leads: [], total: 0 })),
  );
  const tiles = () =>
    Array.from(
      host.querySelectorAll(
        '[data-growth-view="tiles"] > div:first-of-type > *',
      ),
      (tile) => tile.getAttribute("href"),
    );
  const missed = () => host.querySelector('[data-need="missed"]');
  await act(async () =>
    root.render(<PulseTiles effort={effort} day="2026-11-02" />),
  );
  // The leads moved to Interested have their list, whatever the day.
  expect(tiles()).toEqual([
    null,
    null,
    null,
    expect.stringMatching(/^\/leads/),
  ]);
  expect(host.textContent).toContain("Attempted228190leads called");
  expect(missed()?.textContent).toBe("Missed calls3");
  expect(missed()?.querySelector("a")).toBeNull();
  await act(async () => root.render(<PulseTiles effort={effort} />));
  expect(missed()?.getAttribute("href")).toContain("outcome=missed");
});

// 22 Dec 2026: a seller's "Overdue 5" opened every follow-up they have.
it("opens the late leads Overdue counts, whose they are and on their lead type", () => {
  // Your own: the late list, on the lead type the number counts.
  const own: Effort = {
    ...effort,
    team: false,
    sellers: [],
    inbound: side({ late: 5 }),
    cold: side({ backlog: 4 }),
  };
  expect(needHref("late", own)).toBe("/leads?tab=all&due=late&side=inbound");
  expect(needHref("late", { ...own, cold: side({ late: 2 }) })).toBe(
    "/leads?tab=all&due=late&side=all",
  );
  // One seller's, from their sheet.
  const theirs = sellerEffort(seller("p-3", "Asha Example", { late: 5 }));
  expect(needHref("late", theirs, { person: "p-3" })).toBe(
    "/leads?tab=all&due=late&seller=p-3&side=inbound",
  );
});

// 22 Dec 2026: the New layout's lists on a computer leave older leads out.
it("counts one person's Overdue as their New layout list does", async () => {
  desktopUi.calm = true;
  const asked: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      asked.push(String(input));
      return new Response(JSON.stringify({ leads: [], total: 2 }));
    }),
  );
  const theirs = sellerEffort(seller("p-3", "Asha Example", { late: 5 }));
  act(() => root.render(<PulseTiles effort={theirs} title="Work done" />));
  const need = () => host.querySelector('[data-need="late"]');
  expect(need()?.textContent).toBe("Overdue–");
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(asked).toEqual([
    "/v1/lead-desk/leads?scope=team&owner=p-3&side=inbound&due=late&view=to_call&fresh=1&offset=100000",
  ]);
  expect(need()?.textContent).toBe("Overdue2");
  expect(need()?.getAttribute("href")).toBe(
    "/leads?tab=all&due=late&seller=p-3&side=inbound",
  );
});

it("keeps the tiles whole with nothing yet: no dash, no squeezed total", () => {
  const none: Effort = {
    ...effort,
    team: false,
    sellers: [],
    inbound: side(),
    cold: side(),
  };
  act(() => root.render(<PulseTiles effort={none} />));
  const tiles = [
    ...host.querySelectorAll(
      '[data-growth-view="tiles"] > div:first-of-type > a',
    ),
  ];
  expect(tiles.map((tile) => tile.textContent)).toEqual([
    "Attempted00leads called",
    "Connected00%0 reached",
    "Talk time0 min0calls",
    "Interested00meetings",
  ]);
});

it("keeps speed to a new lead small, and says Not yet when there is none", () => {
  act(() => root.render(<SpeedTile effort={effort} />));
  expect(host.textContent).toBe(
    "Speed to new leadInbound, median to the first call12 min",
  );
  act(() =>
    root.render(
      <SpeedTile
        effort={{ ...effort, inbound: side({ first_call_minutes: null }) }}
      />,
    ),
  );
  // Words, never a lone dash (owner, 13 Nov 2026), in one slim row with a
  // quiet chip (owner, 15 Dec 2026).
  expect(host.querySelector("strong")).toBeNull();
  expect(host.querySelector("section")?.hasAttribute("data-empty")).toBe(true);
  expect(host.querySelector("section")?.textContent).toContain(
    "No first call yet",
  );
});

it("counts today's calls by India hour, centred on the day's calls", () => {
  const call = (at: string) => ({
    event_id: at,
    lead_id: "l",
    lead_name: "Fictional Lead",
    stage_label: null,
    event: { kind: "call", at },
  });
  const slots = hourSlots(
    [
      call("2026-11-10T05:40:00Z"), // 11:10 am in India
      call("2026-11-10T05:50:00Z"),
      call("2026-11-10T09:05:00Z"), // 2:35 pm
    ] as never,
    "Asia/Kolkata",
  );
  // 11 AM to 2 PM, padded to six hours: never half empty (owner, 13 Nov 2026).
  expect(slots.map((slot) => slot.short)).toEqual([
    "10 AM",
    "11 AM",
    "12 PM",
    "1 PM",
    "2 PM",
    "3 PM",
  ]);
  expect(slots.find((slot) => slot.label === "11 AM")?.calls).toBe(2);
  expect(slots.find((slot) => slot.label === "2 PM")?.calls).toBe(1);
  expect(busiest(slots)?.label).toBe("11 AM");
  // Before any call: 9 AM to 7 PM.
  const quiet = hourSlots([]);
  expect([quiet[0].short, quiet.at(-1)?.short]).toEqual(["9 AM", "7 PM"]);
  expect(busiest(quiet)).toBeNull();
  // A late call keeps six hours, inside the day.
  expect(
    hourSlots([call("2026-11-10T17:20:00Z")] as never, "Asia/Kolkata").map(
      (slot) => slot.short,
    ),
  ).toEqual(["6 PM", "7 PM", "8 PM", "9 PM", "10 PM", "11 PM"]);
});

it("adds the team's calls by day over the period's own days only", () => {
  // The summary's daily rows also carry the period before (seen on dev, 10
  // Nov 2026: 7 days drew from 28 Oct); a day with no calls is drawn as 0.
  const slots = daySlots(
    [
      {
        daily: [
          { day: "2026-11-01", calls: 9 },
          { day: "2026-11-08", calls: 4 },
          { day: "2026-11-10", calls: 1 },
        ],
      },
      { daily: [{ day: "2026-11-10", calls: 2 }] },
    ],
    "2026-11-08T00:00:00Z",
    "2026-11-10",
  );
  expect(slots.map((slot) => [slot.label, slot.calls])).toEqual([
    ["8 Nov", 4],
    ["9 Nov", 0],
    ["10 Nov", 3],
  ]);
});

it("folds sellers with no calls into one line", () => {
  const quiet = {
    ...effort,
    sellers: [...effort.sellers, seller("p-3", "Fictional Third", {})],
  };
  act(() => root.render(<PulseTiles effort={quiet} />));
  expect(
    host.querySelectorAll('[aria-label="Each seller\'s calls"] li'),
  ).toHaveLength(2);
  expect(host.textContent).toContain("1 more seller with no calls yet.");
});

it("names today's busiest hour on G4's fourth card, from the team's calls", async () => {
  vi.mocked(readDayCalls).mockResolvedValue({
    items: [
      {
        event_id: "e1",
        lead_id: "l1",
        lead_name: "Fictional Lead",
        stage_label: null,
        event: { kind: "call", at: "2026-11-10T05:40:00Z" },
      },
    ],
    next_before: null,
    counts: {},
    timezone: "Asia/Kolkata",
  } as never);
  await act(async () => root.render(<DayRhythm effort={effort} period="1" />));
  expect(readDayCalls).toHaveBeenCalledWith(
    "today",
    { person: null, team: true },
    null,
    expect.anything(),
  );
  expect(host.textContent).toContain("Busiest at 11 AM");
  // No repeat of the tiles' numbers (owner, 13 Nov 2026: "drop the repeats").
  expect(host.textContent).not.toMatch(/attempted|Connected|Talk time\d/);
  // Talk time by seller, longest first.
  expect(
    [...host.querySelectorAll('[aria-label="Talk time by seller"] li')].map(
      (row) => row.textContent,
    ),
  ).toEqual(["Priya Kulkarni1 h · 67%", "Rohan Deshmukh30 min · 33%"]);
  // Each bar is a share of the team's talk, never scaled to the top talker.
  expect(
    [
      ...host.querySelectorAll<HTMLElement>(
        '[aria-label="Talk time by seller"] li > span:last-child > span',
      ),
    ].map((bar) => Math.round(parseFloat(bar.style.width))),
  ).toEqual([67, 33]);
});

it("draws a seller's own Growth the same way, with no list of sellers", async () => {
  // Redmi QA on production (10 Nov 2026): a seller's Growth was still a table.
  const own = { ...effort, team: false, sellers: effort.sellers.slice(1) };
  act(() => root.render(<PulseTiles effort={own} />));
  expect(host.querySelector("h2")?.textContent).toBe("Your work");
  expect(host.textContent).not.toContain("Each seller");
  expect(host.querySelector("table")).toBeNull();
  vi.mocked(readDayCalls).mockResolvedValue({
    items: [],
    next_before: null,
    counts: {},
  } as never);
  await act(async () => root.render(<DayRhythm effort={own} period="1" />));
  expect(readDayCalls).toHaveBeenCalledWith(
    "today",
    { person: null, team: false },
    null,
    expect.anything(),
  );
  expect(host.querySelector('[aria-label="Talk time by seller"]')).toBeNull();
  // The seller's talk time is a tile; Day rhythm says only when calls happen.
  expect(host.textContent).not.toMatch(
    /Talk time|per connected call|attempted/,
  );
  expect(host.textContent).toContain("Calls by hour");
});

it("shows no Inbound | Cold split on Day rhythm either", async () => {
  // Owner, 10 Nov 2026, picking G1 + G4: "we don't have to focus on inbound
  // and cold leads" (Redmi QA, 13 Nov 2026: Day rhythm still split them).
  vi.mocked(readDayCalls).mockResolvedValue({
    items: [],
    next_before: null,
    counts: {},
  } as never);
  await act(async () => root.render(<DayRhythm effort={effort} period="1" />));
  expect(host.textContent).not.toMatch(/Inbound|Cold/);
  expect(host.querySelector("[data-side]")).toBeNull();
});
