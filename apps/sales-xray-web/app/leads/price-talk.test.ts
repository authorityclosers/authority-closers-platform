import { describe, expect, it } from "vitest";

import type { Fact } from "../call-engine/call-data-client";
import { eventText } from "./event-text";
import type { LeadEvent } from "./leads-client";
import {
  bareNumber,
  heardPrices,
  priceLine,
  priceOf,
  priceWords,
  readBack,
  recordingAsked,
  typedAmount,
  unitChoices,
} from "./price-talk";

describe("an amount as sellers write it", () => {
  it.each([
    ["50k", 50_000],
    ["50 K", 50_000],
    ["2.5 lakh", 250_000],
    ["2.5L", 250_000],
    ["₹3 lacs", 300_000],
    ["1 cr", 10_000_000],
    ["1.25 crore", 12_500_000],
    ["Rs. 60,000", 60_000],
    ["50,000/-", 50_000],
    ["2,50,000 rupees", 250_000],
    ["50 thousand", 50_000],
    ["50 hazar", 50_000],
    ["2 लाख", 200_000],
    ["50 हज़ार", 50_000],
    ["1 करोड़", 10_000_000],
    ["₹500", 500],
    ["1500", 1_500],
    ["2 50 000", 250_000],
    ["250,000", 250_000],
    ["5,000 k", 5_000_000],
    ["1,50,000.50 rs", 150_001],
    ["२.५ लाख", 250_000],
    ["2 कोटी", 20_000_000],
    // One more zero typed after "₹50,000".
    ["₹50,0000", 500_000],
  ])("reads %s", (text, amount) => {
    expect(typedAmount(text)).toBe(amount);
  });

  it.each(["", "abc", "2 to 3 lakh", "2-3 lakh", "0", "-5", "5 dollars"])(
    "never guesses %j",
    (text) => expect(typedAmount(text)).toBeNull(),
  );

  it.each([
    "2,5 lakh",
    "2,50 lakh",
    "1 2 lakh",
    "50 60k",
    "50 60",
    "1,2 cr",
    "2,5",
    "₹2,5",
  ])("makes no amount ten times too big of %j", (text) => {
    expect(typedAmount(text)).toBeNull();
    expect(priceOf({ said: "quoted", text })).toEqual({
      said: "quoted",
      words: text,
    });
  });

  it("asks what ₹2.5 means: nobody quotes three rupees", () => {
    for (const text of ["₹2.5", "Rs 2.5", "rs. 2.5"]) {
      expect(typedAmount(text)).toBeNull();
      expect(unitChoices(bareNumber(text)!)[1].text).toBe("2.5 lakh");
    }
    expect(typedAmount("₹50")).toBe(50);
  });

  it("takes a 0 for no amount", () => {
    for (const text of ["0", "00", "₹0", "0.0", "Rs 0", "-"])
      expect(priceOf({ said: "quoted", text })).toEqual({ said: "quoted" });
  });

  it("asks what a small number alone means", () => {
    // A phone's number keys have no letters: 2.5 is not ₹3.
    for (const text of ["2.5", "50", " 5 "])
      expect(typedAmount(text)).toBeNull();
    expect(bareNumber("1,500")).toBeNull();
    // Half way to 2.5 the choices stay on screen.
    expect(bareNumber("2.")).toBe("2");
    expect(unitChoices("2.5").map((unit) => unit.label)).toEqual([
      "thousand",
      "lakh",
      "crore",
    ]);
    // Each choice reads as one amount.
    expect(unitChoices("50").map((unit) => typedAmount(unit.text))).toEqual([
      50, 50_000, 5_000_000, 500_000_000,
    ]);
  });

  it("says it back in words, never rounded", () => {
    expect(readBack(250_000)).toBe("₹2,50,000 · 2.5 lakh");
    expect(readBack(50_000)).toBe("₹50,000 · 50 thousand");
    expect(readBack(12_500_000)).toBe("₹1,25,00,000 · 1.25 crore");
    expect(readBack(123_456)).toBe("₹1,23,456");
    expect(readBack(500)).toBe("₹500");
    expect(priceWords(250_000)).toBe("₹2.5 lakh");
    expect(priceWords(50_000)).toBe("₹50,000");
    expect(priceWords(10_000_000)).toBe("₹1 crore");
    expect(priceWords(123_456)).toBe("₹1,23,456");
    // What the lead shows can be corrected as it stands.
    for (const amount of [500, 50_000, 123_456, 250_000, 12_500_000])
      expect(typedAmount(priceWords(amount))).toBe(amount);
  });
});

