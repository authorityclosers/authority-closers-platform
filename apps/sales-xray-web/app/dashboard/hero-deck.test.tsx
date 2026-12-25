// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ArrangeHome } from "./hero-arrange";
import { HeroDeck, staysFlat } from "./hero-deck";
import {
  keepArrangement,
  keptArrangement,
  readArrangement,
} from "./hero-order";
import type { HeroAct, HeroData, HeroKey, HeroPicture } from "./hero-types";

const track = vi.hoisted(() => vi.fn());
const gesture = vi.hoisted(() => vi.fn());
vi.mock("../telemetry", () => ({
  track,
  screenOf: () => "home",
  telemetry: { active: () => true },
}));
vi.mock("../telemetry-controls", () => ({ trackControlGesture: gesture }));

let root: Root;
let box: HTMLDivElement;
let seeing: ((on: boolean) => void)[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  seeing = [];
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(told: (entries: { isIntersecting: boolean }[]) => void) {
        seeing.push((on) => told([{ isIntersecting: on }]));
      }
      observe() {}
      disconnect() {}
    },
  );
  box = document.body.appendChild(document.createElement("div"));
  root = createRoot(box);
  localStorage.clear();
  track.mockClear();
  gesture.mockClear();
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const data = { now: 0 } as HeroData;
const picture = (key: HeroKey): HeroPicture => ({
  key,
  title: `The ${key}`,
  has: () => true,
  Picture: ({ active, onAct, stage }) => (
    <button
      data-key={key}
      disabled={!active}
      onClick={() => onAct({ kind: "takes" })}
    >
      {key}
      {stage}
    </button>
  ),
  scene: async () => {
    throw new Error("no 3D here");
  },
});
const draw = async (
  keys: HeroKey[],
  onAct: (act: HeroAct) => void = () => {},
) => {
  await act(async () =>
    root.render(
      <HeroDeck pictures={keys.map(picture)} data={data} onAct={onAct} />,
    ),
  );
};
const front = () =>
  box.querySelector<HTMLElement>("[data-hero-deck]")?.dataset.front;
const press = async (name: string) => {
  await act(async () =>
    box.querySelector<HTMLElement>(`button[aria-label="${name}"]`)!.click(),
  );
  await act(async () => vi.advanceTimersByTime(500));
};

it("goes to the next picture by arrow, by mark and by key", async () => {
  await draw(["month", "closest", "late"]);
  expect(front()).toBe("month");
  await press("Next");
  expect(front()).toBe("closest");
  await press("The late");
  expect(front()).toBe("late");
  await act(async () =>
    box
      .querySelector("[data-hero-deck]")
      ?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }),
      ),
  );
  await act(async () => vi.advanceTimersByTime(500));
  expect(front()).toBe("closest");
});

it("turns by a swipe, and the very next tap still works", async () => {
  const onAct = vi.fn();
  await draw(["month", "closest"], onAct);
  const pane = box.querySelector<HTMLElement>('[data-key="month"]')!;
  const finger = (type: string, clientX: number) =>
    act(async () => {
      pane.dispatchEvent(
        new PointerEvent(type, {
          pointerId: 1,
          pointerType: "touch",
          isPrimary: true,
          bubbles: true,
          clientX,
          clientY: 100,
        }),
      );
    });
  await finger("pointerdown", 300);
  for (const x of [270, 200, 90]) await finger("pointermove", x);
  await finger("pointerup", 90);
  await act(async () => vi.advanceTimersByTime(500));
  expect(front()).toBe("closest");
  // No pointerdown reaches the deck: a card may keep it to itself.
  await act(async () =>
    box.querySelector<HTMLElement>('[data-key="closest"]')?.click(),
  );
  expect(onAct).toHaveBeenCalledTimes(1);
});

it("keeps only the front picture open to touch and to a screen reader", async () => {
  await draw(["month", "late"]);
  const slides = [...box.querySelectorAll<HTMLElement>("[role=group]")];
  expect(slides.map((slide) => slide.inert)).toEqual([false, true]);
});

it("has no marks and no arrows for one picture", async () => {
  await draw(["late"]);
  expect(box.querySelector("[aria-label=Next]")).toBeNull();
});

it("counts a picture as seen after two seconds, once, with no figure", async () => {
  await draw(["month", "closest"]);
  await act(async () => seeing.at(-1)?.(true));
  await act(async () => vi.advanceTimersByTime(1_900));
  expect(track).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTime(200));
  expect(track.mock.calls).toEqual([
    [
      "sx.feature_used",
      { feature: "home_hero_month_seen", screen: "home", kind: "open" },
    ],
  ]);
  await press("Next");
  await press("Previous");
  await act(async () => vi.advanceTimersByTime(5_000));
  expect(track).toHaveBeenCalledTimes(1);
});

it("stays flat without a 3D canvas", () => {
  expect(staysFlat()).toBe(true);
});

it("arranges Home, and goes back to how it was", async () => {
  await act(async () => root.render(<ArrangeHome open onClose={() => {}} />));
  const at = (name: string) =>
    document.querySelector<HTMLElement>(`[aria-label="${name}"]`)!;
  await act(async () => at("Move The month down").click());
  expect(readArrangement(keptArrangement(null))).toMatchObject({
    mode: "mine",
    pictures: ["closest", "month", "late"],
  });
  // The keyboard stays on the row that moved.
  expect(document.activeElement).toBe(at("Move The month down"));
  await act(async () => at("Show Call these first").click());
  expect(readArrangement(keptArrangement(null)).hidden).toEqual(["late"]);
  expect(at("Show Team today")).toBeNull();
  const back = [...document.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("Back to how it was"),
  );
  await act(async () => back?.click());
  expect(keptArrangement(null)).toBeNull();
  await act(async () => keepArrangement(null, null));
});
