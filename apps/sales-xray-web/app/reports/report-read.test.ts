import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  readReport,
  REPORT_READ_TIMEOUT_MS,
  reportReadMessage,
} from "./report-read";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("releases the deadline after a successful read", async () => {
  const read = vi.fn().mockResolvedValue("ready");
  expect(await readReport(read, new AbortController().signal)).toBe("ready");
  expect(read).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

it("retries a dropped connection once", async () => {
  const read = vi
    .fn()
    .mockRejectedValueOnce(new TypeError("Failed to fetch"))
    .mockResolvedValue("ready");
  expect(await readReport(read, new AbortController().signal)).toBe("ready");
  expect(read).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
});

it.each([401, 403, 422, 429])("does not retry status %s", async (status) => {
  const error = Object.assign(new Error("not available"), { status });
  const read = vi.fn().mockRejectedValue(error);
  await expect(readReport(read, new AbortController().signal)).rejects.toBe(
    error,
  );
  expect(read).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

it("retries a server failure only once", async () => {
  const error = Object.assign(new Error("unavailable"), { status: 503 });
  const read = vi.fn().mockRejectedValue(error);
  await expect(readReport(read, new AbortController().signal)).rejects.toBe(
    error,
  );
  expect(read).toHaveBeenCalledTimes(2);
});

it("ends a stalled reader after two deadlines even if it ignores abort", async () => {
  const signals: AbortSignal[] = [];
  const read = vi.fn((signal: AbortSignal) => {
    signals.push(signal);
    return new Promise<never>(() => undefined);
  });
  const result = readReport(read, new AbortController().signal);
  const failure = expect(result).rejects.toMatchObject({
    name: "TimeoutError",
  });
  await vi.advanceTimersByTimeAsync(REPORT_READ_TIMEOUT_MS * 2);
  await failure;
  expect(read).toHaveBeenCalledTimes(2);
  expect(signals.every((signal) => signal.aborted)).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

it("gives a report over a period its longer time, and never asks for it twice at once", async () => {
  const wait = REPORT_READ_TIMEOUT_MS * 4;
  const slow = vi.fn(
    () =>
      new Promise<string>((resolve) =>
        setTimeout(() => resolve("ready"), wait - 1_000),
      ),
  );
  const answer = readReport(slow, new AbortController().signal, wait);
  await vi.advanceTimersByTimeAsync(wait - 1_000);
  expect(await answer).toBe("ready");
  expect(slow).toHaveBeenCalledTimes(1);

  const never = vi.fn(() => new Promise<never>(() => undefined));
  const failure = expect(
    readReport(never, new AbortController().signal, wait),
  ).rejects.toMatchObject({ name: "TimeoutError" });
  await vi.advanceTimersByTimeAsync(wait);
  await failure;
  expect(never).toHaveBeenCalledTimes(1);

  // A connection that drops at once is still tried again.
  const dropped = vi
    .fn()
    .mockRejectedValueOnce(new TypeError("Failed to fetch"))
    .mockResolvedValue("ready");
  expect(await readReport(dropped, new AbortController().signal, wait)).toBe(
    "ready",
  );
  expect(dropped).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
});

it("cancels without retry and ignores a late answer", async () => {
  const controller = new AbortController();
  let answer!: (value: string) => void;
  let readSignal!: AbortSignal;
  const read = vi.fn((signal: AbortSignal) => {
    readSignal = signal;
    return new Promise<string>((resolve) => {
      answer = resolve;
    });
  });
  const result = readReport(read, controller.signal);
  const failure = expect(result).rejects.toMatchObject({ name: "AbortError" });
  await Promise.resolve();
  controller.abort();
  answer("too late");
  await failure;
  expect(read).toHaveBeenCalledTimes(1);
  expect(readSignal.aborted).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

it("never starts a read after cancellation", async () => {
  const controller = new AbortController();
  controller.abort();
  const read = vi.fn();
  await expect(readReport(read, controller.signal)).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(read).not.toHaveBeenCalled();
});

it("gives auth failures a clear message without exposing server text", () => {
  expect(
    reportReadMessage(Object.assign(new Error("internal"), { status: 401 })),
  ).toBe("Sign in again to see your reports.");
  expect(
    reportReadMessage(Object.assign(new Error("internal"), { status: 403 })),
  ).toContain("don't have access");
  expect(reportReadMessage(new Error("internal"))).not.toContain("internal");
});
