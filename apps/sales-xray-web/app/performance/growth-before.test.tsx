// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { indiaToday } from "../dashboard/home-day";
import { resetHomeReads, useHomeRead } from "../dashboard/home-load";
import { setKeptStoreForTests, type KeptStore } from "../shell/kept-data";
import { WorkspaceAccessContext } from "../workspace-access";
import { GrowthOutcomes } from "./growth-more";
import { MonthLeads } from "./growth-month-leads";
import { DayRhythm } from "./growth-visual";
import type { Effort, SideEffort } from "./performance-client";
import { PerformanceView } from "./performance-view";
import { RevenueSplit } from "./revenue-split";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// What Growth shows when a copy from an earlier visit is there and the new
// read fails: the numbers, from when they are, and Try again. Fictional.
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
const effort = (calls: number): Effort => ({
  days: 1,
  start: `${indiaToday()}T00:00:00+05:30`,
  end: `${indiaToday()}T23:00:00+05:30`,
  team: true,
  sellers: [],
  inbound: side({ attempted: calls, connected: 3, reached: 3 }),
  cold: side(),
  missing_recordings: 0,
});
const totals = (interested: number) => ({
  calls: 10,
  connected: 5,
  leads_called: 9,
  interested,
  won: 1,
  new_leads: 9,
  first_call_minutes: 7,
});
const sales = (interested: number) => ({
  days: 7,
  start: indiaToday(),
  end: indiaToday(),
  current: totals(interested),
  previous: totals(1),
  sellers: [],
  pipeline: {},
  daily: [],
});
const ASHA = {
  personId: "asha",
  sessionId: "s1",
  tenantId: "demo-homes",
  role: "member",
};
const none: KeptStore = {
  all: async () => [],
  put: async () => undefined,
  drop: async () => undefined,
  clear: async () => undefined,
};

let root: Root | null = null;
let host: HTMLDivElement;
/** Paths that fail now, and with what. */
let broken: { test: RegExp; status: number } | null;
let asked: string[];
let calls: number;
let interested: number;

beforeEach(() => {
  setKeptStoreForTests(none);
  resetHomeReads();
  broken = null;
  asked = [];
  calls = 40;
  interested = 6;
  window.history.replaceState(null, "", "/growth");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-22T18:40:00+05:30"));
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query,
    matches: query.includes("max-width"),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input) => {
      const path = String(input).replace("/v1/lead-desk", "");
      asked.push(path);
      if (broken?.test.test(path))
        return Response.json({}, { status: broken.status });
      if (path.startsWith("/performance/sellers"))
        return Response.json(effort(calls));
      if (path.startsWith("/performance/months"))
        return Response.json({ months: [] });
      if (path.startsWith("/reports/performance"))
        return Response.json(sales(interested));
      if (path.startsWith("/activity?"))
        return Response.json({
          items: [],
          next_before: null,
          timezone: "Asia/Kolkata",
        });
      if (path.startsWith("/activity/summary"))
        return Response.json({
          start: "2026-12-16",
          today: "2026-12-22",
          people: [{ daily: [{ day: "2026-12-21", calls: 9 }] }],
        });
      if (path.startsWith("/journey")) return Response.json({ stages: [] });
      if (path.startsWith("/leads"))
        return Response.json({
          leads: [],
          total: 9,
          stage_counts: {},
          step_counts: {},
        });
      if (path.startsWith("/revenue/breakdown"))
        return Response.json({
          days: 7,
          currency: "INR",
          won: 650000,
          deals: 4,
          amount_not_set: 0,
          by_seller: [],
          by_side: [
            { key: "inbound", label: "Inbound", won: 500000, deals: 3 },
            { key: "cold", label: "Cold", won: 150000, deals: 1 },
          ],
        });
      return Response.json({}, { status: 404 });
    }),
  );
});
afterEach(async () => {
  await close();
  setKeptStoreForTests(null);
  resetHomeReads();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

const settle = () =>
  act(async () => new Promise<void>((done) => setTimeout(done, 20)));
async function open(what: React.ReactNode) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <WorkspaceAccessContext.Provider
        value={{
          status: "ready",
          authenticated: true,
          context: ASHA,
          retry: () => undefined,
        }}
      >
        {what}
      </WorkspaceAccessContext.Provider>,
    ),
  );
  await settle();
}
async function close() {
  if (!root) return;
  await act(async () => root!.unmount());
  host.remove();
  root = null;
}
const again = () =>
  [...host.querySelectorAll("button")].filter(
    (item) => item.textContent?.trim() === "Try again",
  );

