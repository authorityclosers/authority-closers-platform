import { expect, it } from "vitest";

import { saleText } from "./sale-text";

it("says each thing that happened to a sale in one line", () => {
  const sale = (did: string) => ({ did, words: "Fictional Lamp", amount: 900 });
  expect(saleText("Rahul", sale("wants"))).toEqual({
    title: "Rahul put in what they want",
    detail: "Fictional Lamp, ₹900",
  });
  expect(saleText("Rahul", sale("offered")).title).toBe("Rahul sent an offer");
  expect(saleText("Rahul", sale("link")).title).toBe(
    "Rahul asked them to pay ₹900",
  );
  // Nobody pressed anything: the money came by itself, and the stage with it.
  expect(saleText("", sale("paid"), "Won")).toEqual({
    title: "They paid ₹900",
    detail: "Fictional Lamp, Won",
  });
  expect(saleText("", sale("back")).title).toBe("₹900 was given back");
  expect(saleText("Rahul", sale("wants_none"))).toEqual({
    title: "Rahul took off what they want",
  });
});

it("shows money in another currency and says it isn't counted", () => {
  expect(
    saleText("", { did: "other", words: "USD 25.00 · Lamp", amount: null }),
  ).toEqual({
    title: "They paid in another currency",
    detail: "USD 25.00 · Lamp. Not counted",
  });
});
