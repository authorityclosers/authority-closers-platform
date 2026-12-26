import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  AHEAD_MOST,
  readAhead,
  REST_MS,
  YOUNG_MS,
  type AheadStep,
} from "./ahead";

let asked: string[];
let flying: number;
let most: number;
const step = (
  name: string,
  how: {
    age?: number | null;
    reads?: number;
    takes?: number;
    fails?: number;
  } = {},
): AheadStep => ({
  name,
  reads: how.reads ?? 1,
  age: () => how.age ?? null,
  read: async () => {
    asked.push(name);
    flying += 1;
    most = Math.max(most, flying);
    await new Promise((done) => setTimeout(done, how.takes ?? 100));
    flying -= 1;
    if (how.fails !== undefined)
      throw Object.assign(new Error("no"), { status: how.fails });
  },
});
const many = (count: number) =>
  Array.from({ length: count }, (_, index) => step(`read-${index}`));
let visible: DocumentVisibilityState;
let stop: () => void = () => {};

beforeEach(() => {
  vi.useFakeTimers();
  asked = [];
  flying = 0;
  most = 0;
  visible = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(
    () => visible,
  );
});
afterEach(() => {
  stop();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("waits until it is quiet, then reads one at a time", async () => {
  stop = readAhead(many(3));
  await vi.advanceTimersByTimeAsync(REST_MS - 50);
  expect(asked).toEqual([]);
  await vi.advanceTimersByTimeAsync(100);
  expect(asked).toEqual(["read-0"]);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(asked).toEqual(["read-0", "read-1", "read-2"]);
  expect(most).toBe(1);
});

it("makes no more than its few requests, whatever each step takes", async () => {
  stop = readAhead(many(40));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(asked).toHaveLength(AHEAD_MOST);
  stop();
  asked = [];
  stop = readAhead(
    [step("two", { reads: 2 }), step("three", { reads: 3 }), step("one")],
    {
      most: 4,
    },
  );
  await vi.advanceTimersByTimeAsync(60_000);
  // Three more would be one too many; the small one still fits.
  expect(asked).toEqual(["two", "one"]);
});

it("stops while the person acts and for two seconds after", async () => {
  stop = readAhead(many(3));
  await vi.advanceTimersByTimeAsync(REST_MS + 50);
  expect(asked).toHaveLength(1);
  window.dispatchEvent(new Event("pointerdown"));
  await vi.advanceTimersByTimeAsync(1_500);
  window.dispatchEvent(new Event("scroll"));
  await vi.advanceTimersByTimeAsync(REST_MS - 100);
  expect(asked).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(asked).toHaveLength(3);
});

it("reads nothing while the app is hidden or offline", async () => {
  visible = "hidden";
  stop = readAhead(many(2));
  await vi.advanceTimersByTimeAsync(20_000);
  expect(asked).toEqual([]);
  visible = "visible";
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(asked).toEqual([]);
  online.mockReturnValue(true);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(asked).toHaveLength(2);
});

it("asks for nothing it has from a moment ago", async () => {
  stop = readAhead([
    step("young", { age: YOUNG_MS - 1 }),
    step("old", { age: YOUNG_MS }),
    step("none"),
  ]);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(asked).toEqual(["old", "none"]);
});

it.each([429, 500, 503, 401, 0])(
  "leaves a server that answers %i alone for this start",
  async (fails) => {
    stop = readAhead([step("first", { fails }), ...many(3)]);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(asked).toEqual(["first"]);
  },
);

it.each([403, 404])(
  "goes on after a %i: only that one is not theirs",
  async (fails) => {
    stop = readAhead([step("first", { fails }), ...many(2)]);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(asked).toEqual(["first", "read-0", "read-1"]);
  },
);

it("ends for good when it is stopped", async () => {
  stop = readAhead(many(5));
  await vi.advanceTimersByTimeAsync(REST_MS + 50);
  stop();
  await vi.advanceTimersByTimeAsync(20_000);
  expect(asked).toEqual(["read-0"]);
});
