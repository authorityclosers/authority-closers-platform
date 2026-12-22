import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import { ConnectionNotice } from "../connection-notice";

import { slowNow, SlowNetwork } from "./slow-network";
import {
  LIVE_ATTRIBUTE,
  SLOW_AFTER_MS,
  SLOW_ATTRIBUTE,
  slowNetworkScript,
} from "./slow-network-script";

// v1.96 device polish, lane P: "Slow network. Still loading…" after 5 s.
it("shows after 5 s of loading, online, until the stuck card takes over", () => {
  expect(SLOW_AFTER_MS).toBe(5000);
  expect(slowNow(null, 10_000, true, false)).toBe(false);
  expect(slowNow(0, 4_999, true, false)).toBe(false);
  expect(slowNow(0, 5_000, true, false)).toBe(true);
  expect(slowNow(0, 9_000, false, false)).toBe(false);
  expect(slowNow(0, 15_000, true, true)).toBe(false);
});

it("puts the pill up before the app arrives, unless the app is already running", () => {
  const script = slowNetworkScript();
  expect(script).toContain(`setTimeout(`);
  expect(script).toContain(`${SLOW_AFTER_MS}`);
  expect(script).toContain(LIVE_ATTRIBUTE);
  expect(script).toContain(SLOW_ATTRIBUTE);
  expect(() => new Function(script)).not.toThrow();
});

it("steps aside for the card that says the server can't be reached", async () => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  const outline = document.createElement("div");
  outline.setAttribute("aria-busy", "true");
  outline.getBoundingClientRect = () =>
    ({
      left: 0,
      top: 0,
      right: window.innerWidth,
      bottom: window.innerHeight,
    }) as DOMRect;
  const host = document.createElement("div");
  document.body.append(outline, host);
  const root = createRoot(host);
  const slow = () => document.documentElement.hasAttribute(SLOW_ATTRIBUTE);
  await act(async () => root.render(<SlowNetwork />));
  await act(async () => vi.advanceTimersByTime(6_000));
  expect(slow()).toBe(true);
  await act(async () =>
    root.render(
      <>
        <SlowNetwork />
        <ConnectionNotice message="Try again." failures={3} onRetry={vi.fn()} />
      </>,
    ),
  );
  await act(async () => vi.advanceTimersByTime(1_000));
  expect(slow()).toBe(false);
  await act(async () => root.render(<SlowNetwork />));
  await act(async () => vi.advanceTimersByTime(1_000));
  expect(slow()).toBe(true);
  await act(async () => root.unmount());
  outline.remove();
  host.remove();
  vi.useRealTimers();
});
