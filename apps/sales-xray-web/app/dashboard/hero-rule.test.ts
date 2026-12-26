import { describe, expect, it } from "vitest";

import type { LeadRow } from "../leads/leads-client";
import {
  choose,
  factsOf,
  manyLate,
  worthOf,
  type Facts,
  type Point,
} from "./hero-rule";
import type { HomeNow } from "./hero-now";
import type { HeroData, HeroKey } from "./hero-types";

/** A going company in the middle of its month, in the morning. */
const GOING: Facts = {
  sellers: 4,
  leads: 420,
  waiting: 6,
  called: true,
  sold: 60,
  sales: 9,
  won: 900_000,
  target: 2_000_000,
  coming: 400_000,
  late: 5,
  near: 14,
  week: 180,
  age: 200,
  trade: null,
  day: 14,
  days: 31,
  hour: 10,
};
/** Nothing yet but the company itself. */
const NEW: Facts = {
  ...GOING,
  sellers: 1,
  leads: 0,
  waiting: 0,
  called: false,
  sold: 0,
  sales: 0,
  won: 0,
  target: null,
  coming: 0,
  late: 0,
  near: 0,
  week: 0,
  age: 0,
};

type Situation = [string, Facts, Point, HeroKey[]];
const SITUATIONS: Situation[] = [
  ["signed up a minute ago", NEW, "empty", ["path"]],
  [
    "the first lead came, nobody called",
    { ...NEW, leads: 1, waiting: 1 },
    "uncalled",
    ["fresh", "path"],
  ],
  [
    "one lead, talked to and interested",
    { ...NEW, leads: 1, called: true, near: 1, week: 1, age: 2 },
    "unsold",
    ["closest", "path"],
  ],
  [
    "a sheet of 40, no call yet",
    { ...NEW, leads: 40, waiting: 40, sellers: 3, age: 1 },
    "uncalled",
    ["fresh", "path"],
  ],
  [
    "one person alone, 22 calls, no yes and nobody new",
    { ...NEW, leads: 18, called: true, week: 22, age: 9 },
    "unsold",
    ["week", "path"],
  ],
  [
    "the first sale ever, today",
    {
      ...NEW,
      leads: 25,
      called: true,
      sold: 1,
      sales: 1,
      won: 18_000,
      near: 3,
      week: 31,
      age: 16,
    },
    "first-sales",
    ["month", "closest", "week"],
  ],
  [
    "three sales, no target",
    {
      ...NEW,
      sellers: 2,
      leads: 70,
      called: true,
      waiting: 4,
      sold: 5,
      sales: 3,
      won: 84_000,
      near: 6,
      week: 48,
      age: 60,
    },
    "going",
    ["month", "closest", "fresh", "week"],
  ],
  [
    "property, two sales, the 12th",
    {
      ...GOING,
      trade: "property",
      day: 12,
      sold: 11,
      sales: 2,
      won: 9_000_000,
      target: 25_000_000,
    },
    "going",
    ["closest", "fresh", "month", "late"],
  ],
  [
    "a coaching class, 14 new ones, never sold",
    {
      ...NEW,
      trade: "coaching",
      sellers: 2,
      leads: 60,
      called: true,
      waiting: 14,
      near: 4,
      week: 25,
      age: 12,
    },
    "unsold",
    ["fresh", "closest", "week", "path"],
  ],
  [
    "going, the 2nd, nothing sold yet",
    { ...GOING, day: 2, sales: 0, won: 0 },
    "no-sale",
    ["week", "closest", "fresh", "month"],
  ],
  [
    "going, morning, 26 late for four sellers",
    { ...GOING, late: 26 },
    "going",
    ["late", "closest", "fresh", "month"],
  ],
  [
    "the same in the afternoon",
    { ...GOING, late: 26, hour: 15 },
    "going",
    ["closest", "fresh", "month", "late"],
  ],
  [
    "going, morning, 5 late",
    GOING,
    "going",
    ["month", "closest", "fresh", "late"],
  ],
  [
    "seven days left, the target near",
    { ...GOING, day: 25, sales: 17, won: 1_700_000, late: 26 },
    "last-days",
    ["month", "closest", "fresh", "late"],
  ],
  [
    "the target is reached",
    { ...GOING, day: 27, sales: 22, won: 2_100_000 },
    "last-days",
    ["month", "closest", "fresh", "late"],
  ],
  [
    "120 sellers, the 12th, 90 late",
    {
      ...GOING,
      sellers: 120,
      leads: 48_000,
      waiting: 900,
      sold: 5_200,
      sales: 310,
      won: 31_000_000,
      target: 90_000_000,
      late: 90,
      near: 50,
      week: null,
      day: 12,
    },
    "going",
    ["month", "closest", "fresh", "late"],
  ],
  [
    "an old company, no sale by the 20th",
    { ...GOING, day: 20, sales: 0, won: 0, target: null, waiting: 0 },
    "no-sale",
    ["closest", "late", "week"],
  ],
  [
    "quiet after a long break",
    {
      ...GOING,
      sales: 0,
      won: 0,
      target: null,
      waiting: 0,
      near: 0,
      late: 0,
      week: 0,
    },
    "no-sale",
    ["path"],
  ],
];

