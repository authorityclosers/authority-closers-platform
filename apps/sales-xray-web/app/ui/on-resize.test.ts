// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { isResizeNote, watchSizes } from "./on-resize";

let sized: () => void = () => {};
let frames: (() => void)[] = [];
beforeEach(() => {
  frames = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(told: () => void) {
        sized = told;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => frames.push(run));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    frames[id - 1] = () => {};
  });
});
afterEach(() => vi.unstubAllGlobals());

const nextFrame = () => {
  const due = frames;
  frames = [];
  for (const run of due) run();
};

it("answers once in the next frame, never inside the one being drawn", () => {
  const answer = vi.fn();
  const watch = watchSizes(answer);
  watch?.observe(document.body);
  sized();
  sized();
  expect(answer).not.toHaveBeenCalled();
  nextFrame();
  expect(answer).toHaveBeenCalledOnce();
  sized();
  nextFrame();
  expect(answer).toHaveBeenCalledTimes(2);
});

it("drops an answer still to come once it stops watching", () => {
  const answer = vi.fn();
  const watch = watchSizes(answer);
  sized();
  watch?.disconnect();
  nextFrame();
  expect(answer).not.toHaveBeenCalled();
});

it("knows the browser's note about sizes from a real error", () => {
  expect(
    isResizeNote(
      "ResizeObserver loop completed with undelivered notifications.",
    ),
  ).toBe(true);
  expect(isResizeNote("ResizeObserver loop limit exceeded")).toBe(true);
  expect(isResizeNote("Cannot read properties of undefined")).toBe(false);
  expect(isResizeNote(undefined)).toBe(false);
});
