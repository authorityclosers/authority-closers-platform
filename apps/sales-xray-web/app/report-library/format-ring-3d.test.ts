import { expect, it } from "vitest";
import { ringPace } from "./format-ring-3d";

it("turns a wide card's bigger ring slower, so tiles pass at the phone's pace", () => {
  expect(ringPace(3.5)).toBe(1);
  expect(ringPace(7)).toBe(0.5);
  // Tile speed on screen (turn speed times radius) stays the phone's.
  expect(ringPace(7.75) * 7.75).toBeCloseTo(3.5, 5);
  expect(ringPace(2)).toBe(1);
});
