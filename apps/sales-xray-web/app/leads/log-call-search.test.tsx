// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { resetBackCloseForTests } from "../ui/back-close";
import { LogCallSheet } from "./log-call-sheet";

const AMBER = "11111111-1111-4111-8111-111111111111";
const JADE = "22222222-2222-4222-8222-222222222222";
const JASPER = "33333333-3333-4333-8333-333333333333";

/** Every search that went out, answered by the test when it wants to. */
type Asked = {
  search: string;
  answer: (...people: [string, string][]) => Promise<void>;
  fail: () => Promise<void>;
};
let host: HTMLDivElement, root: Root, asked: Asked[];
const onPick = vi.fn();

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  asked = [];
  onPick.mockReset();
  vi.stubGlobal(
    "fetch",
    // Answers even after the search was given up, as a late network can.
    vi.fn<typeof fetch>(
      (url) =>
        new Promise((resolve, reject) => {
          asked.push({
            search:
              new URL(String(url), "https://x.test").searchParams.get(
                "search",
              ) ?? "",
            answer: (...people) =>
              act(async () => {
                resolve(
                  Response.json({
                    leads: people.map(([lead_id, name]) => ({ lead_id, name })),
                    total: people.length,
                    next_offset: null,
                  }),
                );
                await vi.advanceTimersByTimeAsync(1);
              }),
            fail: () =>
              act(async () => {
                reject(new TypeError("network"));
                await vi.advanceTimersByTimeAsync(1);
              }),
          });
        }),
    ),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      <LogCallSheet team={false} onClose={vi.fn()} onPick={onPick} />,
    ),
  );
  await wait(1);
  await asked[0].answer([AMBER, "Amber Kite"], [JADE, "Jade Window"]);
  expect(names()).toEqual(["Amber Kite", "Jade Window"]);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  resetBackCloseForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const wait = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const rows = () => [
  ...document.querySelectorAll<HTMLButtonElement>(
    '[data-sx-feature="log_call_pick_lead"]',
  ),
];
const names = () =>
  rows().map((row) => row.querySelector("strong")!.textContent);
const loading = () =>
  document.querySelector('[aria-label="Loading leads"]') !== null;
const retry = () =>
  [...document.querySelectorAll("button")].find(
    (button) => button.textContent === "Try again",
  );
async function type(words: string) {
  const input = document.querySelector<HTMLInputElement>("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, words);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("takes the old people away at once and waits for a slow answer", async () => {
  await type("Jade");
  // Before the search has even gone out.
  expect(asked).toHaveLength(1);
  expect(names()).toEqual([]);
  expect(loading()).toBe(true);
  // A full sheet of loading rows, so it does not shrink under a finger.
  expect(
    document.querySelectorAll('[aria-label="Loading leads"] li'),
  ).toHaveLength(12);
  await wait(4_500);
  expect(asked.map(({ search }) => search)).toEqual(["", "Jade"]);
  expect(names()).toEqual([]);
  expect(loading()).toBe(true);
  await asked[1].answer([JADE, "Jade Window"]);
  expect(loading()).toBe(false);
  expect(names()).toEqual(["Jade Window"]);
  await act(async () => rows()[0].click());
  expect(onPick.mock.calls).toEqual([[JADE]]);
});

it("offers only Try again after a failed answer", async () => {
  await type("Jade");
  await wait(300);
  await asked[1].fail();
  expect(names()).toEqual([]);
  expect(loading()).toBe(false);
  expect(retry()).toBeDefined();
  await act(async () => retry()!.click());
  // Asking again: no failure line and nobody to pick until the answer is there.
  expect(retry()).toBeUndefined();
  expect(names()).toEqual([]);
  expect(loading()).toBe(true);
  await wait(300);
  expect(asked.at(-1)!.search).toBe("Jade");
  await asked.at(-1)!.answer([JADE, "Jade Window"]);
  expect(names()).toEqual(["Jade Window"]);
  // A failure belongs to its own text too.
  await type("Jad");
  await wait(300);
  await asked.at(-1)!.fail();
  await type("Ja");
  expect(retry()).toBeUndefined();
  expect(loading()).toBe(true);
});

it("ignores answers that come late for an older text", async () => {
  await type("Ja");
  await wait(300);
  await type("Jade");
  await wait(300);
  await type("Jasper");
  await wait(300);
  const [, ja, jade, jasper] = asked;
  expect([ja, jade, jasper].map(({ search }) => search)).toEqual([
    "Ja",
    "Jade",
    "Jasper",
  ]);
  // Older, before the right one.
  await jade.answer([JADE, "Jade Window"]);
  expect(names()).toEqual([]);
  expect(loading()).toBe(true);
  await jasper.answer([JASPER, "Jasper Pond"]);
  expect(names()).toEqual(["Jasper Pond"]);
  // Older, after the right one: a failure and its people both stay out.
  await ja.fail();
  expect(names()).toEqual(["Jasper Pond"]);
  expect(retry()).toBeUndefined();
});
