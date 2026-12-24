import { afterEach, expect, it, vi } from "vitest";

import { oldWebViewScript } from "./old-webview";

type Signals = Pick<typeof AbortSignal, "any" | "timeout">;

/** What the script leaves in a WebView whose AbortSignal has only `had`. */
function after(had: Partial<Signals> = {}): Signals {
  const AbortSignal = { ...had } as Signals;
  new Function("self", oldWebViewScript())({ AbortSignal, AbortController });
  return AbortSignal;
}

afterEach(() => vi.useRealTimers());

it("stops with the first signal that stops, and says why", () => {
  const first = new AbortController();
  const second = new AbortController();
  const both = after().any([first.signal, second.signal]);
  const heard = vi.fn();
  both.addEventListener("abort", heard);
  expect(both.aborted).toBe(false);
  second.abort("left the page");
  first.abort("later");
  expect(both.aborted).toBe(true);
  expect(both.reason).toBe("left the page");
  expect(heard).toHaveBeenCalledTimes(1);
});

it("is stopped from the start when one already was", () => {
  const gone = new AbortController();
  gone.abort("gone");
  const both = after().any([new AbortController().signal, gone.signal]);
  expect(both.aborted).toBe(true);
  expect(both.reason).toBe("gone");
});

it("ends a read that takes too long", () => {
  vi.useFakeTimers();
  const signals = after();
  const signal = signals.any([
    new AbortController().signal,
    signals.timeout(15_000),
  ]);
  vi.advanceTimersByTime(14_999);
  expect(signal.aborted).toBe(false);
  vi.advanceTimersByTime(1);
  expect(signal.aborted).toBe(true);
  expect((signal.reason as DOMException).name).toBe("TimeoutError");
});

it("leaves a browser's own functions alone", () => {
  const own = { any: vi.fn(), timeout: vi.fn() } as unknown as Signals;
  expect(after(own)).toEqual(own);
});
