// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  afterFirstPaint,
  FIRST_PAINT_WAIT_MS,
  firstPaint,
  firstPaintDone,
  markFirstPaint,
  holdsFirstReads,
  resetFirstPaintForTests,
} from "./after-first-paint";

beforeEach(() => {
  vi.useFakeTimers();
  resetFirstPaintForTests(false);
});
afterEach(() => {
  resetFirstPaintForTests(true);
  vi.useRealTimers();
});

it("holds a read until the page's first rows are drawn, then runs it once the browser is idle", () => {
  const read = vi.fn();
  afterFirstPaint(read);
  vi.advanceTimersByTime(1000);
  expect(read).not.toHaveBeenCalled();
  expect(firstPaintDone()).toBe(false);
  markFirstPaint();
  expect(firstPaintDone()).toBe(true);
  // Not inside the paint's own task: the next idle moment (or frame).
  expect(read).not.toHaveBeenCalled();
  vi.advanceTimersByTime(500);
  expect(read).toHaveBeenCalledTimes(1);
  // A second mark changes nothing.
  markFirstPaint();
  vi.advanceTimersByTime(500);
  expect(read).toHaveBeenCalledTimes(1);
});

it("runs a read at once after the first paint (polls and later reads never wait)", () => {
  markFirstPaint();
  const read = vi.fn();
  afterFirstPaint(read);
  expect(read).toHaveBeenCalledTimes(1);
});

it("lets the reads go after FIRST_PAINT_WAIT_MS when no page says it has drawn", () => {
  const read = vi.fn();
  afterFirstPaint(read);
  vi.advanceTimersByTime(FIRST_PAINT_WAIT_MS - 1);
  expect(read).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(firstPaintDone()).toBe(true);
  vi.advanceTimersByTime(500);
  expect(read).toHaveBeenCalledTimes(1);
});

it("never starts a read cancelled before the paint, nor one cancelled while waiting for idle", () => {
  const early = vi.fn();
  const idle = vi.fn();
  const kept = vi.fn();
  afterFirstPaint(early)();
  const cancelIdle = afterFirstPaint(idle);
  afterFirstPaint(kept);
  markFirstPaint();
  cancelIdle();
  vi.advanceTimersByTime(500);
  expect(early).not.toHaveBeenCalled();
  expect(idle).not.toHaveBeenCalled();
  expect(kept).toHaveBeenCalledTimes(1);
});

it("keeps the order reads asked in, and resolves the promise form too", async () => {
  const order: string[] = [];
  afterFirstPaint(() => order.push("recents"));
  afterFirstPaint(() => order.push("badge"));
  const promised = firstPaint().then(() => order.push("telemetry"));
  markFirstPaint();
  await vi.advanceTimersByTimeAsync(500);
  await promised;
  expect(order).toEqual(["recents", "badge", "telemetry"]);
});

it("holds the first extra reads on Leads only; a call report and every other page read at once", () => {
  expect(holdsFirstReads("/leads")).toBe(true);
  expect(holdsFirstReads("/leads/")).toBe(true);
  expect(holdsFirstReads("/app/leads")).toBe(true);
  expect(holdsFirstReads("/")).toBe(false);
  expect(holdsFirstReads("/analysis/abc")).toBe(false);
  expect(holdsFirstReads("/review-fixture/report")).toBe(false);
  expect(holdsFirstReads("/leadership")).toBe(false);
});
