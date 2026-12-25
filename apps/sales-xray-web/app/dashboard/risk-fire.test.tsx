// @vitest-environment happy-dom
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { act, Activity } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BURN_MS, heat, mayBurn, RiskFire } from "./risk-fire";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  vi.unstubAllGlobals();
  document.documentElement.removeAttribute("data-sx-glass");
  document.body.replaceChildren();
});

const motion = (reduced: boolean) =>
  vi.stubGlobal("matchMedia", () => ({ matches: reduced }));

describe("the fire under Revenue at risk", () => {
  it("rises, then dies down to nothing", () => {
    expect(heat(0)).toBe(0);
    expect(heat(1_000)).toBe(1);
    expect(heat(BURN_MS - 900)).toBeLessThan(0.6);
    expect(heat(BURN_MS)).toBe(0);
  });

  it("stays out for reduced motion and for a phone on lite glass", () => {
    motion(true);
    expect(mayBurn()).toBe(false);
    motion(false);
    expect(mayBurn()).toBe(true);
    document.documentElement.setAttribute("data-sx-glass", "lite");
    expect(mayBurn()).toBe(false);
  });

  it("asks for its picture only once the card is on screen", async () => {
    motion(false);
    let show: (seen: boolean) => void = () => undefined;
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(tell: (entries: { isIntersecting: boolean }[]) => void) {
          show = (isIntersecting) => tell([{ isIntersecting }]);
        }
        observe() {}
        disconnect() {}
      },
    );
    const asked: string[] = [];
    vi.stubGlobal(
      "Image",
      class {
        set src(url: string) {
          asked.push(url);
        }
      },
    );
    const host = document.createElement("section");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(<RiskFire />));
    expect(
      host.querySelector("canvas")?.closest('[aria-hidden="true"]'),
    ).not.toBeNull();
    show(false);
    expect(asked).toEqual([]);
    show(true);
    show(true);
    expect(asked).toEqual(["/home-fx/risk-fire-v1.webp"]);
    await act(async () => root.unmount());
  });

  it("ships its picture and its sound", () => {
    for (const file of ["risk-fire-v1.webp", "risk-fire-v1.mp3"])
      expect(existsSync(resolve(__dirname, "../../public/home-fx", file))).toBe(
        true,
      );
  });
});

/** A card with the fire in it, on a clock, a screen and a graphics chip that
 *  the test moves by hand. */
async function lightIt({ picture = true } = {}) {
  motion(false);
  let now = 1_000;
  vi.stubGlobal("performance", { now: () => now });
  let frames: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (tell: FrameRequestCallback) =>
    frames.push(tell),
  );
  vi.stubGlobal("cancelAnimationFrame", () => {
    frames = [];
  });
  let look: ((seen: boolean[]) => void) | null = null;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(tell: (entries: { isIntersecting: boolean }[]) => void) {
        look = (seen) =>
          tell(seen.map((isIntersecting) => ({ isIntersecting })));
      }
      observe() {}
      disconnect() {}
    },
  );
  let resized = () => {};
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
  const pictures: { onload?: () => void; onerror?: () => void }[] = [];
  vi.stubGlobal(
    "Image",
    class {
      constructor() {
        pictures.push(this);
      }
    },
  );
  const box = { width: 300, height: 80 };
  vi.spyOn(
    HTMLCanvasElement.prototype,
    "getBoundingClientRect",
  ).mockImplementation(() => box as DOMRect);
  // One context a canvas, for good, as a browser has it.
  const chips = new Map<
    HTMLCanvasElement,
    { lost: boolean; draws: string[] }
  >();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    function (this: HTMLCanvasElement) {
      const chip = chips.get(this) ?? { lost: false, draws: [] };
      chips.set(this, chip);
      const values = new Map<string, number>();
      const calls: Record<string, unknown> = {
        isContextLost: () => chip.lost,
        getProgramParameter: () => !chip.lost,
        getUniformLocation: (_: unknown, name: string) => name,
        uniform1f: (name: string, value: number) => values.set(name, value),
        getExtension: () => ({
          loseContext: () => {
            chip.lost = true;
          },
        }),
        drawArrays: () =>
          chip.draws.push(
            `${this.width}x${this.height} at ${values.get("t")} ${values.get("d") ? "dark" : "light"}`,
          ),
      };
      return new Proxy(
        {},
        { get: (_, name: string) => calls[name] ?? (() => ({})) },
      ) as never;
    },
  );
  const card = document.createElement("section");
  document.body.append(card);
  const root = createRoot(card);
  const draw = (mode: "visible" | "hidden") =>
    act(async () =>
      root.render(
        <div data-burns="">
          <Activity mode={mode}>
            <RiskFire />
          </Activity>
          <button data-ignite="" />
        </div>,
      ),
    );
  await draw("visible");
  const canvas = () => card.querySelector("canvas")!;
  const fire = {
    box,
    draw,
    pictures,
    canvas,
    root,
    see: (...seen: boolean[]) => look?.(seen),
    resize: () => resized(),
    tap: () => card.querySelector("button")!.click(),
    shown: () => card.querySelector("[data-lit]") !== null,
    burning: () => card.querySelector("[data-burning]") !== null,
    draws: () => chips.get(canvas())?.draws ?? [],
    lose(back = false) {
      chips.get(canvas())!.lost = !back;
      const told = new Event(
        back ? "webglcontextrestored" : "webglcontextlost",
        { cancelable: true },
      );
      canvas().dispatchEvent(told);
      return told;
    },
    /** The next frame, `ms` later. */
    pass(ms: number) {
      now += ms;
      const due = frames;
      frames = [];
      due.forEach((tell) => tell(now));
    },
  };
  if (picture) {
    fire.see(true);
    pictures[0]!.onload?.();
    fire.pass(40);
  }
  return fire;
}

