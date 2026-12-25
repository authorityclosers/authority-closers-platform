import { afterEach, describe, expect, it, vi } from "vitest";

import {
  FrameWatch,
  readPhone,
  rememberSlow,
  stillReason,
  type Phone,
} from "./fallback";

const GOOD: Phone = {
  reducedMotion: false,
  saveData: false,
  connection: "4g",
  memory: 4,
  cores: 8,
  webgl: true,
  foundSlow: false,
};

/** Runs frames of these lengths; answers how many it took to give up. */
function run(watch: FrameWatch, lengths: number[], from = 0): number | null {
  let now = from;
  watch.begin();
  watch.frame(now);
  for (let i = 0; i < lengths.length; i++) {
    now += lengths[i];
    if (watch.frame(now)) return i + 1;
  }
  return null;
}
const frames = (count: number, ms: number) => Array<number>(count).fill(ms);

describe("who gets the still from the start", () => {
  it("lets a good phone try the live scene, also where the browser won't say", () => {
    expect(stillReason(GOOD)).toBeNull();
    expect(
      stillReason({
        ...GOOD,
        connection: undefined,
        memory: undefined,
        cores: undefined,
      }),
    ).toBeNull();
  });

  it.each([
    [{ reducedMotion: true }, "reduced-motion"],
    [{ saveData: true }, "save-data"],
    [{ connection: "3g" }, "slow-connection"],
    [{ connection: "slow-2g" }, "slow-connection"],
    [{ memory: 2 }, "small-phone"],
    [{ cores: 2 }, "small-phone"],
    [{ webgl: false }, "no-webgl"],
    [{ foundSlow: true }, "found-slow"],
  ] as const)("%o shows the still", (change, reason) => {
    expect(stillReason({ ...GOOD, ...change })).toBe(reason);
  });
});

describe("a phone that was found slow", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    sessionStorage.clear();
  });

  it("is remembered for this visit", () => {
    expect(readPhone().foundSlow).toBe(false);
    rememberSlow();
    expect(readPhone().foundSlow).toBe(true);
  });

  it("is no error where the browser keeps nothing", () => {
    const refuse = () => {
      throw new Error("refused");
    };
    vi.stubGlobal("sessionStorage", { getItem: refuse, setItem: refuse });
    expect(() => rememberSlow()).not.toThrow();
    expect(readPhone().foundSlow).toBe(false);
  });
});

describe("the watch on the frames", () => {
  it("keeps a smooth phone live, move after move", () => {
    const watch = new FrameWatch();
    for (let move = 0; move < 12; move++)
      expect(run(watch, frames(31, 16.7), move * 5_000)).toBeNull();
  });

  it("forgives a late frame here and there", () => {
    const watch = new FrameWatch();
    const mixed = Array.from({ length: 60 }, (_, i) => (i % 6 ? 16.7 : 50));
    expect(run(watch, mixed)).toBeNull();
  });

  it("gives up when a quarter of the frames come late", () => {
    const watch = new FrameWatch();
    const mixed = Array.from({ length: 60 }, (_, i) => (i % 3 ? 16.7 : 50));
    expect(run(watch, mixed)).not.toBeNull();
  });

  it("waits for enough movement before it judges", () => {
    // One move at 20 frames a second is half a second: not enough.
    const watch = new FrameWatch();
    expect(run(watch, frames(10, 50))).toBeNull();
    expect(run(watch, frames(10, 50), 9_000)).toBe(4);
  });

  it("does not wait on a phone that stands frozen", () => {
    expect(run(new FrameWatch(), [16.7, 300, 16.7, 300])).toBeNull();
    expect(run(new FrameWatch(), [16.7, 300, 300])).toBe(3);
  });

  it("counts neither the rest between moves nor a sleeping page", () => {
    const watch = new FrameWatch();
    for (let move = 0; move < 9; move++)
      expect(run(watch, frames(4, 16.7), move * 700)).toBeNull();
    expect(run(new FrameWatch(), frames(20, 60_000))).toBeNull();
  });

  it("forgets what is more than two seconds of movement ago", () => {
    const watch = new FrameWatch();
    expect(run(watch, frames(11, 50))).toBeNull();
    expect(run(watch, frames(180, 16.7), 5_000)).not.toBeNull();
    const fresh = new FrameWatch();
    expect(run(fresh, frames(180, 16.7))).toBeNull();
    // 24 late ones in the last two seconds of a good start.
    expect(run(fresh, frames(24, 50), 9_000)).not.toBeNull();
  });
});
