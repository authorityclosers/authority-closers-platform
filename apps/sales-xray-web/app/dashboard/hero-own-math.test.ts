import { expect, it } from "vitest";

import type { LibrarySubmission } from "../acquisition-client";
import type { CallActivity, CallSummary } from "./dashboard-data";
import { ownWords } from "./hero-own";
import { ownCalls, ownDone, ownStairs, ownWeek } from "./hero-own-math";

const summary = (
  total: number,
  completed: number,
  processing = 0,
): CallSummary => ({ total, completed, processing, needsAttention: 0 });
const activity = (...last: number[]): CallActivity => ({
  timezone: "Asia/Kolkata",
  days: Array.from({ length: 30 }, (_, index) => ({
    date: `2026-12-${String(index + 1).padStart(2, "0")}`,
    analysed: last[index - (30 - last.length)] ?? 0,
    analysedSeconds: 0,
  })),
  analysedLast30Days: last.reduce((sum, count) => sum + count, 0),
  analysedPrevious30Days: 0,
});
const call = (id: string, createdAt: string) =>
  ({ id, createdAt, hasReport: true }) as LibrarySubmission;

it("says nothing about calls nobody has counted", () => {
  expect(ownCalls(null, activity(1), null)).toBeNull();
});

it("goes call, report, next call, then the week", () => {
  const at = (...given: Parameters<typeof ownCalls>) => {
    const own = ownCalls(...given)!;
    const { head, press, href } = ownWords(own);
    return {
      done: ownDone(own),
      week: Boolean(ownWeek(own)),
      head,
      press,
      href,
    };
  };
  expect(at(summary(0, 0), activity(0), [])).toMatchObject({
    done: 0,
    head: "Your first call",
    press: "Upload a call",
    href: "/analysis/new",
  });
  // The newest call, whatever order the list came in.
  expect(
    at(summary(1, 0, 1), activity(0), [
      call("00000000-0000-4000-8000-000000000001", "2026-12-01T10:00:00Z"),
      call("00000000-0000-4000-8000-000000000002", "2026-12-02T10:00:00Z"),
    ]),
  ).toMatchObject({
    done: 1,
    head: "Nearly ready",
    href: "/analysis/calls/00000000-0000-4000-8000-000000000002/story",
  });
  expect(at(summary(1, 1), activity(1), [])).toMatchObject({
    done: 2,
    week: false,
    head: "Your next call",
  });
  expect(at(summary(4, 3), activity(1, 0, 2), [])).toMatchObject({
    done: 3,
    week: true,
  });
  // A quiet week says so, and only where the week was read.
  expect(at(summary(4, 3), activity(0), []).head).toBe("No new calls");
  expect(at(summary(4, 3), null, []).head).toBe("Your next call");
});

it("stands its seven days, or three steps with the next one lit", () => {
  expect(
    ownStairs(ownCalls(summary(4, 3), activity(1, 0, 2), [])!)?.steps,
  ).toHaveLength(7);
  const steps = ownStairs(ownCalls(summary(1, 0, 1), null, [])!)!.steps;
  expect(steps.map((step) => step.parts[0].kind)).toEqual([
    "won",
    "coming",
    "open",
  ]);
});
