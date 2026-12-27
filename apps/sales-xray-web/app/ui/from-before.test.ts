import { expect, it } from "vitest";

import { beforeNote, whenWords } from "./from-before";

it("names the day an answer is from, by India's day", () => {
  const now = Date.parse("2026-12-26T00:20:00+05:30");
  const at = (time: string) => whenWords(Date.parse(`${time}+05:30`), now);
  expect(at("2026-12-26T00:05:00")).toBe("today, 12:05\u00a0am");
  // Fifteen minutes ago, and yesterday.
  expect(at("2026-12-25T23:50:00")).toBe("yesterday, 11:50\u00a0pm");
  expect(at("2026-12-23T18:40:00")).toBe("Wed, 6:40\u00a0pm");
  expect(beforeNote(Date.now())).toMatch(
    /^What you see is from today, \d+:\d\d\u00a0[ap]m\.$/,
  );
});
