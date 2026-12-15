import { expect, it } from "vitest";

import { stageOnce } from "./outcome";

it("lists each stage once and marks the ones the call came back to", () => {
  // Zoya Chavan's call (UX review, 16 Dec 2026): scope again after the objection.
  expect(
    stageOnce([
      "Opening",
      "Scope and price",
      "Scope and fit",
      "Risk and objection",
      "Scope and fit",
      "Follow-up Set",
    ]),
  ).toEqual([
    { name: "Opening", again: false },
    { name: "Scope and price", again: false },
    { name: "Scope and fit", again: true },
    { name: "Risk and objection", again: false },
    { name: "Follow-up Set", again: false },
  ]);
  expect(stageOnce([])).toEqual([]);
});
