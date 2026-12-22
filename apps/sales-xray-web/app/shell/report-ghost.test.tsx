import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ReportGhost } from "./report-ghost";
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  // Every test is an opening of its own, long after the last one.
  vi.advanceTimersByTime(60_000);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.advanceTimersByTime(60_000);
  vi.useRealTimers();
});

const line = () => host.querySelector("[data-report-slow]");
const pass = (ms: number) => act(async () => vi.advanceTimersByTime(ms));

it("is the report's own page with the words still to come", async () => {
  await act(async () => root.render(<ReportGhost />));
  const outline = host.querySelector("[data-report-ghost]")!;
  expect(outline.getAttribute("data-variant")).toBe("report");
  // One sentence for a screen reader, and no words made up for the eye.
  expect(host.textContent).toBe("Opening your saved call");
  expect(host.querySelector('[role="status"]')?.textContent).toBe(
    "Opening your saved call",
  );
});

it("says it is opening only when that takes long, counted from the first screen of the way in", async () => {
  await act(async () => root.render(<ReportGhost key="frame" />));
  await pass(1000);
  expect(line()).toBeNull();
  // The page's own outline takes over: the same opening, the same clock.
  await act(async () => root.render(<ReportGhost key="page" />));
  await pass(550);
  expect(line()).toBeNull();
  await pass(100);
  expect(line()?.textContent).toBe("Opening report");
  expect(line()?.hasAttribute("data-kept")).toBe(false);
  // The next screen draws the line at once, without a second arrival.
  await act(async () => root.render(<ReportGhost key="over" />));
  expect(line()?.getAttribute("data-kept")).toBe("true");
});

it("starts a new clock for the next report", async () => {
  await act(async () => root.render(<ReportGhost key="first" />));
  await pass(5000);
  expect(line()).not.toBeNull();
  await act(async () => root.render(null));
  await pass(3000);
  await act(async () => root.render(<ReportGhost key="second" />));
  expect(line()).toBeNull();
  await pass(1500);
  expect(line()).toBeNull();
  await pass(150);
  expect(line()).not.toBeNull();
});
