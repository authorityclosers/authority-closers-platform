import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { everyWhileSeen } from "./while-seen";

let seen: DocumentVisibilityState = "visible";
const look = (next: DocumentVisibilityState) => {
  seen = next;
  document.dispatchEvent(new Event("visibilitychange"));
};

beforeEach(() => {
  vi.useFakeTimers();
  seen = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => seen);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("beats while the page is seen and rests while it is hidden", () => {
  const run = vi.fn();
  const stop = everyWhileSeen(run, 1000);
  vi.advanceTimersByTime(2000);
  expect(run).toHaveBeenCalledTimes(2);
  look("hidden");
  vi.advanceTimersByTime(60_000);
  expect(run).toHaveBeenCalledTimes(2);
  // Seen again: once at once, not sixty times.
  look("visible");
  expect(run).toHaveBeenCalledTimes(3);
  vi.advanceTimersByTime(1000);
  expect(run).toHaveBeenCalledTimes(4);
  stop();
  vi.advanceTimersByTime(5000);
  look("hidden");
  look("visible");
  expect(run).toHaveBeenCalledTimes(4);
});

it("a short look away with no beat missed asks nothing", () => {
  const run = vi.fn();
  const stop = everyWhileSeen(run, 1000);
  look("hidden");
  vi.advanceTimersByTime(500);
  look("visible");
  expect(run).not.toHaveBeenCalled();
  stop();
});
