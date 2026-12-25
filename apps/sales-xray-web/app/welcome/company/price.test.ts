import { expect, it } from "vitest";

import {
  boardWords,
  emptyPrice,
  press,
  priceAnswer,
  priceOf,
  priceWords,
  rupees,
  type Key,
  type Price,
  type Unit,
} from "./price";

const typed = (keys: string, unit: Unit = null): Price =>
  keys
    .split(" ")
    .reduce((price, key) => press(price, key as Key), emptyPrice(unit));

it("types an amount and a range the way people say them", () => {
  expect(priceWords(typed("6 5", "lakh"), "once")).toBe("₹65 lakh");
  expect(priceWords(typed("6 5 to 8 5", "lakh"), "once")).toBe(
    "₹65 to 85 lakh",
  );
  expect(priceWords(typed("8 5 to 1 . 2 crore", "lakh"), "once")).toBe(
    "₹85 lakh to 1.2 crore",
  );
  expect(priceWords(typed("9 0 0 0"), "month")).toBe("₹9,000 a month");
  expect(priceWords(typed("1 2 5 0 0 to 1 8 0 0 0"), "year")).toBe(
    "₹12,500 to 18,000 a year",
  );
  expect(priceWords(emptyPrice("lakh"), "once")).toBe("");
  expect(priceWords(typed("1 2 5 0 . 5", "crore"), "once")).toBe(
    "₹1,250.5 crore",
  );
});

it("keeps an amount and its unit on one line of the model's board", () => {
  const lines = (keys: string) =>
    boardWords(typed(keys, "lakh"), "once").split(" ");
  expect(lines("8 5 to 1 . 2 crore")).toEqual([
    "₹85\u00a0lakh",
    "to\u00a01.2\u00a0crore",
  ]);
  expect(lines("6 5 to 8 5")).toEqual(["₹65", "to\u00a085\u00a0lakh"]);
});

it("saves whole rupees", () => {
  expect(priceAnswer(typed("6 5 to 8 5", "lakh"), "once")).toEqual({
    low: 6_500_000,
    high: 8_500_000,
    count: "once",
  });
  expect(priceAnswer(typed("1 . 2 5", "crore"), "once")).toEqual({
    low: 12_500_000,
    count: "once",
  });
  // "to" with nothing after it is one amount.
  expect(priceAnswer(typed("6 5 to", "lakh"), "once")).toEqual({
    low: 6_500_000,
    count: "once",
  });
  expect(priceAnswer(emptyPrice(null), "once")).toBeNull();
});

it("says that the second amount is lower, and saves nothing", () => {
  expect(priceAnswer(typed("8 5 to 6 5", "lakh"), "once")).toBe(
    "The second amount is lower.",
  );
});

it("leaves the amount alone when a key makes no sense", () => {
  const start = emptyPrice(null);
  expect(press(start, "to")).toBe(start);
  // Half a rupee is no price; half a lakh is.
  const whole = typed("1 2 5 0 0");
  expect(press(whole, ".")).toBe(whole);
  expect(rupees(typed("2 . 5", "lakh").low)).toBe(250_000);
  // A third digit after the point, and more than the server takes.
  const fine = typed("1 . 2 5", "crore");
  expect(press(fine, "5")).toBe(fine);
  const most = typed("1 0 0 0 0 0", "crore");
  expect(press(most, "0")).toBe(most);
  expect(typed("0 0 7")).toEqual(typed("7"));
});

it("turns a unit off again and takes keys back, the range too", () => {
  expect(typed("5 lakh").low.unit).toBe("lakh");
  expect(typed("5 lakh lakh").low.unit).toBeNull();
  expect(typed("5 lakh lakh crore").low).toMatchObject({
    digits: "5",
    unit: "crore",
  });
  expect(typed("6 5 to 8 back back", "lakh")).toEqual(typed("6 5", "lakh"));
});

