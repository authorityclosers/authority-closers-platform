import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { HomeOutline } from "./home-outline";
import {
  homeShapeInitScript,
  keptHomeRole,
  noteHomeNeeds,
  noteHomeQuiet,
  noteHomeRole,
} from "./home-shape";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const html = document.documentElement;
/** A new opening of the app: nothing is on <html> but what the script puts. */
function open(at: Date) {
  html.removeAttribute("data-home-quiet");
  html.removeAttribute("data-home-needs");
  html.removeAttribute("data-home-role");
  html.style.removeProperty("--home-needs-row");
  vi.setSystemTime(at);
  new Function(homeShapeInitScript())();
}
const quiet = () => html.hasAttribute("data-home-quiet");
const MORNING = new Date(2026, 11, 23, 9, 40);
const AFTERNOON = new Date(2026, 11, 23, 15, 5);

beforeEach(() => {
  vi.useFakeTimers();
  window.localStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
  html.removeAttribute("data-home-quiet");
  html.removeAttribute("data-home-needs");
  html.style.removeProperty("--home-needs-row");
});

// 23 Dec 2026: on a morning without calls Home first drew the day's numbers,
// then one line in their place, and everything under them jumped up.
it("expects no calls on the day's first opening in the morning, and calls after it", () => {
  open(MORNING);
  expect(quiet()).toBe(true);
  open(AFTERNOON);
  expect(quiet()).toBe(false);
});

it("goes by what Home showed last today, whatever the hour", () => {
  vi.setSystemTime(MORNING);
  noteHomeQuiet(false);
  open(MORNING);
  expect(quiet()).toBe(false);
  noteHomeQuiet(true);
  open(AFTERNOON);
  expect(quiet()).toBe(true);
});

it("knows nothing of today from another day", () => {
  vi.setSystemTime(new Date(2026, 11, 22, 18, 0));
  noteHomeQuiet(true);
  open(AFTERNOON);
  expect(quiet()).toBe(false);
  vi.setSystemTime(new Date(2026, 11, 22, 18, 0));
  noteHomeQuiet(false);
  open(MORNING);
  expect(quiet()).toBe(true);
});

it("keeps the shape of Needs you now beside the day, and its row's height", () => {
  vi.setSystemTime(AFTERNOON);
  noteHomeNeeds("row", 52);
  noteHomeQuiet(false);
  noteHomeNeeds("one");
  open(AFTERNOON);
  expect(html.getAttribute("data-home-needs")).toBe("one");
  expect(html.style.getPropertyValue("--home-needs-row")).toBe("52px");
  expect(quiet()).toBe(false);
});

it("opens as ever where the kept shape can't be read", () => {
  for (const kept of ["{", "null", '{"n":"<b>","h":"9000"}', "[]"]) {
    window.localStorage.setItem("sx:home-shape", kept);
    expect(() => open(AFTERNOON)).not.toThrow();
    expect(quiet()).toBe(false);
    expect(html.hasAttribute("data-home-needs")).toBe(false);
    expect(html.style.getPropertyValue("--home-needs-row")).toBe("");
  }
});

it("draws both outlines of the day, the round Controls button's place, and one of the two by the stylesheet", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async () => new Response("{}", { status: 404 })),
  );
  const host = document.createElement("div");
  document.body.append(host);
  const root: Root = createRoot(host);
  await act(async () => root.render(<HomeOutline manager />));
  const line = host.querySelector("[data-quiet-wait]");
  expect(line?.nextElementSibling?.querySelector("[data-deck]")).not.toBeNull();
  expect(host.querySelector("[data-controls-room]")).not.toBeNull();
  // The page takes the outline's place: its blocks do not come in again.
  expect(host.querySelector('[data-mode="team"][data-still]')).not.toBeNull();
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();

  const css = readFileSync(
    join(process.cwd(), "app/dashboard/team-floor.module.css"),
    "utf8",
  ).replace(/\s+/g, " ");
  expect(css).toContain(
    ":global(html[data-home-quiet]) .quietWait { display: flex; } :global(html[data-home-quiet]) .quietWait + .topDeck { display: none; }",
  );
  expect(css).toContain("[data-still] .block { animation: none; }");
});

it("knows who looked last before anything paints, and only by a word it knows", () => {
  open(MORNING);
  expect(html.hasAttribute("data-home-role")).toBe(false);
  noteHomeRole("manager");
  open(MORNING);
  expect(html.getAttribute("data-home-role")).toBe("manager");
  expect(keptHomeRole()).toBe("manager");
  window.localStorage.setItem("sx:home-role", "somebody");
  open(MORNING);
  expect(html.hasAttribute("data-home-role")).toBe(false);
});
