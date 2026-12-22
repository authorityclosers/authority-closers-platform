import { expect, it } from "vitest";

import { shortCount } from "./short-count";

it("keeps a count whole to 9,999, then in thousands, lakhs and crores", () => {
  expect(
    [0, 87, 1284, 9999, 10_000, 45_000, 99_960].map((value) =>
      shortCount(value),
    ),
  ).toEqual(["0", "87", "1,284", "9,999", "10K", "45K", "99.9K"]);
  expect([100_000, 134_500, 9_999_999, 20_000_000].map(shortCount)).toEqual([
    "1 L",
    "1.3 L",
    "99.9 L",
    "2 Cr",
  ]);
});
