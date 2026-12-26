// @vitest-environment happy-dom
import { act, Activity } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MoneyCoins, WAIT_MS, mayFall } from "./money-coins";
import { FALL_S, LIT_S, TAP_S } from "./money-coins-vessel";
import { openDrawing } from "../ui/drawings";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

type Drawn = { at: number; tap: number | null; lit: number | null };
type Fake = {
  canvas: HTMLCanvasElement;
  theme: string;
  draws: Drawn[];
  sizes: number[][];
  ended: number;
  lost: boolean;
};
const made = vi.hoisted(() => ({ scenes: [] as unknown[], fails: false }));
vi.mock("./money-coins-scene", () => ({
  CoinsScene: class {
    me: Fake;
    constructor(canvas: HTMLCanvasElement, _: unknown, theme: string) {
      if (made.fails) throw new Error("no WebGL here");
      this.me = {
        canvas,
        theme,
        draws: [],
        sizes: [],
        ended: 0,
        lost: false,
      };
      made.scenes.push(this.me);
    }
    size(...size: number[]) {
      this.me.sizes.push(size);
    }
    theme(theme: string) {
      this.me.theme = theme;
    }
    async ready() {}
    draw(at: number, tap: number | null, lit: number | null) {
      if (this.me.lost) return false;
      this.me.draws.push({ at, tap, lit });
      return true;
    }
    end() {
      this.me.ended += 1;
    }
  },
}));
const scenes = made.scenes as Fake[];

let root: Root;
let card: HTMLElement;
let frames: Map<number, FrameRequestCallback>;
let now = 0;
let looks: {
  near: (seen: boolean) => void;
  seen: (part: number) => void;
  /** What is taken off the screen's foot. */
  foot?: string;
};
let resized = () => {};
let box = { width: 324, height: 144 };
let asked: string[];
let online = true;

const settle = async () => {
  for (let turn = 0; turn < 8; turn += 1)
    await act(async () => new Promise((done) => setTimeout(done, 0)));
};
const picture = () => card.querySelector<HTMLElement>("[data-coins-host] > *")!;
/** Lets the clock run, a frame at a time, as long as frames are asked for. */
const run = (ms: number, gap = 1000 / 60) => {
  let count = 0;
  for (let gone = 0; gone < ms; gone += gap) {
    now += gap;
    const due = [...frames.values()];
    frames.clear();
    due.forEach((tell) => tell(now));
    count += due.length;
  }
  return count;
};
const show = async (slipping = 100_000, coming = 240_000, calm = false) => {
  await act(async () =>
    root.render(
      <Activity mode="visible">
        <span data-coins-host="">
          <MoneyCoins slipping={slipping} coming={coming} calm={calm} />
        </span>
        {(["slipping", "coming"] as const).map((half) => (
          <button
            key={half}
            type="button"
            data-half={half}
            aria-expanded="false"
          />
        ))}
      </Activity>,
    ),
  );
};
const hide = async () => {
  await act(async () => root.render(<Activity mode="hidden">{null}</Activity>));
};
const press = (half: string) =>
  card.querySelector<HTMLElement>(`button[data-half="${half}"]`)!.click();

