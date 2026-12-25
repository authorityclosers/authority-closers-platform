import { readFileSync } from "node:fs";

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { indiaToday, shiftDay } from "../dashboard/home-day";
import {
  daysOf,
  isPastMonth,
  lastDay,
  monthName,
  monthOf,
} from "./growth-months";
import type { SideEffort } from "./performance-client";
import { PerformanceView } from "./performance-view";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// Fictional numbers.
const side = (extra: Partial<SideEffort> = {}): SideEffort => ({
  attempted: 0,
  connected: 0,
  talk_seconds: 0,
  leads_attempted: 0,
  reached: 0,
  interested: 0,
  meetings: 0,
  held: 0,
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
const now = indiaToday().slice(0, 7);
const last = shiftDay(`${now}-01`, -1).slice(0, 7);
const older = shiftDay(`${last}-01`, -1).slice(0, 7);
const stage = (
  key: string,
  label: string,
  kind: string,
  milestone: string,
) => ({
  key,
  label,
  kind,
  milestone,
  archived: false,
});

let root: Root;
let host: HTMLDivElement;
let asked: string[];
let months: string[];

beforeEach(() => {
  asked = [];
  months = [now, last, older];
  window.history.replaceState(null, "", "/growth");
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query,
    matches: query.includes("max-width"),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input), "http://localhost");
      const { pathname, searchParams: of } = url;
      asked.push(`${pathname.replace("/v1/lead-desk", "")}${url.search}`);
      if (pathname.endsWith("/performance/months"))
        return Response.json({
          months: months.map((month, index) => ({
            month: `${month}-01`,
            leads: 5,
            calls: 10 * index,
          })),
        });
      if (pathname.endsWith("/performance/sellers")) {
        const month = of.get("of");
        const inbound = side({
          attempted: 40,
          connected: 20,
          reached: 18,
          interested: 6,
          meetings: 4,
          held: 5,
          late: 9,
          backlog: 7,
        });
        return Response.json({
          days: month ? 30 : 1,
          start: month
            ? `${month}-01T00:00:00+05:30`
            : `${indiaToday()}T00:00:00+05:30`,
          end: month
            ? `${shiftDay(lastDay(month), 1)}T00:00:00+05:30`
            : `${indiaToday()}T23:00:00+05:30`,
          team: false,
          sellers: [],
          inbound,
          cold: side(),
          missing_recordings: 3,
          held_label: "Demo Done",
        });
      }
      if (pathname.endsWith("/leads"))
        return Response.json({
          leads: [],
          total: of.get("created") === "history" ? 12 : 9,
          stage_counts: {},
          step_counts: { new_lead: 3, demo_done: 2, keen: 4 },
        });
      if (pathname.endsWith("/journey"))
        return Response.json({
          stages: [
            stage("new_lead", "New Lead", "new", "lead"),
            stage("keen", "Interested", "interested", "qualified"),
            stage("demo_done", "Demo Done", "interested", "appointment_done"),
            stage("won", "Won", "won", "won"),
          ],
        });
      return new Response("{}", { status: 404 });
    }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
});

const settle = () =>
  act(async () => new Promise<void>((done) => setTimeout(done, 30)));
const mount = async () => {
  await act(async () => root.render(<PerformanceView visual />));
  await settle();
};
const button = (words: string) =>
  [...host.querySelectorAll("button")].find((item) =>
    (item.getAttribute("aria-label") ?? item.textContent ?? "").startsWith(
      words,
    ),
  );
const press = async (words: string) => {
  await act(async () => button(words)!.click());
  await settle();
};
const link = (words: string) =>
  [...host.querySelectorAll("a")]
    .find((item) => item.textContent?.includes(words))
    ?.getAttribute("href");

