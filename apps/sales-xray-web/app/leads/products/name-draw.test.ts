import { expect, it } from "vitest";

import {
  firstLetters,
  fitName,
  letters,
  outside,
  place,
  quietCorner,
  shorter,
  type Box,
  type Measure,
} from "./name-draw";

// Each letter as wide as it is high: enough to reckon with.
const measure: Measure = (_, text) => ({
  left: 0,
  right: letters(text) * 100 || 1,
  up: 80,
  down: 20,
});
const cover = {
  font: "book" as const,
  align: "center" as const,
  box: [1000, 5000, 8000, 1000] as Box,
  letters: 40,
  big: 1000,
  small: 200,
};
const on = { width: 1000, height: 1000 };

it("counts letters as a person does, a joined one once", () => {
  expect(letters("श्री")).toBe(1);
  expect(letters("क्ष")).toBe(1);
  expect(letters("मित्र मंडळ")).toBe(6);
  expect(letters("Asha B")).toBe(6);
  expect(firstLetters("श्रीमती", 1)).toBe("श्री");
  expect(firstLetters("मित्र", 1)).toBe("मि");
});

it("makes a long name smaller, then says it is too long", () => {
  expect(fitName(measure, "Asha", cover, on).placed?.size).toBe(100);
  expect(fitName(measure, "A".repeat(20), cover, on).placed?.size).toBe(40);
  expect(fitName(measure, "A".repeat(40), cover, on).placed?.size).toBe(20);
  expect(fitName(measure, "A".repeat(41), cover, on)).toEqual({
    placed: null,
    most: 40,
  });
  expect(
    fitName(measure, "A".repeat(30), { ...cover, small: 400 }, on),
  ).toEqual({ placed: null, most: 20 });
  expect(fitName(measure, "A".repeat(9), { ...cover, letters: 8 }, on)).toEqual(
    { placed: null, most: 8 },
  );
});

it("stands whole inside its place, on each side", () => {
  const ink = { left: 10, right: 190, up: 80, down: 20 };
  const box: Box = [1000, 1000, 5000, 1000];
  for (const [align, from] of [
    ["left", 100],
    ["center", 250],
    ["right", 400],
  ] as const) {
    const at = place(ink, box, align, on);
    expect(at.size).toBe(100);
    expect(at.x - 10).toBe(from);
    expect(at.y).toBe(180);
  }
});

it("offers a shorter form and never a cut one", () => {
  const under = (most: number) => (text: string) => letters(text) <= most;
  expect(shorter("Fictional Traders Private Limited", under(27))).toEqual([
    "Fictional Traders Pvt. Ltd.",
    "Fictional Traders",
  ]);
  expect(shorter("Asha and Sons of Nowhere", under(12))).toEqual(["Asha"]);
  expect(shorter("कल्पित मित्र मंडळ, पुणे", under(14))).toEqual([
    "कल्पित मित्र मंडळ",
    "कल्पित मित्र",
  ]);
  expect(shorter("Supercalifragilistic", under(5))).toEqual([]);
});

it("keeps Preview away from what is written, and the safe area safe", () => {
  expect(quietCorner([[0, 8000, 10000, 1000]], on)).toBe("top-right");
  expect(quietCorner([[0, 200, 10000, 1000]], on)).toBe("bottom-right");
  const parts = { box: cover.box, logo: null, lines: [], safe: null };
  expect(outside(parts)).toBe(false);
  expect(outside({ ...parts, safe: [2000, 0, 8000, 10000] })).toBe(true);
});
