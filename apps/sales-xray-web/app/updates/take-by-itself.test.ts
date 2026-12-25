import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  AWAY_CLOSE_MS,
  AWAY_RETURN_MS,
  BEAT_MS,
  takeByItself,
  type Taker,
} from "./take-by-itself";

let sight: "visible" | "hidden" = "visible";
let stop: () => void;
let taker: { [K in keyof Taker]: ReturnType<typeof vi.fn> };
const see = async (next: typeof sight) => {
  sight = next;
  document.dispatchEvent(new Event("visibilitychange"));
  await vi.advanceTimersByTimeAsync(0);
};
const start = (over: Partial<Record<keyof Taker, unknown>> = {}) => {
  taker = {
    way: vi.fn(() => "close"),
    reread: vi.fn(async () => undefined),
    waiting: vi.fn(() => true),
    busy: vi.fn(() => false),
    take: vi.fn(async () => true),
    lastTap: vi.fn(() => -Infinity),
    lastTouch: vi.fn(() => -Infinity),
    missed: vi.fn(),
  };
  for (const [key, value] of Object.entries(over))
    taker[key as keyof Taker].mockImplementation(value as () => never);
  stop = takeByItself(taker as unknown as Taker);
};
beforeEach(() => {
  vi.useFakeTimers();
  sight = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => sight);
});
afterEach(() => {
  stop();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("closes out of sight after some minutes, once", async () => {
  start();
  await see("hidden");
  await vi.advanceTimersByTimeAsync(AWAY_CLOSE_MS - BEAT_MS);
  expect(taker.take).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(10 * BEAT_MS);
  expect(taker.take).toHaveBeenCalledTimes(1);
  // Out of sight it asks the phone, not the internet.
  expect(taker.reread).toHaveBeenCalledWith(false);
});

it("never closes while the app is in sight, or when it came back in time", async () => {
  start();
  await vi.advanceTimersByTimeAsync(3_600_000);
  await see("hidden");
  await vi.advanceTimersByTimeAsync(60_000);
  await see("visible");
  await vi.advanceTimersByTimeAsync(3_600_000);
  expect(taker.take).not.toHaveBeenCalled();
});

it("never closes in the face of somebody opening a frozen app", async () => {
  start();
  await see("hidden");
  await vi.advanceTimersByTimeAsync(2 * BEAT_MS);
  // Frozen for an hour: the timer's next beat is the thaw, just before the
  // page hears that it is seen again.
  vi.setSystemTime(Date.now() + 3_600_000);
  await vi.advanceTimersByTimeAsync(BEAT_MS);
  expect(taker.take).not.toHaveBeenCalled();
  await see("visible");
  expect(taker.take).not.toHaveBeenCalled();
  // It couldn't be taken: the pop-up may offer it.
  expect(taker.missed).toHaveBeenCalledTimes(1);
});

it.each(["busy", "nothing waits"])("leaves the app alone: %s", async (why) => {
  start(why === "busy" ? { busy: () => true } : { waiting: () => false });
  await see("hidden");
  await vi.advanceTimersByTimeAsync(3_600_000);
  expect(taker.take).not.toHaveBeenCalled();
});

it("waits much longer after a tap that led out of the app", async () => {
  start({ lastTap: () => Date.now() - 500 });
  await see("hidden");
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  expect(taker.take).not.toHaveBeenCalled();
});

it.each(["reload", "swap"])(
  "%s: on coming back after some minutes",
  async (way) => {
    start({ way: () => way });
    await see("hidden");
    await vi.advanceTimersByTimeAsync(AWAY_RETURN_MS - 1_000);
    await see("visible");
    expect(taker.take).not.toHaveBeenCalled();
    await see("hidden");
    await vi.advanceTimersByTimeAsync(AWAY_RETURN_MS + 1_000);
    expect(taker.take).not.toHaveBeenCalled();
    await see("visible");
    expect(taker.reread).toHaveBeenLastCalledWith(way === "reload");
    expect(taker.take).toHaveBeenCalledTimes(1);
  },
);

it("lets a finger win: a touch while it asked leaves the screen as it is", async () => {
  start({ way: () => "reload", lastTouch: () => Date.now() });
  await see("hidden");
  await vi.advanceTimersByTimeAsync(AWAY_RETURN_MS + 1_000);
  await see("visible");
  expect(taker.take).not.toHaveBeenCalled();
  expect(taker.missed).toHaveBeenCalledTimes(1);
});