const plays: string[] = [];
beforeEach(() => {
  scenes.length = 0;
  plays.length = 0;
  made.fails = false;
  online = true;
  asked = [];
  now = 1_000;
  frames = new Map();
  box = { width: 324, height: 144 };
  window.sessionStorage.clear();
  document.documentElement.dataset.theme = "light";
  let id = 0;
  vi.stubGlobal("requestAnimationFrame", (tell: FrameRequestCallback) => {
    frames.set((id += 1), tell);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (one: number) => frames.delete(one));
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  looks = { near: () => undefined, seen: () => undefined };
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(
        tell: (all: object[]) => void,
        {
          threshold,
          rootMargin,
        }: { threshold?: number[]; rootMargin?: string },
      ) {
        if (threshold) looks.foot = rootMargin;
        if (threshold)
          looks.seen = (part) =>
            tell([{ isIntersecting: part > 0, intersectionRatio: part }]);
        else looks.near = (isIntersecting) => tell([{ isIntersecting }]);
      }
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(tell: () => void) {
        resized = tell;
      }
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => {
      asked.push(path);
      // One coin with one picture.
      return online
        ? Response.json([1, 5, 1, 0, 0, 0, 0, 0, 0, 1])
        : new Response("", { status: 404 });
    }),
  );
  vi.stubGlobal(
    "Audio",
    class {
      volume = 1;
      constructor(private readonly src: string) {}
      play() {
        plays.push(`${this.src} ${this.volume}`);
        return Promise.resolve();
      }
    },
  );
  for (const [side, key] of [
    ["clientWidth", "width"],
    ["clientHeight", "height"],
  ] as const)
    vi.spyOn(HTMLElement.prototype, side, "get").mockImplementation(
      () => box[key],
    );
  card = document.createElement("section");
  card.dataset.money = "";
  document.body.append(card);
  root = createRoot(card);
});
afterEach(async () => {
  await act(async () => root.unmount());
  card.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete document.documentElement.dataset.sxGlass;
});

/** On screen, loaded, and falling. */
const fall = async (...sums: Parameters<typeof show>) => {
  await show(...sums);
  looks.near(true);
  looks.seen(1);
  await settle();
  return scenes.at(-1)!;
};
const rests = () => picture().hasAttribute("data-rest");
const live = () => picture().hasAttribute("data-live");
const stills = () =>
  Array.from(picture().querySelectorAll("[data-when]"), (still) => [
    still.getAttribute("data-when"),
    ...Array.from(
      still.querySelectorAll("i"),
      (one) =>
        /coins-v1\/(.+)-light/.exec(one.style.getPropertyValue("--light"))?.[1],
    ),
  ]);

describe("the coins' stills", () => {
  it.each([
    ["both", 100_000, 240_000, "right-12", "left-5"],
    ["all late, none yet", 70_000, 0, "right-none", "left-7"],
    ["nothing slipping", 0, 325_000, "right-13", "left-none"],
  ])("%s", async (_, slipping, coming, right, left) => {
    await show(slipping, coming);
    expect(stills()).toEqual([
      [
        "wait",
        right === "right-none" ? right : "right-open",
        left === "left-none" ? left : "left-open",
      ],
      ["rest", right, left],
    ]);
    expect(rests()).toBe(false);
  });

  it.each([
    [
      "reduced motion",
      () => vi.stubGlobal("matchMedia", () => ({ matches: true })),
    ],
    ["lite glass", () => (document.documentElement.dataset.sxGlass = "lite")],
    [
      "a saved connection",
      () => vi.stubGlobal("navigator", { connection: { saveData: true } }),
    ],
    ["2 GB of memory", () => vi.stubGlobal("navigator", { deviceMemory: 2 })],
  ])("stands alone for %s: nothing is loaded", async (_, set) => {
    expect(mayFall()).toBe(true);
    set();
    expect(mayFall()).toBe(false);
    await fall();
    expect(rests()).toBe(true);
    expect(stills()).toEqual([["rest", "right-12", "left-5"]]);
    expect(scenes).toEqual([]);
    expect(asked).toEqual([]);
    expect(card.querySelector("canvas")).toBeNull();
    expect(frames.size).toBe(0);
  });

  it("stands alone on a computer", async () => {
    await fall(100_000, 240_000, true);
    expect(rests()).toBe(true);
    expect(asked).toEqual([]);
  });
});