it("keeps the page's numbers when they can't be read again, says from when once, and reads all again on a tap", async () => {
  await open(<PerformanceView visual />);
  expect(host.textContent).toContain("40calls");
  await close();
  vi.setSystemTime(new Date("2026-12-22T19:30:00+05:30"));
  broken = { test: /./, status: 500 };
  await open(<PerformanceView visual />);
  expect(host.textContent).toContain("40calls");
  expect(host.textContent).toContain("The new numbers didn't load");
  expect(host.textContent).toContain(
    "What you see is from today, 6:40\u00a0pm.",
  );
  // The parts are as old: said once, one button.
  expect(host.querySelector("[data-from-before]")).toBeNull();
  expect(again()).toHaveLength(1);
  asked = [];
  calls = 44;
  broken = null;
  await act(async () => again()[0]!.click());
  await settle();
  expect(host.textContent).toContain("44calls");
  expect(host.textContent).not.toContain("didn't load");
  // Its parts were read again with it.
  for (const path of [
    "/performance/sellers",
    "/reports/performance",
    "/activity",
  ])
    expect(
      asked.some((one) => one.startsWith(path)),
      path,
    ).toBe(true);
});

it("says so again when the tap fails too, and never shows what is no longer theirs", async () => {
  await open(<PerformanceView visual />);
  await close();
  broken = { test: /./, status: 500 };
  await open(<PerformanceView visual />);
  await act(async () => again()[0]!.click());
  await settle();
  expect(host.textContent).toContain(
    "What you see is from today, 6:40\u00a0pm.",
  );
  expect(again()).toHaveLength(1);
  broken = { test: /./, status: 403 };
  await act(async () => again()[0]!.click());
  await settle();
  expect(host.textContent).not.toContain("40calls");
  expect(host.textContent).not.toContain("What you see is from");
});

it.each([
  [
    "hours",
    /^\/activity/,
    <DayRhythm key="a" period="7" effort={effort(40)} />,
    "9",
  ],
  [
    "sales",
    /^\/reports\/performance/,
    <GrowthOutcomes key="b" days={7} waves />,
    "6",
  ],
  [
    "leads",
    /^\/leads/,
    <MonthLeads key="c" month="2026-12" team={false} />,
    "9",
  ],
  ["money", /^\/revenue/, <RevenueSplit key="d" days={7} />, "6.5"],
] as const)(
  "keeps the %s on screen when only their read fails, with its own line",
  async (_, test, part, figure) => {
    await open(part);
    const fresh = host.textContent!;
    expect(fresh).toContain(figure);
    expect(fresh).not.toContain("Not updated");
    await close();
    vi.setSystemTime(new Date("2026-12-22T23:00:00+05:30"));
    broken = { test, status: 500 };
    await open(part);
    expect(host.textContent).toContain(figure);
    expect(host.querySelector("[data-from-before]")?.textContent).toBe(
      "Not updated since today, 6:40\u00a0pm Try again",
    );
    broken = null;
    await act(async () => again()[0]!.click());
    await settle();
    expect(host.querySelector("[data-from-before]")).toBeNull();
    expect(host.textContent).toBe(fresh);
  },
);

it("shows today's numbers from Home when those are the newer ones", async () => {
  await open(<PerformanceView visual />);
  await close();
  // Home read them again later; Growth can't now.
  vi.setSystemTime(new Date("2026-12-22T20:05:00+05:30"));
  const Home = () => {
    useHomeRead("effort:1", async () => effort(57));
    return null;
  };
  await open(<Home />);
  await close();
  broken = { test: /./, status: 500 };
  await open(<PerformanceView visual />);
  expect(host.textContent).toContain("57calls");
  expect(host.textContent).toContain(
    "What you see is from today, 8:05\u00a0pm.",
  );
  await close();
  // Growth's own, once it is the newer one.
  vi.setSystemTime(new Date("2026-12-22T21:15:00+05:30"));
  broken = null;
  calls = 61;
  await open(<PerformanceView visual />);
  await close();
  broken = { test: /./, status: 500 };
  await open(<PerformanceView visual />);
  expect(host.textContent).toContain("61calls");
  expect(host.textContent).toContain(
    "What you see is from today, 9:15\u00a0pm.",
  );
});
