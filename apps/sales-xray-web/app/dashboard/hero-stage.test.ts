// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { openStage, type StageEnd } from "./hero-stage";
import type { HeroData, HeroScene } from "./hero-types";

/** The graphics chip: what it draws, and whether it was taken away. */
const chip = vi.hoisted(() => ({
  alpha: 255,
  lost: false,
  renders: 0,
  sizes: [] as number[][],
  freed: 0,
}));
vi.mock("three", async (real) => ({
  ...(await real<typeof import("three")>()),
  WebGLRenderer: class {
    domElement = document.createElement("canvas");
    shadowMap = {};
    setPixelRatio() {}
    setSize(...size: number[]) {
      chip.sizes.push(size);
    }
    render() {
      chip.renders += 1;
    }
    dispose() {}
    forceContextLoss() {
      chip.freed += 1;
    }
    getContext() {
      return {
        drawingBufferWidth: 4,
        drawingBufferHeight: 4,
        isContextLost: () => chip.lost,
        readPixels: (...all: unknown[]) =>
          (all[6] as Uint8Array).fill(chip.lost ? 0 : chip.alpha),
      };
    }
  },
  PMREMGenerator: class {
    fromScene() {
      return { texture: { dispose() {} } };
    }
    dispose() {}
  },
}));

const { Object3D } = await import("three");
const scene = (): HeroScene => ({
  resize() {},
  show() {},
  still() {},
  dispose: vi.fn(),
});
const how = { theme: "light", wide: false, enter: false } as const;
const data = {} as HeroData;

let size = { width: 300, height: 200 };
let resized: (() => void)[] = [];
let hidden = false;
let ends: StageEnd[] = [];
let box: HTMLDivElement;
beforeEach(() => {
  Object.assign(chip, { alpha: 255, lost: false, renders: 0, freed: 0 });
  chip.sizes = [];
  size = { width: 300, height: 200 };
  resized = [];
  ends = [];
  hidden = false;
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(tell: () => void) {
        resized.push(tell);
      }
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("requestAnimationFrame", (tell: FrameRequestCallback) =>
    setTimeout(() => tell(0), 0),
  );
  vi.stubGlobal("cancelAnimationFrame", clearTimeout);
  box = document.body.appendChild(document.createElement("div"));
  for (const [side, key] of [
    ["clientWidth", "width"],
    ["clientHeight", "height"],
  ] as const)
    Object.defineProperty(box, side, { get: () => size[key] });
});
afterEach(() => {
  box.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const open = () => openStage((why) => ends.push(why))!;
const build = (stage: { scene: { add: (one: never) => void } }) => {
  stage.scene.add(new Object3D() as never);
  return scene();
};
const tick = () => new Promise((done) => setTimeout(done, 5));

it("stands once the picture is really drawn", async () => {
  const stage = open();
  expect(await stage.put(box, build, data, how)).toBe(true);
  expect(box.querySelector("canvas")).not.toBeNull();
  stage.close();
  expect(box.querySelector("canvas")).toBeNull();
  expect(chip.freed).toBe(1);
  expect(ends).toEqual([]);
});

it("does not stand where the phone draws nothing", async () => {
  chip.alpha = 0;
  expect(await open().put(box, build, data, how)).toBe(false);
  expect(box.querySelector("canvas")).toBeNull();
  expect(ends).toEqual(["weak"]);
});

it("does not blame the phone for a scene with nothing in it", async () => {
  const stage = open();
  expect(await stage.put(box, scene, data, how)).toBe(false);
  expect(box.querySelector("canvas")).toBeNull();
  expect(ends).toEqual([]);
  stage.close();
});

it("waits for a hidden box to have a size", async () => {
  size = { width: 0, height: 0 };
  const stage = open();
  const put = stage.put(box, build, data, how);
  await tick();
  expect(chip.renders).toBe(0);
  expect(box.querySelector("canvas")).toBeNull();
  size = { width: 300, height: 200 };
  resized.forEach((tell) => tell());
  expect(await put).toBe(true);
  expect(chip.sizes).toEqual([[300, 200]]);
  stage.close();
  // Closed while it waits: the wait ends too.
  size = { width: 0, height: 0 };
  const other = open();
  const never = other.put(box, build, data, how);
  other.close();
  expect(await never).toBe(false);
});

it("keeps the last drawing until the next one is there", async () => {
  const stage = open();
  await stage.put(box, build, data, how);
  let ready: (one: HeroScene) => void = () => {};
  const next = stage.put(
    box,
    (on) => {
      build(on as never);
      return new Promise((done) => (ready = done));
    },
    data,
    how,
  );
  await tick();
  // A new size would empty the sheet.
  expect(chip.sizes).toHaveLength(1);
  ready(scene());
  expect(await next).toBe(true);
  expect(chip.sizes).toHaveLength(2);
  stage.close();
});

it("draws again on coming back, and says so when it was taken meanwhile", async () => {
  const stage = open();
  await stage.put(box, build, data, how);
  await tick();
  const before = chip.renders;
  hidden = true;
  document.dispatchEvent(new Event("visibilitychange"));
  await tick();
  expect(chip.renders).toBe(before);
  hidden = false;
  document.dispatchEvent(new Event("visibilitychange"));
  await tick();
  expect(chip.renders).toBe(before + 1);
  // Taken without a word.
  chip.lost = true;
  window.dispatchEvent(new Event("pageshow"));
  expect(ends).toEqual(["lost"]);
  expect(box.querySelector("canvas")).toBeNull();
});
