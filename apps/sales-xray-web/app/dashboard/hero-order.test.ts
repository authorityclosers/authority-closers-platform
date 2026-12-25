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
  smartFirst,
  STEADY_MS,
  stillFirst,
} from "./hero-order";
import type { HeroData, HeroKey } from "./hero-types";

const at = (day: string, time: string) => Date.parse(`${day}T${time}+05:30`);
const late = (count: number) =>
  ({ late: { count } }) as unknown as Pick<HeroData, "late">;
const all: HeroKey[] = [...PICTURES];

beforeEach(() => window.localStorage.clear());

it("opens a morning with many late follow-ups on them", () => {
  expect(smartFirst(late(10), all, at("2026-12-09", "09:30"))).toBe("late");
  expect(smartFirst(late(9), all, at("2026-12-09", "09:30"))).toBe("month");
});

it("opens on the closest people from noon on, and only then", () => {
  expect(smartFirst(late(40), all, at("2026-12-09", "11:59"))).toBe("late");
  expect(smartFirst(late(40), all, at("2026-12-09", "12:00"))).toBe("closest");
  expect(
    smartFirst(late(40), ["month", "late"], at("2026-12-09", "15:00")),
  ).toBe("month");
});

it("opens on the month in its last 7 days, whatever its length", () => {
  expect(smartFirst(late(40), all, at("2026-12-25", "09:00"))).toBe("month");
  expect(smartFirst(late(40), all, at("2026-12-24", "09:00"))).toBe("late");
  expect(smartFirst(late(40), all, at("2027-02-22", "09:00"))).toBe("month");
  expect(smartFirst(late(40), all, at("2027-02-21", "09:00"))).toBe("late");
  expect(smartFirst(late(40), all, at("2028-02-22", "09:00"))).toBe("late");
  // Nothing to say about the month: the day's own rule.
  expect(smartFirst(late(40), ["late"], at("2026-12-31", "09:00"))).toBe(
    "late",
  );
  expect(smartFirst(late(0), [], at("2026-12-31", "09:00"))).toBeNull();
});

it("reads the day and the hour in India", () => {
  expect(indiaClock(Date.parse("2026-12-31T18:30:00Z"))).toMatchObject({
    key: "2027-01-01",
    day: 1,
    days: 31,
    hour: 0,
  });
});

it("stays with its choice for some hours, on one day, while it has something to say", () => {
  const chosen = { first: "late" as const, at: at("2026-12-09", "09:00") };
  expect(stillFirst(chosen, all, chosen.at + STEADY_MS - 1)).toBe("late");
  expect(stillFirst(chosen, all, chosen.at + STEADY_MS)).toBeNull();
  expect(stillFirst(chosen, ["month"], chosen.at + 1)).toBeNull();
  const night = { first: "late" as const, at: at("2026-12-09", "23:00") };
  expect(stillFirst(night, all, at("2026-12-10", "00:30"))).toBeNull();
});

it("puts the first in front and leaves out what is hidden or has nothing", () => {
  expect(deckOf(AS_IT_WAS, all, "closest")).toEqual([
    "closest",
    "month",
    "late",
  ]);
  expect(deckOf(AS_IT_WAS, ["month", "late"], null)).toEqual(["month", "late"]);
  const mine = {
    ...AS_IT_WAS,
    mode: "mine" as const,
    pictures: ["late", "closest", "month"] as const,
    hidden: ["closest", "ask"] as const,
  };
  // My order holds, whatever Smart would open on.
  expect(deckOf(mine, all, "month")).toEqual(["late", "month"]);
  expect(panelsOf(mine)).toEqual(["todo", "team", "mine"]);
});

it("keeps an arrangement for one person in one company, and lets it go", () => {
  const me = { personId: "p1", tenantId: "t1" };
  const other = { personId: "p1", tenantId: "t2" };
  keepFirst(me, "late", 5);
  expect(keptFirst(me)).toEqual({ first: "late", at: 5 });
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
    pictures: ["late", "month", "closest"],
    panels: ["ask", "todo", "team", "mine"],
    hidden: [],
  });
});

it("moves one place and stops at the ends", () => {
  expect(moved(["a", "b", "c"], "b", -1)).toEqual(["b", "a", "c"]);
  expect(moved(["a", "b", "c"], "a", -1)).toEqual(["a", "b", "c"]);
  expect(moved(["a", "b", "c"], "c", 1)).toEqual(["a", "b", "c"]);
});
