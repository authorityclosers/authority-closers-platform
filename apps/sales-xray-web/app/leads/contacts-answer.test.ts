// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { askContacts, CONTACTS_WAIT_MS } from "./contacts-answer";

const person = { name: "Asha Example", phone: "+919999900001" };
beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("hands over who was picked and says nothing else", async () => {
  const picked = vi.fn(),
    silent = vi.fn();
  askContacts(picked, silent, async () => [person]);
  await vi.advanceTimersByTimeAsync(CONTACTS_WAIT_MS + 100);
  expect(picked).toHaveBeenCalledWith([person]);
  expect(silent).not.toHaveBeenCalled();
});

it("says so when the phone opens nothing", async () => {
  const silent = vi.fn();
  askContacts(vi.fn(), silent, () => new Promise(() => undefined));
  await vi.advanceTimersByTimeAsync(CONTACTS_WAIT_MS + 100);
  expect(silent).toHaveBeenCalledTimes(1);
});

it("waits while the phone's own list stands over the page", async () => {
  vi.mocked(document.hasFocus).mockReturnValue(false);
  const picked = vi.fn(),
    silent = vi.fn();
  let answer: (people: (typeof person)[]) => void = () => undefined;
  askContacts(
    picked,
    silent,
    () => new Promise((resolve) => (answer = resolve)),
  );
  await vi.advanceTimersByTimeAsync(30_000);
  expect(silent).not.toHaveBeenCalled();
  answer([person]);
  await vi.advanceTimersByTimeAsync(10);
  expect(picked).toHaveBeenCalledWith([person]);
});

it("says so when the phone says no, and stays quiet after a Cancel", async () => {
  const silent = vi.fn();
  askContacts(vi.fn(), silent, () => Promise.reject(new Error("no")));
  await vi.advanceTimersByTimeAsync(10);
  expect(silent).toHaveBeenCalledTimes(1);
  // Somebody looked at the list and closed it.
  const cancelled = vi.fn();
  askContacts(
    vi.fn(),
    cancelled,
    () => new Promise((resolve) => window.setTimeout(() => resolve([]), 2000)),
  );
  await vi.advanceTimersByTimeAsync(5000);
  expect(cancelled).not.toHaveBeenCalled();
});
