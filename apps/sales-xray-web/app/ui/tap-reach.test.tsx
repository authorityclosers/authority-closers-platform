// @vitest-environment happy-dom
import {
  needsReach,
  REACH_WAIT_MS,
  tagTapReach,
  watchTapReach,
} from "@ac/ui/kit/tap-reach";
import { afterEach, expect, it, vi } from "vitest";

import { ownedByApp } from "./tap-reach";

const sized = (id: string, width: number, height: number) => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`no #${id}`);
  el.getBoundingClientRect = () =>
    ({
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      width,
      height,
      right: width,
      bottom: height,
    }) as DOMRect;
};

afterEach(() => document.body.replaceChildren());

// The QA robot's tap-target rows (3 Nov 2026): a control drawn under 48 px gets
// the reach; anything that would move or draw differently is left alone.
it("gives the 48 px reach only to small controls that can take it", () => {
  document.body.innerHTML = `
    <button id="small">Today</button>
    <button id="big">Call</button>
    <button id="placed" style="position: absolute">Close</button>
    <button id="parts">Bell<span style="position: absolute">2</span></button>
    <p><a id="inline" href="/read">read more</a></p>
    <a id="block" href="/open" style="display: inline-flex">Open</a>
    <button id="hidden">Later</button>`;
  sized("small", 68, 32);
  sized("big", 120, 48);
  sized("placed", 28, 28);
  sized("parts", 40, 40);
  sized("inline", 60, 18);
  sized("block", 70, 36);
  sized("hidden", 0, 0);
  expect(tagTapReach(document.body)).toBe(2);
  expect(
    [...document.querySelectorAll("[data-reach]")].map((el) => el.id),
  ).toEqual(["small", "block"]);
});

it("measures a control once, when it first shows", () => {
  document.body.innerHTML = `<button id="later">Later</button>`;
  sized("later", 0, 0);
  const seen = new WeakSet<Element>();
  expect(tagTapReach(document.body, seen)).toBe(0);
  sized("later", 80, 32);
  expect(tagTapReach(document.body, seen)).toBe(1);
  expect(tagTapReach(document.body, seen)).toBe(0);
  const later = document.getElementById("later");
  expect(later && needsReach(later)).toBe(true);
});

it("leaves a control the server drew alone until the app has taken it over", () => {
  document.body.innerHTML = `<button id="small">Today</button>`;
  sized("small", 68, 32);
  const small = document.getElementById("small") as HTMLElement;
  const seen = new WeakSet<Element>();
  let asked = 0;
  const later = () => {
    asked += 1;
  };
  expect(tagTapReach(document.body, seen, ownedByApp, later)).toBe(0);
  expect(small.hasAttribute("data-reach")).toBe(false);
  expect(asked).toBe(1);
  Object.assign(small, { __reactProps$demo: {} });
  expect(tagTapReach(document.body, seen, ownedByApp, later)).toBe(1);
  expect(asked).toBe(1);
});

it("stops looking at a control that never becomes the app's own, and gives it its reach", () => {
  vi.useFakeTimers();
  const realMatchMedia = window.matchMedia;
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({ matches: true }),
  });
  document.body.innerHTML = `<button id="plain">Open</button>`;
  sized("plain", 68, 32);
  const stop = watchTapReach(document.body, ownedByApp);
  vi.advanceTimersByTime(REACH_WAIT_MS / 2);
  const plain = document.getElementById("plain");
  expect(plain?.hasAttribute("data-reach")).toBe(false);
  vi.advanceTimersByTime(REACH_WAIT_MS);
  expect(plain?.hasAttribute("data-reach")).toBe(true);
  // Nothing measures the page again until it changes.
  expect(vi.getTimerCount()).toBe(0);
  stop();
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: realMatchMedia,
  });
  vi.useRealTimers();
});
