// @vitest-environment happy-dom
import { expect, it } from "vitest";

import type { LeadRow } from "../leads/leads-client";
import { freshWords } from "./hero-fresh";
import { freshOf, freshPerson } from "./hero-fresh-rule";
import { monthWords } from "./hero-month";
import {
  monthStairs,
  saleStairs,
  stepPlaces,
  viewFor,
  type Stairs,
} from "./hero-month-math";
import type { HeroDay, HeroSale, HomeNow } from "./hero-now";
import { pathPicture, pathWords } from "./hero-path";
import { pathOf, pathStairs } from "./hero-path-math";
import type { HeroData, HeroMonth } from "./hero-types";
import { weekCalls, weekPicture, weekWords } from "./hero-week";
import { dayName, weekStairs } from "./hero-week-math";
import type { Money } from "./money-math";

const NOW = Date.parse("2026-12-14T10:00:00+05:30");
const month = (more: Partial<HeroMonth> = {}): HeroMonth => ({
  month: "2026-12",
  days: 31,
  today: 14,
  left: 18,
  target: null,
  sets: true,
  won: 84_000,
  sales: 3,
  daily: null,
  unset: 0,
  salesToGo: null,
  ...more,
});
const sale = (amount: number, name = "Asha Rao"): HeroSale => ({
  lead_id: `${name}${amount}`,
  name,
  day: "2026-12-10",
  amount,
});
const THREE = [sale(18_000), sale(42_000, "Ravi Shah"), sale(24_000, "Neha")];
const company = (more: Partial<HomeNow> = {}): HomeNow => ({
  since: "2026-12-01",
  trade: null,
  sellers: 1,
  leads: 12,
  open: 9,
  waiting: 0,
  called: true,
  warm: 2,
  sold: 3,
  sales: THREE,
  week: [],
  ...more,
});
const data = (more: Partial<HeroData> = {}): HeroData => ({
  now: NOW,
  side: "all",
  month: month(),
  money: null,
  moneyKnown: false,
  near: [],
  waiting: 0,
  late: null,
  calls: null,
  company: company(),
  ...more,
});
const lead = (name: string, more: Partial<LeadRow> = {}) =>
  ({
    lead_id: name,
    name,
    stage: "new",
    phone_last4: "1234",
    source_label: "Website",
    created_at: "2026-12-14T09:40:00+05:30",
    ...more,
  }) as LeadRow;
const near = (leads: number) =>
  ({ coming: { leads, worth: leads * 9 } }) as unknown as Money;
const kinds = (stairs: Stairs | null) =>
  stairs?.steps.map(({ parts }) => parts.at(-1)?.kind);

it("makes a step of each sale, as high as all the money so far", () => {
  const stairs = saleStairs(THREE, month(), null)!;
  expect(stairs.steps.map(({ parts }) => parts[0].to)).toEqual([
    18_000,
    60_000,
    84_000,
    84_000 + 0.8 * 28_000,
  ]);
  expect(kinds(stairs)).toEqual(["won", "won", "won", "open"]);
  expect(stairs.past).toBe(3);
});

it("fills one sale with the next two, bright where somebody is near", () => {
  const one = [sale(84_000)];
  expect(kinds(saleStairs(one, month(), near(1)))).toEqual([
    "won",
    "rest",
    "open",
  ]);
  // No more steps than the target still needs, and none once it is reached.
  const target = { target: 100_000, salesToGo: 1 };
  expect(kinds(saleStairs(one, month(target), near(4)))).toEqual([
    "won",
    "rest",
  ]);
  expect(kinds(saleStairs(one, month({ target: 80_000 }), near(4)))).toEqual([
    "won",
  ]);
});

it("keeps the days where the sales are not all of the month's money", () => {
  expect(saleStairs(THREE, month({ won: 90_000 }), null)).toBeNull();
  expect(saleStairs([], month(), null)).toBeNull();
  const days = data({ month: month({ won: 90_000 }) });
  expect(monthStairs(days)?.steps).toHaveLength(31);
  expect(monthWords(days)?.head).not.toContain("sale");
});

