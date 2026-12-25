import { expect, it } from "vitest";

import { cardOf, toGo, type TrainingView } from "./client";
import examples from "./examples.json";
import {
  cardFor,
  dayWords,
  firstStep,
  foundCards,
  hourWords,
  missingAfter,
  moveHours,
  nextFact,
  spanWords,
} from "./words";

const views = examples as unknown as Record<string, TrainingView>;

it("begins where this company stands", () => {
  expect(firstStep(views.nothing_known)).toBe("new");
  expect(firstStep(views.found_things)).toBe("knows");
  // Two answers are missing: the first of them is asked.
  expect(firstStep(views.two_to_go)).toBe("price");
  expect(firstStep(views.auto)).toMatch(/things|trial|ready/);
  // The website was read but the kind of business is not known.
  expect(
    firstStep({
      ...views.nothing_known,
      website: { host: "fictionalhomes.example", read: false },
    }),
  ).toBe("trade");
});

it("asks only what is missing, in the desk's order", () => {
  expect(missingAfter(views.two_to_go, null)).toBe("price");
  expect(missingAfter(views.two_to_go, "price")).toBe("facts");
  expect(missingAfter(views.two_to_go, "facts")).toBe("trial");
  expect(missingAfter(views.two_to_go, "trial")).toBe("ready");
  expect(toGo(views.two_to_go)).toBe("2 answers to go");
});

it("asks three of the trade's questions, and never one that was passed", () => {
  const view = views.two_to_go;
  const first = nextFact(view)!;
  expect(first.state).not.toBe("done");
  expect(nextFact(view, [first.question])?.question).not.toBe(first.question);
  const told = view.facts.map((fact, index) => ({
    ...fact,
    state: index < 3 ? ("done" as const) : ("open" as const),
  }));
  expect(nextFact({ ...view, facts: told })).toBeNull();
});

it("shows only what it found and nobody has confirmed", () => {
  expect(foundCards(views.found_things).map((card) => card.id)).toEqual([
    "sells",
    "hours",
    "place",
    "next",
  ]);
  expect(foundCards(views.two_to_go)).toEqual([]);
});

it("keeps closing at least half an hour after opening", () => {
  const usual = { start: "10:00", end: "19:00" };
  expect(moveHours(usual, "start", 20 * 60)).toEqual({
    start: "20:00",
    end: "20:30",
  });
  expect(moveHours(usual, "end", 6 * 60)).toEqual({
    start: "06:00",
    end: "06:30",
  });
  expect(moveHours(usual, "start", 23 * 60)).toEqual({
    start: "22:30",
    end: "23:00",
  });
});

it("says hours and days as people do", () => {
  expect(dayWords([0, 1, 2, 3, 4, 5])).toBe("Monday to Saturday");
  expect(dayWords([0, 2, 4])).toBe("Monday, Wednesday and Friday");
  expect(dayWords([0, 1, 2, 3, 4, 5, 6])).toBe("Every day");
  expect(dayWords([5, 6])).toBe("Saturday and Sunday");
  expect(hourWords({ days: [0, 1, 2], start: "10:00", end: "19:30" })).toBe(
    "Monday to Wednesday, 10 am to 7:30 pm",
  );
});

it("says one price for several lines", () => {
  const plain = (words: string) => words.replace(/\u00a0/g, " ");
  const line = (low: number, high: number | null) => ({
    name: "",
    low,
    high,
    count: "once" as const,
  });
  expect(plain(spanWords([line(6500000, 8500000)]))).toBe("₹65 to 85 lakh");
  expect(plain(spanWords([line(6500000, null), line(12000000, null)]))).toBe(
    "₹65 lakh to 1.2 crore",
  );
  expect(spanWords([])).toBe("");
});

it("finds the card a tried question is about", () => {
  const view = views.two_to_go;
  expect(cardFor("What is the price of 2 BHK?", view)).toEqual({
    place: "price",
  });
  expect(cardFor("Are you open on Sunday?", view)).toEqual({ place: "hours" });
  expect(cardFor("is parking included", view)).toEqual({
    place: "facts",
    question: "Is parking included?",
  });
  expect(cardFor("Do you take cards", view)).toEqual({
    place: "facts",
    question: "Do you take cards",
  });
  expect(cardOf(view, "price")?.id).toBe("price");
});
