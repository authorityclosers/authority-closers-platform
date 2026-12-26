import { expect, it, vi } from "vitest";

import { fullDay } from "./scope-row";

// 26 Dec 2026: the server and the browser each wrote Home's date their own way.
it("says the day in the same words with either system's comma", () => {
  const parts = Intl.DateTimeFormat.prototype.formatToParts;
  const day = new Date("2026-12-26T06:00:00Z");
  expect(fullDay(day)).toBe("Saturday, 26 December 2026");
  const other = vi
    .spyOn(Intl.DateTimeFormat.prototype, "formatToParts")
    .mockImplementation(function (this: Intl.DateTimeFormat, date) {
      return parts
        .call(this, date)
        .map((piece) =>
          piece.value === ", " ? { ...piece, value: " " } : piece,
        );
    });
  expect(fullDay(day)).toBe("Saturday, 26 December 2026");
  other.mockRestore();
});
