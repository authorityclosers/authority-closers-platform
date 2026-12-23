import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { VoiceStage, type VoicePhase } from "./voice-stage";

const draws = vi.hoisted(() => ({ count: 0 }));
vi.mock("./voice-field", () => ({
  voiceField: () => ({
    fill: () => {},
    draw: () => {
      draws.count += 1;
    },
    end: () => {},
  }),
}));

let frames: Map<number, FrameRequestCallback>;
let clock: number;
let seen: (entries: { isIntersecting: boolean }[]) => void;
let root: Root;
let box: HTMLElement;

beforeEach(() => {
  frames = new Map();
  clock = 1_000;
  draws.count = 0;
  let next = 0;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("WebGLRenderingContext", class {});
  vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => {
    next += 1;
    frames.set(next, run);
    return next;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly tell: () => void) {}
      observe() {
        this.tell();
      }
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(tell: typeof seen) {
        seen = tell;
      }
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    width: 360,
    height: 240,
    left: 0,
    top: 0,
  } as DOMRect);
  box = document.body.appendChild(document.createElement("div"));
  root = createRoot(box);
});
afterEach(() => {
  act(() => root.unmount());
  box.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const show = (phase: VoicePhase) =>
  act(() => root.render(<VoiceStage envelope={null} phase={phase} />));
/** The screen's own frames, 60 a second. */
const play = (seconds: number) => {
  for (let at = 0; at < seconds * 60; at += 1) {
    clock += 1_000 / 60;
    const due = [...frames.values()];
    frames.clear();
    due.forEach((run) => run(clock));
  }
};

it("stops drawing a call that has stopped, and moves again with it", () => {
  show("listening");
  play(10);
  expect(frames.size).toBe(1);
  show("rest");
  play(10);
  expect(frames.size).toBe(0);
  const still = draws.count;
  play(10);
  expect(draws.count).toBe(still);
  // A finger, then the call going on.
  box
    .querySelector('[role="img"]')!
    .dispatchEvent(new Event("pointerdown", { bubbles: true }));
  play(1);
  expect(draws.count).toBeGreaterThan(still);
  box
    .querySelector('[role="img"]')!
    .dispatchEvent(new Event("pointerup", { bubbles: true }));
  play(5);
  expect(frames.size).toBe(0);
  show("finding");
  play(10);
  expect(frames.size).toBe(1);
});

it("goes by the last thing the browser said about being on screen", () => {
  show("listening");
  play(1);
  seen([{ isIntersecting: true }, { isIntersecting: false }]);
  play(1);
  expect(frames.size).toBe(0);
  seen([{ isIntersecting: false }, { isIntersecting: true }]);
  expect(frames.size).toBe(1);
});

it("leaves no frame behind when the screen goes", () => {
  show("listening");
  play(1);
  act(() => root.render(null));
  expect(frames.size).toBe(0);
});
