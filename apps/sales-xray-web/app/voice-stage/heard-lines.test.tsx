import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { EarlyWords } from "../early-words";
import { chooseLines, HEARD_LINE_MS, HeardLines } from "./heard-lines";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const words = (
  lines: readonly (readonly [number, string])[],
  voices = 2,
): EarlyWords => ({
  turns: [],
  lines: lines.map(([voice, text], index) => ({
    id: `s${index}:0`,
    voice,
    startMs: index * 1_000,
    text,
  })),
  voices,
  durationMs: lines.length * 1_000,
});
const three = words([
  [0, "How do new clients usually come in?"],
  [1, "Mostly referrals and some inbound."],
  [0, "What has stopped that so far?"],
]);

let root: Root;
let container: HTMLDivElement;
let looking: DocumentVisibilityState;
const show = (said: EarlyWords | null, step = "Finding key moments") =>
  act(async () => root.render(<HeardLines words={said}>{step}</HeardLines>));
const wait = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
/** The line that stands now: its words and its side. */
const line = () => {
  const now = container.querySelector("[data-side]:not([data-gone])");
  return now ? [now.getAttribute("data-side"), now.textContent] : null;
};

beforeEach(() => {
  vi.useFakeTimers();
  looking = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(
    () => looking,
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("says the step until there are words, in the same place", async () => {
  await show(null);
  expect(container.textContent).toBe("Finding key moments");
  expect(line()).toBeNull();
  await show(words([]));
  expect(line()).toBeNull();
  await show(three);
  expect(line()).toEqual(["left", "How do new clients usually come in?"]);
  // The step stays for a screen reader; the moving lines are not read out.
  const step = container.querySelector("p:not([data-side])");
  expect(step?.textContent).toBe("Finding key moments");
  expect(step?.getAttribute("aria-hidden")).toBeNull();
  expect(
    container.querySelector("[data-side]")?.getAttribute("aria-hidden"),
  ).toBe("true");
});

it("walks through the call, each voice on its own side, and starts again", async () => {
  await show(three);
  await wait(HEARD_LINE_MS);
  expect(line()).toEqual(["right", "Mostly referrals and some inbound."]);
  // The one before is leaving, never more than one.
  expect(container.querySelectorAll("[data-side][data-gone]")).toHaveLength(1);
  await wait(HEARD_LINE_MS);
  expect(line()).toEqual(["left", "What has stopped that so far?"]);
  await wait(HEARD_LINE_MS);
  expect(line()?.[1]).toBe("How do new clients usually come in?");
});

it("stands still while nobody looks", async () => {
  await show(three);
  looking = "hidden";
  await wait(HEARD_LINE_MS * 5);
  expect(line()?.[1]).toBe("How do new clients usually come in?");
  looking = "visible";
  await wait(HEARD_LINE_MS);
  expect(line()?.[1]).toBe("Mostly referrals and some inbound.");
});

it("puts a call with one voice in the middle, and one line stands", async () => {
  await show(words([[0, "Please call me back after five today."]], 1));
  expect(line()).toEqual(["middle", "Please call me back after five today."]);
  await wait(HEARD_LINE_MS * 3);
  expect(line()?.[1]).toBe("Please call me back after five today.");
  expect(container.querySelector("[data-side][data-gone]")).toBeNull();
});

it("shows only lines that two lines of the box hold whole", () => {
  const measure = (text: string) => text.length * 10;
  const said = words([
    [0, "Short enough for two lines"],
    [1, "This one is a good deal longer than two lines can hold"],
  ]);
  expect(
    chooseLines(said, { width: 200, measure }).map(({ text }) => text),
  ).toEqual(["Short enough for two lines"]);
  expect(chooseLines(said, { width: 400, measure })).toHaveLength(2);
});

it("walks a long call from its start to its end in call order", () => {
  const long = words(
    Array.from({ length: 300 }, (_, index) => [
      index % 2,
      `Line ${index} says something real${index % 7 ? "" : "?"}`,
    ]),
  );
  const chosen = chooseLines(long, null);
  expect(chosen).toHaveLength(18);
  const at = chosen.map(({ startMs }) => startMs);
  expect(at).toEqual([...at].sort((a, b) => a - b));
  expect(at[0]).toBeLessThan(17_000);
  expect(at.at(-1)).toBeGreaterThan(282_000);
});

it("keeps two lines of room at any text size and moves nothing for those who ask", () => {
  const css = readFileSync(
    join(process.cwd(), "app/voice-stage/heard-lines.module.css"),
    "utf8",
  );
  expect(css).toMatch(/\.heard \{[^}]*min-height: 2lh;/u);
  expect(css).not.toMatch(/overflow|ellipsis|line-clamp/u);
  const calm = css.slice(css.indexOf("prefers-reduced-motion"));
  expect(calm.match(/animation: none;/gu)).toHaveLength(2);
});
