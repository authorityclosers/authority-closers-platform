import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { DaySheet } from "./day-sheet";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-18T06:00:00Z"));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

const day = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("dialog button")].find(
    (button) => button.getAttribute("aria-label")?.includes(label),
  )!;

async function show(props: Partial<React.ComponentProps<typeof DaySheet>>) {
  await act(async () =>
    root.render(
      <DaySheet
        open
        onClose={() => {}}
        day={null}
        onPick={() => {}}
        {...props}
      />,
    ),
  );
}

it("stays Home's plain calendar without calls to show", async () => {
  await show({});
  const dialog = document.querySelector("dialog")!;
  expect(dialog.textContent).toContain(
    "Calls change to that day. Leads and tasks stay on today.",
  );
  expect(dialog.querySelector("[data-heat]")).toBeNull();
  expect(day("17 December").getAttribute("aria-label")).not.toContain("call");
});

it("tints Growth's days by their calls, and says how many", async () => {
  const onPick = vi.fn();
  await show({
    calls: new Map([
      ["2026-12-15", 1],
      ["2026-12-16", 40],
      ["2026-12-17", 10],
    ]),
    description: "Darker days had more calls.",
    onPick,
  });
  expect(document.querySelector("dialog")!.textContent).toContain(
    "Darker days had more calls.",
  );
  expect(day("16 December").style.getPropertyValue("--heat")).toBe("1");
  expect(day("17 December").style.getPropertyValue("--heat")).toBe("0.25");
  expect(day("16 December").getAttribute("aria-label")).toMatch(/, 40 calls$/);
  expect(day("15 December").getAttribute("aria-label")).toMatch(/, 1 call$/);
  expect(day("14 December").hasAttribute("data-heat")).toBe(false);
  await act(async () => day("17 December").click());
  // The sheet's own step back lands first, then the day is taken.
  await act(async () => window.dispatchEvent(new PopStateEvent("popstate")));
  expect(onPick).toHaveBeenCalledWith("2026-12-17");
});