it("says the sales and what is still to go", () => {
  expect(monthWords(data())).toMatchObject({
    head: "3 sales",
    more: "₹84,000 won in December",
  });
  expect(
    monthWords(
      data({
        month: month({ won: 18_000, sales: 1, target: 100_000 }),
        company: company({ sales: [sale(18_000)] }),
      }),
    ),
  ).toMatchObject({ head: "1 sale", more: "₹18,000 won, ₹82,000 to go" });
});

it("puts words on steps that are inside the screen on every width", () => {
  const all: Stairs[] = [
    saleStairs([sale(84_000)], month(), near(1))!,
    saleStairs(THREE, month(), null)!,
    pathStairs({ done: 1, next: "lead" }),
    pathStairs({ done: 5, next: null }),
    weekStairs(week([0, 3, 0, 9, 12, 7, 2]))!,
  ];
  for (const [width, height, wide] of [
    [360, 420, false],
    [390, 420, false],
    [768, 420, true],
    [1000, 440, true],
    [1360, 552, true],
  ] as const)
    for (const stairs of all) {
      const view = viewFor(stairs, width, height, wide);
      const places = stepPlaces(stairs, view, width, height);
      expect(places[0].left).toBeGreaterThanOrEqual(-2);
      expect(places.at(-1)!.right).toBeLessThanOrEqual(width + 2);
      for (const [index, at] of places.entries()) {
        expect(at.right).toBeGreaterThan(at.left + 24);
        expect(at.over).toBeGreaterThan(0);
        expect(at.top).toBeLessThan(height);
        if (index)
          expect(at.left).toBeGreaterThanOrEqual(places[index - 1].right - 1);
      }
    }
});

const week = (calls: number[], connected = 0): HeroDay[] =>
  calls.map((count, index) => ({
    day: `2026-12-${String(8 + index).padStart(2, "0")}`,
    calls: count,
    connected: Math.min(count, connected),
    won: 0,
    leads: index === 6 ? 2 : 0,
  }));

it("stands each day at its calls, solid where they were picked up", () => {
  const stairs = weekStairs(week([0, 3, 0, 9, 12, 7, 2], 3))!;
  expect(stairs.steps[4].parts).toEqual([
    { kind: "won", to: 3 },
    { kind: "rest", to: 12 },
  ]);
  expect(kinds(stairs)?.[1]).toBe("won");
  expect(stairs.steps[0].parts).toEqual([{ kind: "rest", to: 0 }]);
  // One call is a small block, not a tower.
  expect(1 / weekStairs(week([0, 0, 0, 0, 0, 0, 1]))!.top).toBeLessThan(0.25);
  expect(stairs.floor).toBeLessThan(0);
  expect(weekStairs(week([0, 0, 0, 0, 0, 0, 0]))).toBeNull();
  expect(weekPicture.has(data())).toBe(false);
});

it("says the week in calls, and no nought", () => {
  const at = (days: HeroDay[]) =>
    weekWords(data({ company: company({ week: days }) }));
  expect(at(week([0, 3, 0, 9, 12, 7, 2], 1))).toEqual({
    head: "33 calls",
    more: ["5 picked up", "2 new leads"],
  });
  expect(at(week([0, 0, 0, 0, 0, 1, 0]).slice(0, 6))).toEqual({
    head: "1 call",
    more: [],
  });
  expect(dayName("2026-12-14", true)).toBe("Today");
  expect(dayName("2026-12-13", false)).toBe("Sun");
});

it("counts the first five steps, a later one carrying those before it", () => {
  const at = (leads: number, called: boolean, warm: number, sold: number) =>
    pathOf({ leads, called, warm, sold });
  expect(at(0, false, 0, 0)).toEqual({ done: 1, next: "lead" });
  // Leads that were all taken away: it begins again.
  expect(at(0, true, 0, 0)).toEqual({ done: 1, next: "lead" });
  expect(at(4, false, 0, 0)).toEqual({ done: 2, next: "call" });
  expect(at(4, true, 0, 0)).toEqual({ done: 3, next: "yes" });
  expect(at(4, true, 2, 0)).toEqual({ done: 4, next: "sale" });
  // Sold, with no call logged here.
  expect(at(4, false, 1, 1)).toEqual({ done: 5, next: null });
});

