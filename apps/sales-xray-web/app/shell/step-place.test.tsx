import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { useScreenMotion } from "./screen-transition";
import { STEP_KEY } from "./step-back";
import { forgetStepPlacesForTests, PLACE_WAIT_MS } from "./step-place";
import { forgetPlacesForTests } from "./tab-places";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let y = 0;
let long = 0;
let grown: Array<() => void> = [];
let root: Root;
const kept = new Map<object, [string, PropertyDescriptor | undefined]>();

/** A page `height` long: the window shows 800 of it. */
function grow(height: number) {
  long = height;
  y = Math.min(y, Math.max(0, long - window.innerHeight));
  for (const tell of grown) tell();
}
function scrollBy(top: number) {
  y = top;
  window.dispatchEvent(new Event("scroll"));
}

beforeEach(() => {
  y = 0;
  long = 0;
  grown = [];
  sessionStorage.clear();
  forgetStepPlacesForTests();
  forgetPlacesForTests();
  const set = (on: object, name: string, value: PropertyDescriptor) => {
    kept.set(on, [name, Object.getOwnPropertyDescriptor(on, name)]);
    Object.defineProperty(on, name, { configurable: true, ...value });
  };
  set(window, "scrollY", { get: () => y });
  set(document.documentElement, "scrollHeight", { get: () => long });
  vi.stubGlobal("innerHeight", 800);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private tell: () => void) {}
      observe() {
        grown.push(this.tell);
      }
      disconnect() {
        grown = grown.filter((tell) => tell !== this.tell);
      }
    },
  );
  vi.spyOn(window, "scrollTo").mockImplementation(((
    options: ScrollToOptions,
  ) => {
    y = Math.min(options.top ?? y, Math.max(0, long - 800));
  }) as typeof window.scrollTo);
});
afterEach(async () => {
  await act(async () => root.unmount());
  for (const [on, [name, was]] of kept)
    if (was) Object.defineProperty(on, name, was);
    else delete (on as Record<string, unknown>)[name];
  kept.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  window.history.replaceState(null, "", "/");
});

function Frame({ pathname }: { pathname: string }) {
  const ref = useRef<HTMLElement | null>(null);
  useScreenMotion(ref, pathname);
  return <main ref={ref}>page</main>;
}

const show = (pathname: string, step: number, back = false) =>
  act(async () => {
    window.history.replaceState({ [STEP_KEY]: step }, "", pathname);
    if (back) window.dispatchEvent(new PopStateEvent("popstate"));
    root.render(<Frame pathname={pathname} />);
  });

/** Alerts scrolled to 1,400, a page opened from there, and a refresh of it. */
async function leaveAndRefresh() {
  root = createRoot(document.createElement("div"));
  await show("/leads/alerts", 1);
  grow(4000);
  scrollBy(1400);
  await show("/settings", 2);
  grow(900);
  scrollBy(0);
  window.dispatchEvent(new Event("pagehide"));
  await act(async () => root.unmount());
  forgetStepPlacesForTests();
  root = createRoot(document.createElement("div"));
  await show("/settings", 2);
}

it("gives a page its place again when Back comes after a refresh, once its list is there", async () => {
  await leaveAndRefresh();
  // The list isn't read yet: the page is shorter than its place.
  await show("/leads/alerts", 1, true);
  expect(y).toBe(0);
  grow(1200);
  expect(y).toBe(0);
  grow(4000);
  expect(y).toBe(1400);
  // Its last parts still fill in: a page cut short gets its place back.
  grow(1000);
  expect(y).toBe(200);
  grow(4100);
  expect(y).toBe(1400);
});

it("goes to the end of a list that is a row shorter than it was", async () => {
  await leaveAndRefresh();
  await show("/leads/alerts", 1, true);
  grow(2130);
  expect(y).toBe(1330);
});

it("leaves the page to the person from their first touch", async () => {
  await leaveAndRefresh();
  await show("/leads/alerts", 1, true);
  window.dispatchEvent(new Event("pointerdown"));
  grow(4000);
  expect(y).toBe(0);
});

it("leaves the page where it went by itself, to the row that was open", async () => {
  vi.useFakeTimers();
  await leaveAndRefresh();
  await show("/leads/alerts", 1, true);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(40);
  });
  long = 4000;
  scrollBy(1250);
  grow(4000);
  expect(y).toBe(1250);
});

it("stops waiting for a list that stays shorter, and a new page opens at its top", async () => {
  vi.useFakeTimers();
  await leaveAndRefresh();
  await show("/leads/alerts", 1, true);
  grow(1200);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(PLACE_WAIT_MS + 50);
  });
  grow(4000);
  expect(y).toBe(0);
  scrollBy(600);
  await show("/leads/notes", 3);
  expect(y).toBe(0);
});
