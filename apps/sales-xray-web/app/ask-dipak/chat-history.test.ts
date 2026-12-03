import { expect, it } from "vitest";
import { historyGroup } from "./chat-history";
import { parseView, viewHref } from "./nav";

it("groups by local calendar day, including a midnight boundary", () => {
  const now = new Date(2026, 11, 3, 0, 10);
  expect(historyGroup(new Date(2026, 11, 3).toISOString(), now)).toBe("Today");
  expect(historyGroup(new Date(2026, 11, 2, 23, 55).toISOString(), now)).toBe(
    "Yesterday",
  );
  expect(historyGroup(new Date(2026, 10, 29).toISOString(), now)).toBe(
    "Previous 7 days",
  );
  expect(historyGroup(new Date(2026, 10, 22).toISOString(), now)).toBe(
    "Earlier",
  );
});

it("keeps a stable direct history route without claiming a lesson ID", () => {
  expect(viewHref({ kind: "history" })).toBe("/ask-dipak?view=history");
  expect(parseView(new URLSearchParams("view=history"))).toEqual({
    kind: "history",
  });
  expect(parseView(new URLSearchParams("view=history&lesson=PB03"))).toEqual({
    kind: "lesson",
    id: "PB03",
  });
});