it("has one thing to press on every step", () => {
  const say = (now: Partial<HomeNow>, more: Partial<HeroData> = {}) =>
    pathWords(
      data({
        company: company({ sold: 0, warm: 0, called: false, ...now }),
        ...more,
      }),
    );
  expect(say({ leads: 0 })).toMatchObject({
    head: "Your first lead",
    more: "Step 2 of 5",
    press: "Add a lead",
    href: "/leads#add=lead",
    second: { href: "/leads?import=file" },
  });
  expect(
    say({ leads: 2 }, { near: [lead("Asha Rao")], waiting: 1 }),
  ).toMatchObject({
    head: "The first call",
    more: "Step 3 of 5, 1 lead waits",
    press: "Call Asha",
    lead: { name: "Asha Rao" },
  });
  expect(say({ called: true })).toMatchObject({
    head: "The first yes",
    press: "Open leads",
    lead: null,
  });
  expect(
    say(
      { called: true, warm: 1 },
      { near: [lead("Ravi Shah", { stage: "interested" })] },
    ),
  ).toMatchObject({ head: "The first sale", press: "Call Ravi" });
});

it("asks for the number of a lead that has none, and calls nobody", () => {
  const nameless = lead("Asha Rao", { phone_last4: null, phone: null });
  const now = { leads: 1, called: false, warm: 0, sold: 0 };
  const one = data({ near: [nameless], waiting: 1, company: company(now) });
  expect(pathWords(one)).toMatchObject({
    head: "The first call",
    press: "Add phone number",
    lead: null,
    ask: { name: "Asha Rao" },
  });
  expect(freshWords(one, 1)).toEqual({
    head: "Your first lead",
    more: "Needs a phone number",
  });
});

it("brings back who waits when a company has gone quiet", () => {
  const quiet = week([0, 0, 0, 0, 0, 0, 0]);
  const at = (now: Partial<HomeNow>) =>
    pathWords(data({ company: company({ week: quiet, ...now }) }));
  expect(at({})).toMatchObject({
    head: "9 leads wait",
    more: "No call in 7 days",
    press: "Open leads",
  });
  expect(at({ open: 0 })).toMatchObject({
    head: "Nobody waits",
    press: "Add a lead",
  });
  expect(pathPicture.has(data())).toBe(true);
  expect(pathPicture.has(data({ near: [lead("Asha")] }))).toBe(false);
  expect(pathPicture.has(data({ company: null }))).toBe(false);
});

it("has the one who came last first among the new people", () => {
  const rows = [
    lead("Early", { created_at: "2026-12-12T09:00:00+05:30" }),
    lead("Last"),
    lead("Test", { test_data: true }),
    lead("Talked", { stage: "interested" }),
    lead("Sent earlier", { received_at: "2026-12-13T09:00:00+05:30" }),
  ];
  expect(freshOf(rows).map(({ name }) => name)).toEqual([
    "Last",
    "Sent earlier",
    "Early",
  ]);
  expect(freshPerson(rows[1], new Date(NOW))).toMatchObject({
    waits: "Website",
    when: "Came 20 min ago",
    alert: false,
  });
  expect(freshPerson(rows[0], new Date(NOW)).alert).toBe(true);
});

it("calls the very first lead that, and counts all who wait", () => {
  expect(freshWords(data({ company: company({ leads: 1 }) }), 1)).toEqual({
    head: "Your first lead",
    more: "Waits for a call",
  });
  expect(freshWords(data({ waiting: 1140 }), 6)).toEqual({
    head: "1,140 new people",
    more: "Wait for a first call",
  });
  expect(freshWords(data({ waiting: 1 }), 1).head).toBe("1 new person");
});

it("puts the way to the leads on the week only where nobody else is to call", () => {
  expect(weekCalls(data())).toBe(true);
  expect(weekCalls(data({ company: company({ open: 0 }) }))).toBe(false);
  expect(weekCalls(data({ company: null }))).toBe(false);
  expect(weekCalls(data({ near: [lead("Asha Rao")] }))).toBe(false);
  expect(
    weekCalls(data({ late: { count: 2 } as unknown as HeroData["late"] })),
  ).toBe(false);
});
