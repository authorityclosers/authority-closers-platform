import { describe, expect, it } from "vitest";

import { amountOf } from "../pipeline/amount";
import { typedAmount as priceAmount } from "../price-talk";
import { moneyGlyphs } from "./money-glyphs";
import {
  bigRupees,
  rupees,
  dayAfter,
  dueWords,
  isUpi,
  rowRupees,
  typedAmount,
  upiLink,
} from "./money-words";

// 26 Dec 2026, half past midnight in India: still the 25th in London.
const NOW = Date.parse("2026-12-25T19:00:00Z");

describe("amounts", () => {
  it("says the big one short, never more than is owed", () => {
    expect(
      [0, 999, 86_000, 100_000, 199_999, 480_000, 12_600_000].map(bigRupees),
    ).toEqual(["₹0", "₹999", "₹86,000", "₹1L", "₹1.9L", "₹4.8L", "₹1.2Cr"]);
  });
  it("shortens a row only where nothing is lost", () => {
    expect([120_000, 121_500, 1_250_000, 86_000].map(rowRupees)).toEqual([
      "₹1.2 L",
      "₹1,21,500",
      "₹12.5 L",
      "₹86,000",
    ]);
  });
  it("reads what people type", () => {
    expect(
      ["1,20,000", "₹ 85000", "1.2 lakh", "50k", "2cr", "Rs. 500/-"].map(
        typedAmount,
      ),
    ).toEqual([120_000, 85_000, 120_000, 50_000, 20_000_000, 500]);
    expect(typedAmount("1,180.50")).toBe(1180.5);
    expect(["", "0", "abc", "12 may", "-5", "999cr"].map(typedAmount)).toEqual(
      Array(6).fill(null),
    );
  });
  it("reads an amount as every other form does", () => {
    expect(
      ["50 thousand", "२.५ लाख", "2 50 000", "₹2.50"].map(typedAmount),
    ).toEqual([50_000, 250_000, 250_000, 2.5]);
    // A comma in no known place: never ten times what was meant.
    for (const text of ["1,5 lakh", "2,50 lakh", "1,2 cr", "2,5", "50 60k"]) {
      expect(typedAmount(text)).toBeNull();
      expect(amountOf(text)).toBeNull();
      expect(priceAmount(text)).toBeNull();
    }
  });
  it("asks for a unit on small Devanagari deals and preserves explicit rupees", () => {
    expect(priceAmount("५०")).toBeNull();
    expect(priceAmount("₹५०")).toBe(50);
    expect(typedAmount("५०")).toBe(50);
    expect(typedAmount("१२,५")).toBeNull();
    expect(typedAmount("12.5,6")).toBeNull();
  });
  it("keeps the paise", () => {
    expect([1180.5, 0.05, 5000, 120_000.1].map(rupees)).toEqual([
      "₹1,180.50",
      "₹0.05",
      "₹5,000",
      "₹1,20,000.10",
    ]);
    // The big one never says more than is owed.
    expect([86_000.9, 99_999.99].map(bigRupees)).toEqual([
      "₹86,000",
      "₹99,999",
    ]);
    expect(rowRupees(8450.5)).toBe("₹8,450.50");
  });
  it("has an outline for every sign of the big one", () => {
    for (const text of ["₹1,234", "₹5.6L", "₹7.8Cr", "₹90L"])
      expect(moneyGlyphs(text).glyphs).toHaveLength(text.length);
  });
});

describe("days", () => {
  const row = { due: null, days_late: 0, promised: null };
  it("counts from today in India", () => {
    expect(dayAfter(0, NOW)).toBe("2026-12-26");
    expect(dayAfter(7, NOW)).toBe("2027-01-02");
  });
  it("says what matters, and a promise ahead instead", () => {
    const say = (more: object) => dueWords({ ...row, ...more }, NOW).text;
    expect(say({})).toBe("no day set");
    expect(say({ due: "2026-12-14", days_late: 12 })).toBe("12 days late");
    expect(say({ due: "2026-12-26" })).toBe("today");
    expect(say({ due: "2026-12-29" })).toBe("in 3 days");
    expect(
      say({ due: "2026-12-14", days_late: 12, promised: "2026-12-29" }),
    ).toBe("promised 29 Dec");
    // A promise that was not kept says nothing more: they are late.
    expect(
      say({ due: "2026-12-14", days_late: 12, promised: "2026-12-20" }),
    ).toBe("12 days late");
  });
});

describe("UPI", () => {
  it("makes the link any UPI app opens, for exactly this amount", () => {
    const link = upiLink({
      upi: "fictional.homes@okbank",
      payee: "Fictional Homes & Co",
      amount: 85_500,
    });
    expect(link).toBe(
      "upi://pay?pa=fictional.homes@okbank&pn=Fictional%20Homes%20%26%20Co&am=85500.00&cu=INR",
    );
  });
  it("knows an address from a mail", () => {
    expect(isUpi("fictional@okbank")).toBe(true);
    expect(isUpi("pay@fictional.example")).toBe(false);
    expect(isUpi("9811100011")).toBe(false);
  });
});
