// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ReadyParts } from "./ready-parts";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  // The app fetches nothing ahead in its own tests.
  vi.stubEnv("NODE_ENV", "development");
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllEnvs();
  vi.useRealTimers();
  Reflect.deleteProperty(navigator, "connection");
});

const parts = () => [
  { load: vi.fn(() => Promise.resolve()) },
  { load: vi.fn(() => Promise.resolve()) },
];
const passes = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

it("fetches what a tap opens once the page is quiet, each once", async () => {
  const next = parts();
  act(() => root.render(<ReadyParts parts={next} />));
  await passes(1_000);
  expect(next[0]!.load).not.toHaveBeenCalled();
  await passes(4_000);
  act(() => root.render(<ReadyParts parts={next} />));
  await passes(4_000);
  for (const part of next) expect(part.load).toHaveBeenCalledTimes(1);
});

it("leaves alone a page that was left early, and a device that saves data", async () => {
  const left = parts();
  act(() => root.render(<ReadyParts parts={left} />));
  act(() => root.render(null));
  Object.defineProperty(navigator, "connection", {
    configurable: true,
    value: { saveData: true },
  });
  const saving = parts();
  act(() => root.render(<ReadyParts parts={saving} />));
  await passes(8_000);
  for (const part of [...left, ...saving])
    expect(part.load).not.toHaveBeenCalled();
});
