import { expect, it } from "vitest";

import data from "../../review-fixture/ask-dipak/sample-test.json";
import { parentOf, parseView, viewHref } from "../nav";
import { cutsOf, piecesOf, sector } from "./ring";
import {
  clock,
  dateWords,
  dayTile,
  dayWords,
  daysToGive,
  saidAnswer,
} from "./say";
import { answersGiven } from "./score-door";

/** Sat 26 Dec 2026, 02:00 in India (still Friday in London). */
const NOW = Date.parse("2026-12-25T20:30:00Z");

it("tells a day as India's calendar has it", () => {
  expect(dayWords("2026-12-26", NOW)).toBe("today");
  expect(dayWords("2026-12-27", NOW)).toBe("tomorrow");
  expect(dayWords("2026-12-25", NOW)).toBe("yesterday");
  expect(dayWords("2026-12-28", NOW)).toBe("Mon 28 Dec");
});

it("offers the next working days, never a Sunday", () => {
  expect(daysToGive(3, NOW)).toEqual([
    "2026-12-28",
    "2026-12-29",
    "2026-12-30",
  ]);
});

it("says which month where the days run into the next one", () => {
  const days = daysToGive(4, Date.parse("2026-12-29T06:00:00Z"));
  expect(days.map((day, at) => dayTile(day, days[at - 1]).number)).toEqual([
    "30",
    "31",
    "1 Jan",
    "2",
  ]);
  expect(dateWords("2027-01-04")).toBe("4 Jan");
});

it("tells a place in a call", () => {
  expect(clock(221_000)).toBe("3:41");
  expect(clock(5_400)).toBe("0:05");
});

const PRICE = {
  answers: data.PB03.options.map((option, at) => ({
    id: (["a", "b", "c"] as const)[at],
    text: option[0],
  })),
};

it.each([
  ["second", "b"],
  ["दूसरा वाला", "b"],
  ["तिसरा", "c"],
  ["मैं पूछूँगा किस comparison में ज्यादा लग रहा है planned budget", "b"],
  ["installments helpful होंगी payment plan discuss", "c"],
  ["मैं buyer को", null],
  ["first or second", null],
  ["", null],
])("finds the card meant by %j", (said, found) => {
  expect(saidAnswer(said, PRICE)).toBe(found);
});

it("lights the right ones first and never more than five", () => {
  expect(piecesOf(2, 3)).toEqual(["good", "good", "learn", "clear", "clear"]);
  expect(piecesOf(9, 9)).toHaveLength(5);
  expect(sector(0)).toMatch(/^polygon\(50% 50%, .+, 50\.0% -30\.0%, .+\)$/);
});

const buyer = (source: "ai" | "fallback" = "ai") =>
  ({ id: "x", role: "assistant", text: "Hm", practice: true, source }) as const;
const seller = { id: "y", role: "user", text: "Tell me more" } as const;
const plain = { id: "z", role: "assistant", text: "A lesson" } as const;

it("counts only answers the buyer replied to", () => {
  expect(answersGiven([])).toBeNull();
  expect(answersGiven([seller, plain])).toBeNull();
  expect(answersGiven([seller, buyer()])).toBe(0);
  expect(
    answersGiven([seller, plain, seller, buyer(), seller, buyer(), seller]),
  ).toBe(1);
  expect(
    answersGiven([seller, buyer(), seller, buyer("fallback"), seller, buyer()]),
  ).toBe(1);
});

it("keeps every screen in the address", () => {
  const id = "00000000-0000-4000-8000-0000000000b1";
  for (const view of [
    { kind: "practice", screen: "test" },
    { kind: "practice", screen: "person", id },
    { kind: "practice", screen: "score", id },
  ] as const)
    expect(
      parseView(new URLSearchParams(viewHref(view).split("?")[1])),
    ).toEqual(view);
  // Nobody named: their own practice, never somebody else's.
  expect(parseView(new URLSearchParams("practice=person&id=../x"))).toEqual({
    kind: "practice",
    screen: "today",
  });
  expect(parentOf({ kind: "practice", screen: "give", id })).toEqual({
    kind: "practice",
    screen: "team",
  });
  expect(parentOf({ kind: "practice", screen: "today" })).toEqual({
    kind: "home",
  });
});

it("cuts a ring of any number so that each piece fills its own share", () => {
  for (const count of [1, 2, 3, 4, 6, 7, 8])
    for (const at of [0, count - 1]) {
      const middle = (at * 360) / count;
      const half = 180 / count;
      const cuts = cutsOf(at, count)
        .map(({ from, to, turn }) => [turn + from, turn + to])
        .sort(([one], [other]) => one - other);
      expect(cuts[0][0]).toBeCloseTo(middle - half);
      expect(cuts.at(-1)![1]).toBeCloseTo(middle + half);
      // No gap inside a piece.
      cuts.slice(1).forEach(([from], n) => {
        expect(from).toBeLessThan(cuts[n][1]);
      });
    }
});
