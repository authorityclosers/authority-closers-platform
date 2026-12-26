import { beforeEach, expect, it } from "vitest";

import {
  AS_IT_WAS,
  deckOf,
  indiaClock,
  keepArrangement,
  keepFirst,
  keptArrangement,
  keptFirst,
  moved,
  panelsOf,
  PICTURES,
  readArrangement,
  stillFirst,
} from "./hero-order";
import type { Choice, Facts } from "./hero-rule";
import type { HeroKey } from "./hero-types";

const at = (day: string, time: string) => Date.parse(`${day}T${time}+05:30`);
const all: HeroKey[] = [...PICTURES];

beforeEach(() => window.localStorage.clear());

it("reads the day and the hour in India", () => {
  expect(indiaClock(Date.parse("2026-12-31T18:30:00Z"))).toMatchObject({
    key: "2027-01-01",
    day: 1,
    days: 31,
    hour: 0,
  });
});

it("stays with its choice for the half day, whatever the figures do", () => {
  const choice: Choice = { point: "going", order: ["month", "late"] };
  const facts: Facts = {
    sellers: 4,
    leads: 90,
    waiting: 2,
    called: true,
    sold: 9,
    sales: 4,
    won: 90_000,
    target: null,
    coming: 0,
    late: 20,
    near: 3,
    week: 40,
    age: 90,
    trade: null,
    day: 9,
    days: 31,
    hour: 9,
  };
  const chosen = {
    first: "late" as const,
    at: at("2026-12-09", "09:00"),
    point: "going",
  };
  const still = (
    time: string,
    more: Partial<Choice> = {},
    late = 20,
    day = "2026-12-09",
    can = all,
  ) =>
    stillFirst(
      chosen,
      { ...choice, ...more },
      { ...facts, late },
      can,
      at(day, time),
    );
  expect(still("11:59")).toBe("late");
  expect(still("12:00")).toBeNull();
  expect(still("09:30", {}, 20, "2026-12-10")).toBeNull();
  // It has nothing to say any more, or the company passed a point.
  expect(still("09:30", {}, 0)).toBeNull();
  expect(still("09:30", {}, 20, "2026-12-09", ["month"])).toBeNull();
  // Four others would now stand before it: it was first, and stays.
  expect(
    still("09:30", { order: ["week", "closest", "fresh", "month"] }, 7),
  ).toBe("late");
  expect(still("09:30", { point: "last-days" })).toBeNull();
  // Eight are many for four sellers; it holds until half of them are done.
  expect(still("09:30", {}, 4)).toBe("late");
  expect(still("09:30", {}, 3)).toBeNull();
  // A choice of the version before knows no point: it is made again.
  expect(
    stillFirst(
      { first: "late", at: chosen.at },
      choice,
      facts,
      all,
      chosen.at + 1,
    ),
  ).toBeNull();
});

it("shows what Smart chose, a pin before it", () => {
  const smart: HeroKey[] = ["late", "closest", "month", "week"];
  expect(deckOf(AS_IT_WAS, all, smart)).toEqual(smart);
  expect(
    deckOf({ ...AS_IT_WAS, hidden: ["closest"] }, ["late", "closest"], smart),
  ).toEqual(["late"]);
  // Pinned, it is first also where the rule would not show it.
  expect(deckOf({ ...AS_IT_WAS, pin: "month" }, all, smart)).toEqual([
    "month",
    "late",
    "closest",
    "week",
  ]);
  expect(deckOf({ ...AS_IT_WAS, pin: "fresh" }, all, smart)).toEqual([
    "fresh",
    "late",
    "closest",
    "month",
  ]);
  // With nothing to show it waits.
  expect(deckOf({ ...AS_IT_WAS, pin: "fresh" }, smart, smart)).toEqual(smart);
});

it("keeps one's own order, whatever Smart would open on", () => {
  const mine = {
    ...AS_IT_WAS,
    mode: "mine" as const,
    pictures: ["late", "closest", "month", "week", "fresh", "path"] as const,
    hidden: ["closest", "ask"] as const,
  };
  expect(deckOf(mine, ["month", "late", "closest"], ["month"])).toEqual([
    "late",
    "month",
  ]);
  expect(panelsOf(mine)).toEqual(["todo", "team", "mine"]);
});

it("keeps an arrangement for one person in one company, and lets it go", () => {
  const me = { personId: "p1", tenantId: "t1" };
  const other = { personId: "p1", tenantId: "t2" };
  keepFirst(me, "late", 5, "going");
  expect(keptFirst(me)).toEqual({ first: "late", at: 5, point: "going" });
  keepArrangement(me, { ...AS_IT_WAS, mode: "mine", hidden: ["ask"] });
  expect(keptFirst(me)).toBeNull();
  expect(readArrangement(keptArrangement(me))).toMatchObject({
    mode: "mine",
    hidden: ["ask"],
  });
  expect(readArrangement(keptArrangement(other))).toEqual(AS_IT_WAS);
  keepArrangement(me, null);
  expect(readArrangement(keptArrangement(me))).toEqual(AS_IT_WAS);
});

it("reads a damaged or an older arrangement as one that is whole", () => {
  expect(readArrangement("{")).toEqual(AS_IT_WAS);
  expect(readArrangement("7")).toEqual(AS_IT_WAS);
  expect(
    readArrangement(
      '{"mode":"mine","pictures":["late","late","gone"],"panels":["ask"]}',
    ),
  ).toEqual({
    mode: "mine",
    pictures: ["late", "month", "closest", "week", "fresh", "path"],
    panels: ["ask", "todo", "team", "mine"],
    // Pictures that were not in that order stay out of it.
    hidden: ["month", "closest", "week", "fresh", "path"],
    pin: null,
  });
  // Smart shows a new picture by itself.
  expect(
    readArrangement('{"mode":"smart","pictures":["month"],"pin":"gone"}'),
  ).toMatchObject({ hidden: [], pin: null });
});

it("moves one place and stops at the ends", () => {
  expect(moved(["a", "b", "c"], "b", -1)).toEqual(["b", "a", "c"]);
  expect(moved(["a", "b", "c"], "a", -1)).toEqual(["a", "b", "c"]);
  expect(moved(["a", "b", "c"], "c", 1)).toEqual(["a", "b", "c"]);
});