const STILL = `at ${BURN_MS / 1_000}`;

describe("a fire that is never seen broken", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.documentElement.removeAttribute("data-theme");
  });

  it("burns on a new canvas when its tab is opened again", async () => {
    const fire = await lightIt();
    fire.pass(BURN_MS);
    const first = fire.canvas();
    expect(fire.shown()).toBe(true);
    await fire.draw("hidden");
    expect(fire.shown()).toBe(false);
    expect(first.isConnected).toBe(false);
    await fire.draw("visible");
    expect(fire.canvas()).not.toBe(first);
    expect(fire.shown()).toBe(false);
    fire.see(true);
    fire.pictures[1]!.onload?.();
    fire.pass(40);
    expect(fire.shown()).toBe(true);
    expect(fire.draws()).toHaveLength(1);
    await act(async () => fire.root.unmount());
  });

  it("goes at once when its drawing is taken, and stands again after", async () => {
    const fire = await lightIt();
    fire.pass(BURN_MS);
    // Without this the browser never gives the drawing back.
    expect(fire.lose().defaultPrevented).toBe(true);
    expect(fire.shown()).toBe(false);
    fire.tap();
    fire.pass(40);
    expect(fire.shown()).toBe(false);
    fire.lose(true);
    expect(fire.shown()).toBe(true);
    expect(fire.draws().at(-1)).toContain(STILL);
    expect(fire.burning()).toBe(false);
  });

  it("goes when a frame finds the drawing gone before it is told", async () => {
    const fire = await lightIt();
    fire
      .canvas()
      .getContext("webgl")!
      .getExtension("WEBGL_lose_context")!
      .loseContext();
    fire.pass(40);
    expect(fire.shown()).toBe(false);
    expect(fire.burning()).toBe(false);
  });

  it("draws the still glow again at another size and in another theme", async () => {
    const fire = await lightIt();
    fire.pass(BURN_MS);
    expect(fire.draws().at(-1)).toBe(`300x80 ${STILL} light`);
    fire.box.width = 700;
    fire.resize();
    expect(fire.draws().at(-1)).toBe(`700x80 ${STILL} light`);
    document.documentElement.setAttribute("data-theme", "dark");
    await vi.waitFor(() =>
      expect(fire.draws().at(-1)).toBe(`700x80 ${STILL} dark`),
    );
  });

  it("draws the still glow again when the app comes back", async () => {
    const fire = await lightIt();
    fire.pass(BURN_MS);
    const before = fire.draws().length;
    document.dispatchEvent(new Event("visibilitychange"));
    expect(fire.draws()).toHaveLength(before + 1);
    expect(fire.draws().at(-1)).toContain(STILL);
  });

  it("is never drawn at no size", async () => {
    const fire = await lightIt();
    const before = fire.draws().length;
    fire.box.width = 0;
    fire.box.height = 0;
    fire.pass(40);
    expect(fire.draws()).toHaveLength(before);
    expect(fire.shown()).toBe(false);
  });

  it("leaves the glass alone without its picture, and asks again on a tap", async () => {
    const fire = await lightIt({ picture: false });
    fire.see(true);
    fire.pictures[0]!.onerror?.();
    fire.pass(40);
    expect(fire.shown()).toBe(false);
    fire.tap();
    expect(fire.pictures).toHaveLength(2);
    fire.pictures[1]!.onload?.();
    fire.pass(40);
    expect(fire.shown()).toBe(true);
  });

  it("goes by where the card is now when several looks come at once", async () => {
    const fire = await lightIt({ picture: false });
    fire.see(true, false);
    expect(fire.pictures).toHaveLength(0);
    fire.see(false, true);
    expect(fire.pictures).toHaveLength(1);
  });
});
