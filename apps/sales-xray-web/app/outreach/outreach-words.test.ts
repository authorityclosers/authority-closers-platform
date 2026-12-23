import { expect, it } from "vitest";

import { whenParts } from "./outreach-words";

const now = Date.parse("2026-12-23T09:30:00Z");

// Day and time stand under each other where the column is narrow, so each
// part comes by itself (23 Dec 2026: "22 Dec, 4:…" was cut).
it("says a message's day and time apart, today and yesterday in words", () => {
  expect(whenParts("2026-12-23T09:00:00Z", now)).toEqual({
    day: "Today",
    comma: "",
    clock: "2:30\u00a0pm",
  });
  expect(whenParts("2026-12-22T09:00:00Z", now).day).toBe("Yesterday");
  // The team's day, not the clock's: just after midnight in India.
  expect(whenParts("2026-12-22T18:45:00Z", now).day).toBe("Today");
  expect(whenParts("2026-12-11T09:00:00Z", now)).toEqual({
    day: "11 Dec",
    comma: ",",
    clock: "2:30\u00a0pm",
  });
});
