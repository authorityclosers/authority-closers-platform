import { expect, it } from "vitest";

import { formsWords, runWords } from "./meta-setup";

// Owner's dev reports #2 and #3 (26 Oct 2026): older leads say what was found.
it("says what a run of older leads found, not only what was new", () => {
  expect(runWords(null)).toBeNull();
  expect(runWords({ state: "running", seen: 40, created: 2, here: 38 })).toBe(
    "Bringing in older leads… 40 leads read: 2 new, 38 already in your leads so far",
  );
  expect(runWords({ state: "done", seen: 102, created: 2, here: 100 })).toBe(
    "Older leads, last 90 days: 102 leads read: 2 new, 100 already in your leads",
  );
  expect(runWords({ state: "done", seen: 0, created: 0, here: 0 })).toBe(
    "Older leads: Meta has none from the last 90 days",
  );
  expect(runWords({ state: "blocked", seen: 0, created: 0, here: 0 })).toBe(
    "Older leads stopped: see the Page's problem",
  );
});

it("says which forms bring a Page's leads in", () => {
  const page = {
    pageId: "101",
    name: "Fictional Homes",
    active: true,
    received: 0,
    lastPulledAt: null,
    problem: null,
  };
  const form = { id: "f1", name: "Site visit", status: "ACTIVE" };
  expect(formsWords({ ...page, forms: "all", formsCovered: [form] })).toBe(
    "All forms, new ones too",
  );
  expect(formsWords({ ...page, forms: ["f1"], formsCovered: [form] })).toBe(
    "Forms: Site visit",
  );
  expect(formsWords({ ...page, forms: ["f1", "f2"], formsCovered: [] })).toBe(
    "2 forms picked",
  );
});