it("opens any month back to the first, each number with the leads it counts", async () => {
  await mount();
  await press("Month");
  expect(window.location.search).toBe("?period=month");
  // A tube a month, newest first; a day's tubes step aside.
  expect(host.querySelectorAll('[aria-label="Month"] button')).toHaveLength(3);
  // The tubes carry no count of their own beside the one below them.
  for (const tube of host.querySelectorAll('[aria-label="Month"] button')) {
    expect(tube.textContent).toMatch(/^20\d{2}[A-Z][a-z]{2}$/);
    expect(tube.getAttribute("aria-label")).not.toMatch(/call|lead/);
  }
  await press(monthName(older));
  expect(window.location.search).toBe(`?period=${older}`);
  expect(asked).toContain(`/performance/sellers?of=${older}`);
  expect(button(monthName(older))?.textContent).toContain(monthName(older));

  const span = `moved_from=${older}-01&moved_to=${lastDay(older)}&side=all`;
  for (const [words, moved] of [
    ["6interested", "interested"],
    ["4meetings", "meetings"],
    ["5Demo Done", "held"],
  ])
    expect(link(words!)).toBe(`/leads?tab=all&view=all&moved=${moved}&${span}`);
  // How leads stand now is no number of a month that is over.
  expect(host.querySelector('[aria-label="Needs attention"]')).toBeNull();
  expect(host.textContent).not.toContain("Overdue");
  // Its calls open that month's calls, and no others.
  expect(link("40calls")).toBe(`/analysis/calls?day=${older}`);
  expect(link("20connected")).toBe(
    `/analysis/calls?day=${older}&outcome=connected`,
  );
  // Leads, not calls: no list of calls is as long.
  const reached = [...host.querySelectorAll("a")].filter((item) =>
    /^\d+leads reached/.test(item.textContent ?? ""),
  );
  expect(reached).toHaveLength(0);
});

it("says where a month's leads stand today, the nearest to a sale first", async () => {
  window.history.replaceState(null, "", `/growth?period=${last}`);
  await mount();
  const range = `since=${last}-01&until=${lastDay(last)}`;
  expect(asked).toContain(`/leads?scope=mine&${range}&view=all`);
  const rows = [
    ...host.querySelectorAll('[data-sx-feature="growth_month_leads_stage"]'),
  ];
  expect(rows.map((row) => row.textContent)).toEqual([
    "Interested4",
    "Demo Done2",
    "New Lead3",
    "Old leads12",
  ]);
  expect(rows[1]!.getAttribute("href")).toBe(
    `/leads?tab=all&view=all&step=demo_done&${range}&side=all`,
  );
  expect(rows[3]!.getAttribute("href")).toContain("created=history");
});

it("knows a whole month from days that are none", () => {
  const of = (from: string, to: string) =>
    monthOf({
      start: `${from}T00:00:00+05:30`,
      end: `${shiftDay(to, 1)}T00:00:00+05:30`,
    });
  expect(of(`${older}-01`, lastDay(older))).toBe(older);
  expect(of(`${older}-01`, `${older}-20`)).toBeNull();
  expect(of(`${older}-02`, lastDay(older))).toBeNull();
  expect(of(`${older}-01`, lastDay(last))).toBeNull();
  expect(of(`${older}-01`, `${older}-01`)).toBeNull();
  const today = indiaToday();
  // So far, while it runs; its first day alone is that day.
  expect(of(`${now}-01`, today)).toBe(today.endsWith("-01") ? null : now);
});

it("keeps the days where there is only this month", async () => {
  months = [now];
  await mount();
  await press("Month");
  expect(host.querySelector('[aria-label="Month"]')).toBeNull();
  expect(
    host.querySelectorAll('[data-sx-feature="growth_days_day"]'),
  ).toHaveLength(30);
});

it("knows a month's days", () => {
  expect(lastDay("2026-02")).toBe("2026-02-28");
  expect(lastDay("2025-12")).toBe("2025-12-31");
  expect(isPastMonth(now)).toBe(false);
  expect(isPastMonth("2025-13")).toBe(false);
  expect(isPastMonth(last)).toBe(true);
  expect(
    daysOf({
      start: "2026-09-30T18:30:00Z",
      end: "2026-10-31T18:30:00Z",
    }),
  ).toEqual({ from: "2026-10-01", to: "2026-10-31" });
  expect(daysOf({ start: "", end: "" })).toBeNull();
});

it("keeps this month within reach however many months there are", () => {
  // The rail runs from its right end: packed to the left by justify-content,
  // the newest months stood outside what a computer can scroll to.
  const css = readFileSync("app/performance/growth-days.module.css", "utf8");
  for (const rule of css.matchAll(/\.rail[^{]*\{[^}]*\}/g))
    expect(rule[0]).not.toContain("justify-content");
});
