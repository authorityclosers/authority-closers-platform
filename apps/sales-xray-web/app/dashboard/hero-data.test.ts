import { expect, it } from "vitest";

import { lateOf, monthOf } from "./hero-data";
import type { LeadPage } from "../leads/leads-client";
import type { Money } from "./money-math";
import type { Revenue } from "./revenue-client";

const NOW = Date.parse("2026-12-25T10:00:00+05:30");
const revenue = (more: object = {}) =>
  ({
    scope: "team",
    month: "2026-12",
    currency: "INR",
    month_gone: 0.8,
    target: 100,
    target_source: "organisation",
    won: 60,
    deals: 3,
    amount_not_set: 1,
    needs: null,
    sellers: [],
    ...more,
  }) as Revenue;

it("adds the days up to what is won", () => {
  expect(
    monthOf(revenue({ won_by_day: [10, 0, 50] }), true, NOW),
  ).toMatchObject({
    daily: [10, 10, 60],
    won: 60,
    today: 25,
    days: 31,
    unset: 1,
    left: 7,
  });
});

it("claims no days where the server says none, or other ones", () => {
  expect(monthOf(revenue(), false, NOW).daily).toBeNull();
  expect(monthOf(revenue({ won_by_day: [] }), false, NOW).daily).toBeNull();
  expect(monthOf(revenue({ won_by_day: [10] }), false, NOW).daily).toBeNull();
});

it("takes a target of nothing for no target", () => {
  expect(monthOf(revenue({ target: 0 }), false, NOW).target).toBeNull();
});

const page = (total: number) =>
  ({
    total,
    leads: [],
    owner_counts: { a: 2, none: 1 },
  }) as unknown as LeadPage;
const money = {
  deal: 100_000,
  wins: 5,
  slipping: { ownLate: { leads: 0, amount: 0 } },
} as Money;

it("is the length of the list, worth the money panel's own estimate", () => {
  expect(lateOf(page(26), money, true, null)).toMatchObject({
    count: 26,
    worth: 130_000,
    sellers: [{ id: null, name: "No owner", count: 1 }],
  });
});

it("says no worth that would be a guess, and nothing when none is late", () => {
  expect(lateOf(page(26), money, false, null)?.worth).toBeNull();
  expect(
    lateOf(page(26), { ...money, deal: null }, true, null)?.worth,
  ).toBeNull();
  expect(lateOf(page(0), money, true, null)).toBeNull();
});
