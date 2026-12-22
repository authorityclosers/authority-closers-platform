// @vitest-environment happy-dom
import { act } from "react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ReportsSkeleton } from "./reports-skeleton";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root | null;
const width = (px: number) =>
  vi.stubGlobal("matchMedia", () => ({
    matches: px >= 900,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = null;
  width(360);
});
afterEach(() => {
  act(() => root?.unmount());
  host.remove();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

const hero = () => host.querySelector('[aria-label="Loading calls"]');
/** The rows a phone shows; a computer's page holds four more. */
const ghosts = () =>
  [...host.querySelectorAll('[data-ghost="face"]')].filter(
    (face) => !face.closest("[data-wide]"),
  ).length;

/** The server's outline, taken over in the browser at this address. */
async function load(address: string) {
  window.history.replaceState(null, "", address);
  host.innerHTML = renderToString(<ReportsSkeleton />);
  // The server never knows the address: always the whole page's outline.
  expect(hero()).not.toBeNull();
  const wrong = vi.fn();
  await act(async () => {
    root = hydrateRoot(host, <ReportsSkeleton />, {
      onRecoverableError: wrong,
    });
  });
  expect(wrong).not.toHaveBeenCalled();
}

it("draws the whole page's outline on Calls", async () => {
  await load("/analysis/calls");
  expect(hero()).not.toBeNull();
  expect(ghosts()).toBe(5);
  // The shell shows no title row over Calls on a phone: nor over its outline.
  expect(host.querySelector("[data-calls-hero]")).not.toBeNull();
});

it.each([
  "/analysis/calls?day=today&team=1&side=cold&outcome=connected",
  "/analysis/calls?day=yesterday",
])("draws one day's outline when a number opened it: %s", async (address) => {
  await load(address);
  expect(hero()).toBeNull();
  expect(ghosts()).toBe(8);
  expect(host.querySelector('[data-reports-calls="day"]')).not.toBeNull();
});

it("keeps the whole page's outline for a day the list doesn't have", async () => {
  await load("/analysis/calls?day=2026-11-13");
  expect(hero()).not.toBeNull();
});

it.each(["/analysis/calls?day=today", "/analysis/calls?view=calls"])(
  "draws only the list's outline on a computer, whose bar has the name and Back: %s",
  async (address) => {
    width(1280);
    await load(address);
    expect(hero()).toBeNull();
    expect(ghosts()).toBe(8);
    expect(host.querySelector("svg")).toBeNull();
  },
);
