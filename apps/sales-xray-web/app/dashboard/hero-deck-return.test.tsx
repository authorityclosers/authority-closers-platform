// @vitest-environment happy-dom
import { act, Activity } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { AGAIN_MS, HeroDeck } from "./hero-deck";
import type { HeroData, HeroKey, HeroPicture } from "./hero-types";

/** The 3D stages that were opened, each as the deck sees it. */
type Fake = { end: (why: "lost" | "weak") => void; closed: boolean };
const made = vi.hoisted(() => ({
  stages: [] as unknown[],
  draws: true,
  fails: false,
}));
const stages = made.stages as Fake[];
vi.mock("./hero-stage", () => ({
  openStage: (end: Fake["end"]) => {
    if (made.fails) throw new Error("no such file");
    const me: Fake = { end, closed: false };
    const canvas = document.createElement("canvas");
    me.end = (why) => {
      me.closed = true;
      canvas.remove();
      end(why);
    };
    stages.push(me);
    return {
      async put(box: HTMLElement) {
        if (me.closed || !made.draws) return false;
        box.append(canvas);
        return true;
      },
      tell() {},
      close() {
        me.closed = true;
        canvas.remove();
      },
    };
  },
}));
vi.mock("../telemetry", () => ({
  track: vi.fn(),
  screenOf: () => "home",
  telemetry: { active: () => false },
}));
vi.mock("../telemetry-controls", () => ({ trackControlGesture: vi.fn() }));

const picture = (key: HeroKey): HeroPicture => ({
  key,
  title: `The ${key}`,
  has: () => true,
  Picture: ({ stage, live }) => (
    <div data-picture={key} data-flat={live ? "gone" : "stands"}>
      {stage}
    </div>
  ),
  scene: async () => ({ build: () => ({}) as never }),
});
const PICTURES = [picture("month"), picture("late")];
const data = { now: 0 } as HeroData;

let root: Root;
let box: HTMLDivElement;
let hidden = false;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  class Watch {
    observe() {}
    disconnect() {}
  }
  vi.stubGlobal("IntersectionObserver", Watch);
  vi.stubGlobal("ResizeObserver", Watch);
  vi.stubGlobal("WebGL2RenderingContext", class {});
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("requestIdleCallback", undefined);
  vi.spyOn(navigator, "hardwareConcurrency", "get").mockReturnValue(8);
  hidden = false;
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  sessionStorage.clear();
  stages.length = 0;
  made.draws = true;
  made.fails = false;
  box = document.body.appendChild(document.createElement("div"));
  root = createRoot(box);
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** Home as the shell keeps it: mounted while another tab is open. */
const home = (mode: "visible" | "hidden", figures = data) =>
  act(async () =>
    root.render(
      <Activity mode={mode}>
        <HeroDeck pictures={PICTURES} data={figures} onAct={() => {}} />
      </Activity>,
    ),
  );
const wait = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
/** What the front picture's place shows. "empty" is the fault: the flat
 *  drawing is gone and there is no 3D over it. */
const shows = () => {
  const front = box.querySelector<HTMLElement>("[data-front] [data-picture]")!;
  if (front.dataset.flat === "stands") return "flat";
  return front.querySelector("canvas") ? "3D" : "empty";
};

it("shows the flat drawing at once on every return, then the 3D again", async () => {
  await home("visible");
  expect(shows()).toBe("flat");
  await wait(500);
  expect(shows()).toBe("3D");
  for (let turn = 1; turn <= 20; turn += 1) {
    await home("hidden");
    expect(stages.at(-1)!.closed).toBe(true);
    await home("visible");
    expect(shows()).toBe("flat");
    await wait(500);
    expect(shows()).toBe("3D");
    // One at a time: what was left is given back.
    expect(stages).toHaveLength(turn + 1);
    expect(stages.filter(({ closed }) => !closed)).toHaveLength(1);
  }
});

it("is flat when the browser takes the 3D back, and 3D again soon after", async () => {
  await home("visible");
  await wait(500);
  for (let time = 1; time <= 3; time += 1) {
    await act(async () => stages.at(-1)!.end("lost"));
    expect(shows()).toBe("flat");
    await wait(AGAIN_MS + 50);
    expect(shows()).toBe("3D");
  }
  // A phone that takes it every time keeps the flat drawing.
  await act(async () => stages.at(-1)!.end("lost"));
  await wait(AGAIN_MS * 10);
  expect(shows()).toBe("flat");
  expect(stages).toHaveLength(4);
  // Coming back to Home is a new start.
  await home("hidden");
  await home("visible");
  await wait(500);
  expect(shows()).toBe("3D");
});

it("asks for no new 3D in the background, only on coming back", async () => {
  await home("visible");
  await wait(500);
  hidden = true;
  await act(async () => stages[0].end("lost"));
  await wait(AGAIN_MS * 5);
  expect(stages).toHaveLength(1);
  expect(shows()).toBe("flat");
  hidden = false;
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  await wait(0);
  expect(shows()).toBe("3D");
});

it("stays flat for this visit on a phone that is too weak", async () => {
  await home("visible");
  await wait(500);
  await act(async () => stages[0].end("weak"));
  expect(shows()).toBe("flat");
  await wait(AGAIN_MS * 5);
  await home("hidden");
  await home("visible");
  await wait(AGAIN_MS * 5);
  expect(shows()).toBe("flat");
  expect(stages).toHaveLength(1);
});

it("is flat where new figures can't be drawn, and where the file is missing", async () => {
  await home("visible");
  await wait(500);
  expect(shows()).toBe("3D");
  made.draws = false;
  await home("visible", { now: 0, moneyKnown: true } as HeroData);
  await wait(0);
  expect(shows()).toBe("flat");
  made.fails = true;
  await home("hidden");
  await home("visible");
  await wait(2_000);
  expect(shows()).toBe("flat");
});