describe("what stands on top of Home", () => {
  it.each(SITUATIONS)("%s", (_, facts, point, order) => {
    expect(choose(facts)).toEqual({ point, order });
  });
});

it("shows no month without something to climb", () => {
  // Money that could come is no climb without a target; a target is none
  // without money that came or can come.
  const none = { ...GOING, sales: 0, won: 0 };
  expect(worthOf({ ...none, target: null }).has("month")).toBe(false);
  expect(worthOf({ ...none, coming: 0 }).has("month")).toBe(false);
  expect(worthOf(none).has("month")).toBe(true);
  // Sales whose amounts nobody has written.
  expect(worthOf({ ...GOING, target: null, won: 0 }).has("month")).toBe(false);
});

it("takes late follow-ups for the first job by the size of the team", () => {
  expect([1, 4, 30, 120].map(manyLate)).toEqual([3, 8, 60, 100]);
  expect(choose({ ...GOING, late: 7 }).order[0]).toBe("month");
  expect(choose({ ...GOING, late: 8 }).order[0]).toBe("late");
  expect(choose({ ...GOING, late: 8, hour: 12 }).order[0]).not.toBe("late");
});

it("keeps the first steps for a small company in its first weeks", () => {
  const young = { ...NEW, leads: 30, called: true, near: 2, age: 45 };
  expect(worthOf(young).has("path")).toBe(true);
  expect(worthOf({ ...young, age: 46 }).has("path")).toBe(false);
  expect(worthOf({ ...young, sellers: 11 }).has("path")).toBe(false);
  expect(worthOf({ ...young, age: null }).has("path")).toBe(false);
});

it("never puts a picture on Home that can't be drawn or is hidden", () => {
  expect(choose(GOING, ["late", "week"]).order).toEqual(["late", "week"]);
  expect(choose(GOING, []).order).toEqual([]);
  // The first one hidden: the next one of the same situation.
  expect(choose({ ...NEW, leads: 1, waiting: 1 }, ["path"]).order).toEqual([
    "path",
  ]);
});

const NOW = Date.parse("2026-12-14T10:00:00+05:30");
const clock = { day: 14, days: 31, hour: 10 };
const lead = (stage: string, test_data = false) =>
  ({ lead_id: stage, stage, test_data }) as unknown as LeadRow;
const data = (more: Partial<HeroData>): HeroData => ({
  now: NOW,
  side: "all",
  month: null,
  money: null,
  moneyKnown: false,
  near: [],
  waiting: 0,
  late: null,
  calls: null,
  company: null,
  ...more,
});

it("reads the facts from what Home shows, and test leads are none", () => {
  const company = {
    since: "2026-12-01",
    trade: "solar",
    sellers: 3,
    leads: 9,
    open: 7,
    waiting: 2,
    called: true,
    warm: 3,
    sold: 0,
    sales: [],
    week: [
      { day: "2026-12-13", calls: 4, connected: 1, won: 0, leads: 0 },
      { day: "2026-12-14", calls: 3, connected: 1, won: 0, leads: 1 },
    ],
  } satisfies HomeNow;
  expect(
    factsOf(
      data({
        near: [lead("new"), lead("interested"), lead("follow_up", true)],
        waiting: 2,
        company,
      }),
      clock,
    ),
  ).toMatchObject({
    waiting: 2,
    near: 1,
    week: 7,
    age: 13,
    trade: "solar",
    sellers: 3,
    sold: 0,
  });
});

it("takes a company it can't read for one that is going", () => {
  const facts = factsOf(data({ near: [lead("interested")] }), clock);
  expect(facts).toMatchObject({ called: true, sold: 3, week: null, age: null });
  expect(choose(facts).order).toEqual(["closest"]);
});
