import { expect, it } from "vitest";

import {
  amount,
  exactly,
  isExact,
  type LeadCounts,
  moneyIn,
  noneComing,
  rupees,
} from "./money-math";

/** The rupees behind "₹2.85 L", "₹1.2 Cr" or "₹45,000". */
const read = (text: string) => {
  const [, number, unit] = /^₹([\d.,]+)(?: (L|Cr))?$/.exec(text)!;
  const value = Number(number!.replaceAll(",", ""));
  return Math.round(
    value * (unit === "Cr" ? 10_000_000 : unit === "L" ? 100_000 : 1),
  );
};

// The partner's own case: 24 late, 9 of them not connected as well.
it("makes ₹1.2 L of 24 late leads, nine of them not connected too", () => {
  const { slipping, coming } = moneyIn({
    all: { not_connected: 9, interested: 8, follow_up: 6, new: 1 },
    late: { not_connected: 9, interested: 8, follow_up: 6, new: 1 },
  });
  expect(slipping).toEqual({
    worth: 120_000,
    leads: 24,
    notConnected: 9,
    late: 24,
    both: 9,
  });
  expect(amount(slipping.worth)).toBe("₹1.2 L");
  // Every interested and follow-up lead is late: that is why nothing is left.
  expect(coming).toMatchObject({ worth: 0, leads: 0, late: 14 });
  expect(noneComing(coming)).toBe(
    "All 14 leads are late, so they count under Slipping away.",
  );
});

it.each([
  [{ interested: 8, followUp: 0 }, "All 8 interested leads are late"],
  [{ interested: 0, followUp: 2 }, "Both follow-up leads are late"],
  [{ interested: 1, followUp: 0 }, "Your one interested lead is late"],
  [{ interested: 0, followUp: 0 }, "No lead is Interested or in Follow-up yet"],
])("says why nothing can still come: %o", (counts, words) => {
  expect(noneComing({ worth: 0, leads: 0, late: 0, ...counts })).toContain(
    words,
  );
});

const LEADS: LeadCounts[] = [
  { all: {}, late: {} },
  {
    all: { new: 3, not_connected: 40, interested: 30, follow_up: 20 },
    late: { new: 3, not_connected: 6, interested: 4, follow_up: 10 },
  },
  {
    all: { not_connected: 199, interested: 7, follow_up: 81 },
    late: { not_connected: 1, follow_up: 81 },
  },
  {
    all: { new: 2_311, not_connected: 1_207, interested: 333, follow_up: 901 },
    late: { new: 977, not_connected: 1_111, interested: 12, follow_up: 77 },
  },
  // A list that changed between its two reads.
  { all: { interested: 2, not_connected: 1 }, late: { interested: 5, new: 1 } },
];

it("adds up as written, for every set of leads, price and rate", () => {
  for (const counts of LEADS)
    for (const deal of [null, 500, 45_000, 75_000, 123_456, 9_900_000])
      for (const wins of [null, 1, 5, 7, 33, 100]) {
        const money = moneyIn(counts, deal, wins);
        const { slipping, coming } = money;
        expect(slipping.late + slipping.notConnected - slipping.both).toBe(
          slipping.leads,
        );
        expect(coming.interested + coming.followUp - coming.late).toBe(
          coming.leads,
        );
        expect(coming.leads).toBeGreaterThanOrEqual(0);
        // Each part is written to the rupee, never rounded.
        expect(read(exactly(money.deal))).toBe(money.deal);
        for (const { leads, worth } of [slipping, coming]) {
          expect(worth).toBe(
            Math.round((leads * money.wins * money.deal) / 100),
          );
          expect(read(exactly(worth))).toBe(worth);
          // The headline is that amount, or it is said to be a short form.
          if (isExact(worth)) expect(read(amount(worth))).toBe(worth);
          else expect(exactly(worth)).toBe(rupees(worth));
        }
      }
});

it("keeps an amount short, to two places", () => {
  expect(amount(285_000)).toBe("₹2.85 L");
  expect(amount(213_750)).toBe("₹2.14 L");
  expect(exactly(213_750)).toBe("₹2,13,750");
  expect(amount(9_999_800)).toBe("₹1 Cr");
  expect(amount(12_500_000)).toBe("₹1.25 Cr");
  expect(exactly(125_000)).toBe("₹1.25 L");
  expect(amount(95_000)).toBe("₹95,000");
});