describe("the fall", () => {
  it("loads near the screen and waits until the glass is on it", async () => {
    await show();
    await settle();
    expect(asked).toEqual([]);
    looks.near(true);
    looks.seen(0);
    await settle();
    expect(asked).toEqual([
      "/home-fx/coins-v1/left-5.json",
      "/home-fx/coins-v1/through.json",
      "/home-fx/coins-v1/right-12.json",
    ]);
    // The empty box is drawn once, over its own still.
    expect(scenes[0]!.draws).toEqual([{ at: 0, tap: null, lit: null }]);
    expect(live()).toBe(true);
    looks.seen(0.4);
    expect(frames.size).toBe(0);
    looks.seen(1);
    expect(frames.size).toBe(1);
  });

  it("never leaves an empty box where its foot is not all on screen", async () => {
    await show();
    looks.near(true);
    await settle();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    looks.seen(0.5);
    vi.advanceTimersByTime(800);
    expect(frames.size).toBe(0);
    vi.advanceTimersByTime(200);
    expect(frames.size).toBe(1);
    expect(run(3_000)).toBeGreaterThan(0);
    expect(rests()).toBe(true);
  });

  it("leaves room for the phone's bar on the page, and none in a sheet over it", async () => {
    vi.stubGlobal("innerWidth", 390);
    await show();
    expect(looks.foot).toBe("0px 0px -84px");
    await hide();
    const sheet = document.createElement("dialog");
    card.before(sheet);
    sheet.append(card);
    await show();
    expect(looks.foot).toBe("0px 0px 0px");
    sheet.replaceWith(card);
  });

  it("ends by itself in 2.5 seconds, and then draws nothing", async () => {
    const scene = await fall();
    run(2_500);
    expect(scene.draws.at(-1)!.at).toBe(FALL_S);
    expect(frames.size).toBe(0);
    const count = scene.draws.length;
    expect(run(5_000)).toBe(0);
    expect(scene.draws.length).toBe(count);
    expect(live() && rests()).toBe(true);
  });

  it("does not make up for a pause: no coin jumps", async () => {
    const scene = await fall();
    run(200);
    const { at } = scene.draws.at(-1)!;
    now += 60_000;
    run(10);
    expect(scene.draws.at(-1)!.at - at).toBeLessThanOrEqual(0.051);
    run(3_000);
    expect(live()).toBe(true);
  });

  it("lies there when it left the screen while falling", async () => {
    const scene = await fall();
    run(600);
    // A little off the edge is still seen.
    looks.seen(0.5);
    expect(frames.size).toBe(1);
    looks.seen(0);
    expect(frames.size).toBe(0);
    expect(scene.draws.at(-1)!.at).toBe(FALL_S);
    looks.seen(1);
    expect(frames.size).toBe(0);
  });

  it("falls once a visit: back on Home the coins lie there at once", async () => {
    const first = await fall();
    run(500);
    await hide();
    expect(first.ended).toBe(1);
    expect(card.querySelector("canvas")).toBeNull();
    await fall();
    expect(rests()).toBe(true);
    expect(live()).toBe(false);
    expect(scenes.length).toBe(1);
    expect(frames.size).toBe(0);
  });

  it("falls with a new canvas when it had not begun before", async () => {
    await show();
    looks.near(true);
    await settle();
    await hide();
    expect(scenes[0]!.ended).toBe(1);
    await fall();
    expect(scenes.length).toBe(2);
    expect(scenes[1]!.canvas).not.toBe(scenes[0]!.canvas);
    expect(frames.size).toBe(1);
  });

  it("draws again for another size and another theme, once each", async () => {
    const scene = await fall();
    run(2_500);
    const count = scene.draws.length;
    box = { width: 360, height: 150 };
    resized();
    expect(scene.sizes.at(-1)!.slice(0, 2)).toEqual([360, 150]);
    expect(scene.sizes.at(-1)![2]).toBeLessThanOrEqual(2);
    document.documentElement.dataset.theme = "dark";
    await settle();
    expect(scene.theme).toBe("dark");
    expect(scene.draws.length).toBe(count + 2);
    expect(frames.size).toBe(0);
    // Hidden with another tab it has no size: it keeps what it shows.
    box = { width: 0, height: 0 };
    resized();
    expect(scene.draws.length).toBe(count + 2);
    expect(live()).toBe(true);
  });
});

