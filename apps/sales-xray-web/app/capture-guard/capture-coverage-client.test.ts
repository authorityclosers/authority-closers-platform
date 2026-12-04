import { expect, it } from "vitest";
import { parseCaptureCoverage } from "./capture-coverage-client";
const value = {
  periods: [7, 30, 90].map((days) => ({
    days,
    answered: 2,
    found: 1,
    rate: 50,
  })),
  truncated: false,
  notes: { unmatched_calls: 0, dials_without_outcome: 0, no_sync_24h: false },
};
it("accepts found coverage including an empty denominator", () => {
  expect(parseCaptureCoverage(value)).toEqual(value);
  const empty = {
    ...value,
    periods: [7, 30, 90].map((days) => ({
      days,
      answered: 0,
      found: 0,
      rate: null,
    })),
  };
  expect(parseCaptureCoverage(empty)).toEqual(empty);
});
it("rejects invalid or impossible coverage so it cannot promise a capture rate", () => {
  for (const raw of [
    null,
    {},
    { ...value, notes: null },
    { ...value, periods: [] },
    { ...value, periods: value.periods.map((p) => ({ ...p, found: 3 })) },
    { ...value, periods: value.periods.map((p) => ({ ...p, rate: NaN })) },
  ])
    expect(parseCaptureCoverage(raw)).toBeNull();
});
