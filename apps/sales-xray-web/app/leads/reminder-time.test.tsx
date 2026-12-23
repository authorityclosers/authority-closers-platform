// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ReminderTime } from "./reminder-time";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = new Date(2026, 9, 24, 11, 0);

let container: HTMLDivElement;
let root: Root;
const onPick = vi.fn();
const onCustom = vi.fn();

function show(custom: string) {
  act(() =>
    root.render(
      <ReminderTime
        label="Next call"
        pick="custom"
        custom={custom}
        onPick={onPick}
        onCustom={onCustom}
        now={() => NOW}
      />,
    ),
  );
}

const words = () =>
  container.querySelector('[role="status"]')?.textContent?.trim();
const date = () =>
  container.querySelector<HTMLInputElement>('input[type="date"]');

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

describe("a picked date and time", () => {
  it("runs from today to a year from today", () => {
    show("2026-10-25T16:00");
    expect(date()?.min).toBe("2026-10-24");
    expect(date()?.max).toBe("2027-10-24");
    expect(words()).toMatch(/^Reminds you/);
  });

  it("takes any time on the last day, and says so when a typed date is later", () => {
    show("2027-10-24T23:59");
    expect(words()).toMatch(/^Reminds you/);
    show("2027-10-25T00:00");
    expect(words()).toBe("That’s more than a year ahead. Pick an earlier one.");
    show("2062-10-25T16:00");
    expect(words()).toBe("That’s more than a year ahead. Pick an earlier one.");
    show("2026-10-24T10:00");
    expect(words()).toBe("That time has passed. Pick a later one.");
  });

  it("starts again in an hour from a date too far ahead", () => {
    show("2062-10-25T16:00");
    const pick = [...container.querySelectorAll("button")].find((item) =>
      item.textContent?.includes("Pick date"),
    );
    act(() => pick?.click());
    expect(onCustom).toHaveBeenLastCalledWith("2026-10-24T12:00");
    expect(onPick).toHaveBeenLastCalledWith("custom");
  });
});