it("sends what was said, and never holds an answer back", () => {
  expect(priceOf({ said: null, text: "50k" })).toBeNull();
  expect(priceOf({ said: "none", text: "50k" })).toEqual({ said: "none" });
  expect(priceOf({ said: "quoted", text: "50k" })).toEqual({
    said: "quoted",
    amount: 50_000,
  });
  expect(priceOf({ said: "budget", text: " 2 to 3 lakh " })).toEqual({
    said: "budget",
    words: "2 to 3 lakh",
  });
  expect(priceOf({ said: "budget", text: "50" })).toEqual({
    said: "budget",
    words: "50",
  });
  expect(priceOf({ said: "budget", text: " " })).toEqual({ said: "budget" });
});

it("reads on the lead and in its history", () => {
  expect(priceLine({ said: "quoted", amount: 250_000 })).toBe(
    "Quoted ₹2.5 lakh",
  );
  expect(priceLine({ said: "budget", words: "2 to 3 lakh" })).toBe(
    "Budget “2 to 3 lakh”",
  );
  expect(priceLine({ said: "none" })).toBeNull();
  expect(priceLine({ said: "removed" })).toBeNull();
  expect(priceLine(null)).toBeNull();
  const event = (more: Partial<LeadEvent>) =>
    eventText({ actor_name: "Asha", ...more } as LeadEvent);
  const answer = {
    kind: "result",
    connected: true,
    stage_label: "Interested",
    note: "Wants two rooms",
  } as const;
  expect(
    event({ ...answer, price: { said: "quoted", amount: 250_000 } }).detail,
  ).toBe("Quoted ₹2.5 lakh · Wants two rooms");
  // "No" is no news.
  expect(event({ ...answer, price: { said: "none" } }).detail).toBe(
    "Wants two rooms",
  );
  expect(
    event({
      kind: "edited",
      changed: ["price"],
      price: { said: "quoted", amount: 225_000 },
    }),
  ).toEqual({
    title: "Asha changed the price",
    detail: "Quoted ₹2.25 lakh",
  });
  expect(
    event({ kind: "edited", changed: ["price"], price: { said: "removed" } })
      .title,
  ).toBe("Asha took the price off");
});

const fact = (more: {
  type?: string;
  value?: Record<string, unknown>;
  quote?: string;
  call?: string;
  status?: Fact["status"];
}): Fact =>
  ({
    type: more.type ?? "money.price_quoted",
    status: more.status ?? "kept",
    value: {
      interval_shape: "point",
      approximation: "exact",
      lower: "250000",
      upper: "250000",
      currency_code: "INR",
      ...more.value,
    },
    evidence: more.quote === "" ? [] : [{ quote: more.quote ?? "Dhai lakh" }],
    call: { recording_id: "r", submission_id: more.call ?? "call-1", at: "" },
  }) as unknown as Fact;

describe("what the call's report heard", () => {
  it("offers one rupee amount with the words it came from", () => {
    expect(heardPrices([fact({ quote: "It is  2.5 lakh in all" })])).toEqual([
      {
        said: "quoted",
        amount: 250_000,
        quote: "It is 2.5 lakh in all",
        submissionId: "call-1",
      },
    ]);
    expect(heardPrices([fact({ type: "money.budget" })])[0].said).toBe(
      "budget",
    );
  });

  it.each([
    ["a range", { value: { interval_shape: "range", upper: "300000" } }],
    ["another currency", { value: { currency_code: "USD" } }],
    ["so much a month", { value: { period: "month" } }],
    ["an instalment", { value: { cadence: "monthly" } }],
    ["a count of things", { value: { currency_code: null, unit: "people" } }],
    ["no amount", { value: { lower: undefined } }],
    ["no words behind it", { quote: "" }],
    ["one the seller refused", { status: "rejected" as const }],
    ["another fact", { type: "company.revenue" }],
  ])("never offers %s", (_, more) => {
    expect(heardPrices([fact(more)])).toEqual([]);
  });

  it("offers nothing of another call, and each amount once", () => {
    const facts = [fact({}), fact({}), fact({ call: "call-2" })];
    expect(heardPrices(facts, "call-2")).toHaveLength(1);
    expect(heardPrices(facts, "call-3")).toEqual([]);
    expect(heardPrices(facts)).toHaveLength(1);
  });

  it("is about the call being answered, not an older one", () => {
    const call = (more: Partial<LeadEvent>) =>
      ({ kind: "call", submission_id: null, ...more }) as LeadEvent;
    const old = call({ submission_id: "old", app_call_id: "a" });
    const answered = { kind: "result" } as LeadEvent;
    expect(recordingAsked([old])).toBe("old");
    expect(recordingAsked([answered, old])).toBeNull();
    expect(
      recordingAsked([{ ...answered, answer_undone: true } as LeadEvent, old]),
    ).toBe("old");
    // The phone's call is not logged or not recorded yet.
    expect(recordingAsked([old], "b")).toBeNull();
    expect(recordingAsked([call({ app_call_id: "b" }), old], "b")).toBeNull();
    expect(recordingAsked([])).toBeNull();
  });
});
