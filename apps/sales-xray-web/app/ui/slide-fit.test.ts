// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { watchSlide } from "./slide-fit";

// 24 Dec 2026: every sliding line measured itself while its page was put in,
// so a small phone laid the page out once per line inside the tap.
let tell: (boxes: Element[]) => void = () => undefined;
let made = 0;
let released = 0;
const did: string[] = [];

beforeEach(() => {
  made = 0;
  released = 0;
  did.length = 0;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(answer: (entries: { target: Element }[]) => void) {
        made += 1;
        tell = (boxes) => answer(boxes.map((target) => ({ target })));
      }
      observe() {}
      unobserve() {}
      disconnect() {
        released += 1;
      }
    },
  );
});
afterEach(() => vi.unstubAllGlobals());

function line(words: number, room: number) {
  const box = document.createElement("span");
  const text = document.createElement("span");
  Object.defineProperty(text, "scrollWidth", {
    get: () => (did.push("read"), words),
  });
  Object.defineProperty(box, "clientWidth", { get: () => room });
  const set = box.style.setProperty.bind(box.style);
  box.style.setProperty = (name: string, value: string | null) => {
    did.push("write");
    set(name, value);
  };
  return { box, stop: watchSlide(box, text) };
}

it("measures nothing by itself, then reads every line before it marks one", () => {
  const long = line(150, 90);
  const also = line(200, 90);
  const short = line(60, 90);
  expect(did).toEqual([]);
  expect(made).toBe(1);
  tell([long.box, also.box, short.box]);
  expect(did.slice(0, 3)).toEqual(["read", "read", "read"]);
  expect(long.box.dataset.sliding).toBe("");
  expect(long.box.style.getPropertyValue("--slide-by")).toBe("-64px");
  expect(long.box.style.getPropertyValue("--slide-time")).toBe("6.3s");
  expect(short.box.dataset.sliding).toBeUndefined();
  for (const { stop } of [long, also, short]) stop();
  expect(released).toBe(1);
});

it("a line with no room of its own cuts nothing off and stays still", () => {
  const inline = line(83, 0);
  tell([inline.box]);
  expect(inline.box.dataset.sliding).toBeUndefined();
  inline.stop();
});

it("a line that is gone is left alone, and the next page starts a new watch", () => {
  const one = line(150, 90);
  one.stop();
  tell([one.box]);
  expect(one.box.dataset.sliding).toBeUndefined();
  line(150, 90).stop();
  expect(made).toBe(2);
});