it("puts a saved answer back on the pad", () => {
  expect(priceOf(6_500_000, 8_500_000)).toMatchObject({
    low: { digits: "65", unit: "lakh" },
    high: { digits: "85", unit: "lakh" },
  });
  expect(priceOf(12_000_000, null).low).toEqual({
    digits: "1.2",
    unit: "crore",
  });
  expect(priceOf(9_000, null)).toEqual(typed("9 0 0 0"));
  // Odd rupees stay as they were typed.
  expect(priceOf(123_457, null).low).toEqual({ digits: "123457", unit: null });
});

it("knows the whole sum in rupees while Lakh is pressed", () => {
  const whole = typed("4 5 0 0 0 0 0", "lakh");
  expect(priceWords(whole, "once")).toBe("₹45 lakh");
  expect(priceAnswer(whole, "once")).toEqual({ low: 4_500_000, count: "once" });
  expect(whole.low.unit).toBeNull();
  expect(rupees(typed("8 0 0 0", "lakh").low)).toBe(8_000);
  // One figure too many, taken back: it is lakh again.
  expect(typed("6 5 0 0 back back", "lakh")).toEqual(typed("6 5", "lakh"));
  // Lakh after the whole sum says the same sum.
  expect(typed("4 5 0 0 0 0 0 lakh").low).toMatchObject({
    digits: "45",
    unit: "lakh",
  });
  expect(typed("1 2 3 4 5 6 7 crore")).toEqual(typed("1 2 3 4 5 6 7"));
});

it("gives a range said with one unit that unit on both ends", () => {
  const range = (keys: string) => priceAnswer(typed(keys), "once");
  expect(range("1 to 2 lakh")).toEqual({
    low: 100_000,
    high: 200_000,
    count: "once",
  });
  expect(range("1 to lakh 2")).toEqual(range("1 to 2 lakh"));
  expect(range("6 5 to 2 crore")).toEqual({
    low: 6_500_000,
    high: 20_000_000,
    count: "once",
  });
  // A whole sum stays what it is.
  expect(range("9 0 0 0 0 to 1 lakh")).toEqual({
    low: 90_000,
    high: 100_000,
    count: "once",
  });
  expect(range("5 0 to 2 lakh")).toBe("The first amount is too small.");
});

it("takes the unit said last for a unit nobody chose", () => {
  const range = (keys: string) => priceAnswer(typed(keys, "lakh"), "once");
  // Lakh was only given by the question: "1.5 to 2 crore" is no 1.5 lakh.
  const crores = { low: 15_000_000, high: 20_000_000, count: "once" };
  expect(range("1 . 5 to 2 crore")).toEqual(crores);
  expect(range("1 . 5 to crore 2")).toEqual(crores);
  expect(range("9 0 to 1 crore")).toEqual({
    low: 9_000_000,
    high: 10_000_000,
    count: "once",
  });
  // A unit that was tapped stays.
  expect(range("5 lakh to 2 0 crore")).toMatchObject({ low: 500_000 });
  expect(range("lakh 5 to 2 0 crore")).toMatchObject({ low: 500_000 });
});

it("keeps lakh when Lakh is said after the figures", () => {
  expect(priceWords(typed("6 5 lakh", "lakh"), "once")).toBe("₹65 lakh");
  expect(priceWords(typed("6 5 to 8 5 lakh", "lakh"), "once")).toBe(
    "₹65 to 85 lakh",
  );
  expect(priceWords(typed("crore 1 . 2 crore", "lakh"), "once")).toBe(
    "₹1.2 crore",
  );
});

it("takes the point before the unit, and waits for the unit", () => {
  expect(priceWords(typed("1 . 5 crore"), "once")).toBe("₹1.5 crore");
  expect(priceWords(typed(". 5 lakh"), "once")).toBe("₹50,000");
  expect(priceWords(typed("1 . 5"), "once")).toBe("");
  expect(priceAnswer(typed("1 . 5"), "once")).toBe("Tap Lakh or Crore.");
  expect(priceAnswer(typed("5 0 0 0 to 1 . 5"), "once")).toBe(
    "Tap Lakh or Crore.",
  );
});