describe("when the drawing can't be had", () => {
  const still = (scene?: Fake) => {
    expect(rests()).toBe(true);
    expect(live()).toBe(false);
    expect(card.querySelector("canvas")).toBeNull();
    expect(frames.size).toBe(0);
    if (scene) expect(scene.ended).toBe(1);
  };

  it("a lost context leaves the still", async () => {
    const scene = await fall();
    run(500);
    scene.canvas.dispatchEvent(new Event("webglcontextlost"));
    still(scene);
    resized();
    press("slipping");
    expect(frames.size).toBe(0);
  });

  it("a context lost unseen is found at the next drawing", async () => {
    const scene = await fall();
    run(2_500);
    scene.lost = true;
    resized();
    still(scene);
  });

  it("a recording that is missing leaves the still", async () => {
    online = false;
    await fall();
    still();
  });

  it("a phone without the 3D leaves the still", async () => {
    made.fails = true;
    await fall();
    still();
  });

  it("a load that takes too long leaves the still, not an empty box", async () => {
    vi.stubGlobal("fetch", () => new Promise(() => undefined));
    await show();
    looks.near(true);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    looks.seen(1);
    vi.advanceTimersByTime(WAIT_MS - 100);
    expect(rests()).toBe(false);
    vi.advanceTimersByTime(200);
    still();
  });

  it("a slow phone goes over to the still after its first frames", async () => {
    const scene = await fall();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    run(1_200, 70);
    expect(rests()).toBe(true);
    expect(live()).toBe(false);
    expect(scene.draws.at(-1)!.at).toBeLessThan(FALL_S / 2);
    vi.advanceTimersByTime(400);
    still(scene);
  });

  it("a phone at 30 frames a second is not a slow one", async () => {
    const scene = await fall();
    run(3_000, 1000 / 30);
    expect(scene.draws.at(-1)!.at).toBe(FALL_S);
    expect(live()).toBe(true);
  });
});

describe("a tap", () => {
  it("on the left sends a few more through, then all is still", async () => {
    const scene = await fall();
    press("slipping");
    run(2_500);
    // Not while they fall.
    expect(scene.draws.every(({ tap }) => tap === null)).toBe(true);
    press("slipping");
    run(TAP_S * 1000 + 100);
    expect(scene.draws.some(({ tap }) => (tap ?? 0) > 0.5)).toBe(true);
    expect(scene.draws.at(-1)).toEqual({ at: FALL_S, tap: null, lit: null });
    expect(frames.size).toBe(0);
  });

  it("on the right lights the pile for a moment", async () => {
    const scene = await fall();
    run(2_500);
    press("coming");
    run(LIT_S * 1000 + 100);
    expect(scene.draws.some(({ lit }) => (lit ?? 0) > 0.5)).toBe(true);
    expect(frames.size).toBe(0);
    expect(plays).toEqual([]);
  });

  it("makes its sound once a visit, softly", async () => {
    await fall();
    expect(plays).toEqual([]);
    run(2_500);
    press("slipping");
    run(1_500);
    press("slipping");
    run(1_500);
    expect(plays).toEqual(["/home-fx/risk-fire-v1.mp3 0.4"]);
  });

  it("on an empty side does nothing", async () => {
    await fall(0, 325_000);
    run(2_500);
    press("slipping");
    expect(frames.size).toBe(0);
    expect(plays).toEqual([]);
  });
});

describe("the drawing that is taken away", () => {
  it("is drawn again on coming back, or leaves the still", async () => {
    const scene = await fall();
    run(2_500);
    const count = scene.draws.length;
    document.dispatchEvent(new Event("visibilitychange"));
    expect(scene.draws).toHaveLength(count + 1);
    expect(live()).toBe(true);
    scene.lost = true;
    window.dispatchEvent(new Event("pageshow"));
    expect(live()).toBe(false);
    expect(rests()).toBe(true);
    expect(card.querySelector("canvas")).toBeNull();
  });

  it("makes room when others stand on the page", async () => {
    const scene = await fall();
    const closed = vi.fn();
    const gone = [openDrawing(closed, true), openDrawing(closed)];
    expect(scene.ended).toBe(1);
    expect(rests()).toBe(true);
    expect(card.querySelector("canvas")).toBeNull();
    expect(closed).not.toHaveBeenCalled();
    gone.forEach((close) => close());
  });
});
