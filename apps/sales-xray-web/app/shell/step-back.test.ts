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
  sessionStorage.clear();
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

it("stays the same step when the page takes its own entry's place", () => {
  markStep();
  window.history.replaceState({ __NA: true }, "", "/reports?mine=1");
  markStep(true);
  expect(window.history.state).toEqual({ __NA: true, [STEP_KEY]: 1 });
  expect(cameFromTheApp()).toBe(false);
  window.history.pushState({ __NA: true }, "", "/coaching");
  markStep();
  expect(window.history.state).toEqual({ __NA: true, [STEP_KEY]: 2 });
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

it("still goes back one step after a full load, when the browser hides the address before", () => {
  const at = (index: number) => {
    const entries = ["a", "b", "c"].map((key, n) => ({
      key,
      url: n === index ? `${window.location.origin}/leads/notes` : null,
    }));
    (window as Win).navigation = {
      currentEntry: { ...entries[index], index },
      entries: () => entries,
    };
  };
  // Leads was shown on "a"; Notes opens on "b" with a full load.
  at(0);
  markStep();
  at(1);
  resetStepsForTests();
  markStep();
  expect(cameFromTheApp()).toBe(true);
  // A step the app never showed (signing in) is not one to go back to.
  sessionStorage.clear();
  at(2);
  markStep();
  expect(cameFromTheApp()).toBe(false);
});
