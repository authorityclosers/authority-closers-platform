import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  cameFromTheApp,
  markStep,
  resetStepsForTests,
  stepBack,
  STEP_KEY,
} from "./step-back";

type Win = Window & { navigation?: unknown };

const listed = (urls: string[], index: number) => {
  (window as Win).navigation = {
    currentEntry: { index },
    entries: () => urls.map((url) => ({ url })),
  };
};

beforeEach(() => {
  resetStepsForTests();
  window.history.replaceState(null, "", "/reports");
});

afterEach(() => {
  delete (window as Win).navigation;
  vi.restoreAllMocks();
});

it("goes back one step when the page before is the app's", () => {
  const back = vi.spyOn(window.history, "back").mockImplementation(() => {});
  const replace = vi.fn();
  const here = window.location.origin;
  listed([`${here}/dashboard`, `${here}/reports`], 1);
  stepBack("/dashboard", { replace });
  expect(back).toHaveBeenCalledOnce();
  expect(replace).not.toHaveBeenCalled();
});

it("goes one step up when nothing of the app is before it", () => {
  const back = vi.spyOn(window.history, "back").mockImplementation(() => {});
  const replace = vi.fn();
  const here = window.location.origin;
  for (const [urls, index] of [
    // The visit's first page, one after another site, one after signing in.
    [[`${here}/reports`], 0],
    [["https://example.com/", `${here}/reports`], 1],
    [[`${here}/login?next=x`, `${here}/reports`], 1],
  ] as const) {
    listed([...urls], index);
    expect(cameFromTheApp()).toBe(false);
    stepBack("/dashboard", { replace });
  }
  expect(replace.mock.calls).toEqual([
    ["/dashboard"],
    ["/dashboard"],
    ["/dashboard"],
  ]);
  expect(back).not.toHaveBeenCalled();
});

it("counts its own steps where the browser cannot list them", () => {
  // The first page of the visit has nothing behind it.
  markStep();
  expect(cameFromTheApp()).toBe(false);
  // The next page has the first one behind it; coming back, it has none.
  const first: unknown = window.history.state;
  window.history.pushState({ __NA: true }, "", "/coaching");
  markStep();
  expect(cameFromTheApp()).toBe(true);
  window.history.replaceState(first, "", "/reports");
  markStep();
  expect(cameFromTheApp()).toBe(false);
});

it("keeps what else the entry holds, and one number for one page", () => {
  window.history.replaceState({ __NA: true, sxOverlayDepth: 1 }, "", "/leads");
  markStep();
  markStep();
  expect(window.history.state).toEqual({
    __NA: true,
    sxOverlayDepth: 1,
    [STEP_KEY]: 1,
  });
});

it("stays the visit's first page after going up in its place", () => {
  markStep();
  const replace = vi.fn(() => {
    window.history.replaceState({ __NA: true }, "", "/coaching");
    markStep();
  });
  stepBack("/coaching", { replace });
  expect(replace).toHaveBeenCalledOnce();
  expect(cameFromTheApp()).toBe(false);
});
