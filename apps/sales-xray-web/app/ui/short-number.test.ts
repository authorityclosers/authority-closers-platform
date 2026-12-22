import { expect, it } from "vitest";

import { shortNumber } from "./short-number";

it("writes a big number short, with letters people here read", () => {
  expect(
    [0, 7, 999, 1000, 1071, 1178, 12_500, 117_800, 2_500_000, 34_000_000].map(
      (value) => shortNumber(value),
    ),
  ).toEqual([
    "0",
    "7",
    "999",
    "1K",
    "1.1K",
    "1.2K",
    "12.5K",
    "1.2L",
    "25L",
    "3.4Cr",
  ]);
});

it("steps up to the next letter when rounding reaches it", () => {
  expect(shortNumber(99_980)).toBe("1L");
  expect(shortNumber(9_996_000)).toBe("1Cr");
  expect(shortNumber(99_940)).toBe("99.9K");
});

it("keeps two decimals and a gap for money", () => {
  expect(shortNumber(471_250, 2, " ")).toBe("4.71 L");
  expect(shortNumber(70_000, 2, " ")).toBe("70 K");
  expect(shortNumber(-1500, 2, " ")).toBe("-1.5 K");
});

it("never leaves the letter to the browser", () => {
  const written = Array.from({ length: 200 }, (_, step) =>
    shortNumber(step * step * 937),
  );
  expect(written.filter((text) => /T|M|B/.test(text))).toEqual([]);
});
