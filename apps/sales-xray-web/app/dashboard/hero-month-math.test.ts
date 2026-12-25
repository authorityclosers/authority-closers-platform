import { expect, it } from "vitest";

import {
  heightOf,
  onScreen,
  placesOf,
  stairsOf,
  stepAt,
  viewOf,
} from "./hero-month-math";
import { monthWords, standAt } from "./hero-month";
import type { HeroData, HeroMonth } from "./hero-types";
import type { Money } from "./money-math";

const month = (more: Partial<HeroMonth> = {}): HeroMonth => ({
  month: "2026-12",
  days: 31,
  today: 25,
  left: 7,
  target: 2_500_000,
  sets: true,
  won: 1_590_000,
  sales: 16,
  daily: null,
  unset: 0,
  salesToGo: 10,
  ...more,
});
const money = (coming: number, slipping: number) =>
  ({
    deal: 100_000,
    wins: 5,
    coming: { leads: coming ? 9 : 0, worth: coming },
    slipping: { leads: slipping ? 9 : 0, worth: slipping },
  }) as unknown as Money;
const kinds = (stairs: NonNullable<ReturnType<typeof stairsOf>>) =>
  stairs.steps.map(({ parts }) => parts.at(-1)?.kind);

it("has a step for every day of the month, 28 to 31", () => {
  for (const days of [28, 29, 30, 31])
    expect(
      stairsOf(month({ days, today: 9 }), money(1, 1))?.steps,
    ).toHaveLength(days);
});

it("rises evenly to what is won where the days are not known", () => {
  const stairs = stairsOf(month(), money(640_000, 360_000))!;
  const past = stairs.steps.slice(0, 24).map(({ parts }) => parts[0].to);
  expect(past[23]).toBeCloseTo(1_590_000);
  expect(past[11]).toBeCloseTo(795_000);
});

it("stands each day at what was won by then", () => {
  const daily = Array.from({ length: 25 }, (_, day) =>
    day < 9 ? 0 : 1_590_000,
  );
  const stairs = stairsOf(month({ daily }), money(0, 0))!;
  expect(stairs.steps[8].parts[0].to).toBe(0);
  expect(stairs.steps[9].parts[0].to).toBe(1_590_000);
});

it("carries the days ahead with what can come, then what slips away", () => {
  const stairs = stairsOf(month(), money(640_000, 360_000))!;
  expect(kinds(stairs).slice(24)).toEqual([
    ...Array(5).fill("coming"),
    ...Array(2).fill("slipping"),
  ]);
  expect(stairs.steps.at(-1)?.parts.at(-1)?.to).toBe(2_500_000);
});

it("leaves days open that nobody can carry", () => {
  const stairs = stairsOf(month(), money(130_000, 0))!;
  expect(kinds(stairs).slice(24)).toEqual(["coming", ...Array(6).fill("open")]);
});

it("cuts the last day's step where each part ends", () => {
  const stairs = stairsOf(
    month({ today: 31, won: 640_000 }),
    money(480_000, 520_000),
  )!;
  expect(stairs.steps.at(-1)?.parts).toEqual([
    { kind: "won", to: 640_000 },
    { kind: "coming", to: 1_120_000 },
    { kind: "slipping", to: 1_640_000 },
    { kind: "open", to: 2_500_000 },
  ]);
});

it("goes on past the target, and without one", () => {
  const over = stairsOf(month({ won: 2_740_000 }), money(140_000, 0))!;
  expect(over.reached).toBe(true);
  expect(over.top).toBe(2_880_000);
  const free = stairsOf(month({ target: null }), money(640_000, 360_000))!;
  expect(free.top).toBe(2_230_000);
  expect(kinds(free).slice(24)).toEqual(Array(7).fill("coming"));
});

it("draws nothing without an amount", () => {
  expect(stairsOf(month({ target: null, won: 0 }), money(0, 0))).toBeNull();
});

it("keeps the whole last step inside the screen on every width", () => {
  for (const [width, height, wide] of [
    [360, 420, false],
    [390, 420, false],
    [768, 420, false],
    [1000, 440, true],
    [1360, 552, true],
    [1800, 600, true],
  ] as const)
    for (const days of [28, 31]) {
      const view = viewOf(days, width, height, wide);
      const stairs = stairsOf(month({ days, today: 9 }), money(1, 1))!;
      expect(heightOf(stairs.top, stairs, view)).toBe(view.up);
      const { top } = placesOf(stairs, view, width, height);
      expect(top.x).toBeLessThan(width);
      expect(top.x).toBeGreaterThan(width * 0.6);
      expect(top.y).toBeGreaterThan(0);
      const foot = onScreen(view, width, height, [days - 1, 0, view.depth / 2]);
      expect(foot.y).toBeLessThan(height * 1.05);
    }
});

it("never lets two figures touch, nor one leave the screen", () => {
  expect(standAt([20, 200, 340], [70, 80, 90], 20, 370, 12)).toEqual([
    20, 188, 280,
  ]);
  expect(standAt([20, 30, 30], [100, 80, 80], 20, 370, 12)).toEqual([
    20, 132, 224,
  ]);
});

it("says what is left in the bar's own words", () => {
  const data = (more: Partial<HeroMonth>) =>
    ({ month: month(more) }) as HeroData;
  expect(monthWords(data({}))).toMatchObject({
    head: "₹9.1 L",
    more: "to go in 7 days",
  });
  expect(monthWords(data({ left: 1 }))?.more).toBe("to go, last day");
  expect(monthWords(data({ target: null }))).toMatchObject({
    head: "₹15.9 L",
    more: "won in December",
  });
  expect(monthWords(data({ won: 2_500_000 }))?.reached).toBe(true);
  expect(
    monthWords(data({ target: 250_000_000, won: 126_000_000 }))?.head,
  ).toBe("₹12.4 Cr");
});

it("shows today and what is won before it on a phone, whatever the day", () => {
  for (const width of [360, 390])
    for (const today of [1, 3, 9, 15, 25, 31]) {
      const stairs = stairsOf(month({ today }), money(200_000, 300_000))!;
      const view = viewOf(31, width, 402, false, stairs.past);
      const from = (index: number) =>
        onScreen(view, width, 402, [
          stepAt(index, 31, view) - view.pitch / 2,
          0,
          view.depth / 2,
        ]).x;
      expect(from(Math.max(0, stairs.past - 1))).toBeGreaterThanOrEqual(0);
      expect(from(30)).toBeLessThan(width);
      // The target's step stands where it always stands.
      expect(stepAt(30, 31, view)).toBe(30);
    }
  expect(viewOf(31, 1032, 500, true, 2).pitch).toBe(1);
});
