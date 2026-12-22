import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  canBeOff,
  dayOffWords,
  DaysOff,
  daysOffInOrder,
  MOST_DAYS_OFF,
} from "./days-off";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const TODAY = "2026-12-23";
let root: Root;
let host: HTMLDivElement;
let now: string[];

function Holidays({ start }: { start: string[] }) {
  const [days, setDays] = useState(start);
  return (
    <DaysOff
      days={days}
      onChange={(next) => {
        now = next;
        setDays(next);
      }}
    />
  );
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(`${TODAY}T12:00:00+05:30`));
  now = [];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

const shown = () =>
  [...host.querySelectorAll("li > span")].map((item) => item.textContent);
const input = () => host.querySelector<HTMLInputElement>('input[type="date"]')!;
const button = (label: string) =>
  [...host.querySelectorAll("button")].find(
    (item) =>
      item.getAttribute("aria-label") === label || item.textContent === label,
  )!;
const pick = (value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input(), value);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });

it("puts the next holidays first, and the ones gone by after them", () => {
  expect(
    daysOffInOrder(
      ["2027-01-26", "2026-10-02", "2026-12-25", "2026-11-09", "2026-12-25"],
      TODAY,
    ),
  ).toEqual({
    next: ["2026-12-25", "2027-01-26"],
    past: ["2026-11-09", "2026-10-02"],
  });
  // Today is still to come: nobody works on it.
  expect(daysOffInOrder([TODAY], TODAY).next).toEqual([TODAY]);
});

it("says a date in words, with the year only when it is another one", () => {
  expect(dayOffWords("2026-12-25", TODAY)).toBe("Fri, 25 Dec");
  expect(dayOffWords("2027-01-26", TODAY)).toBe("Tue, 26 Jan 2027");
});

it("takes a real date near enough to today", () => {
  expect(canBeOff("2026-12-25", TODAY)).toBe(true);
  expect(canBeOff("2026-03-04", TODAY)).toBe(true);
  expect(canBeOff("2019-12-25", TODAY)).toBe(false);
  expect(canBeOff("", TODAY)).toBe(false);
});

it("adds a date, takes one away, and keeps earlier ones one tap down", async () => {
  await act(async () =>
    root.render(<Holidays start={["2026-11-09", "2026-12-25"]} />),
  );
  expect(shown()).toEqual(["Fri, 25 Dec"]);
  expect(button("Add").disabled).toBe(true);
  await pick("2027-01-26");
  await act(async () => button("Add").click());
  expect(now).toEqual(["2026-11-09", "2026-12-25", "2027-01-26"]);
  expect(shown()).toEqual(["Fri, 25 Dec", "Tue, 26 Jan 2027"]);
  // The next one starts from an empty date.
  expect(input().value).toBe("");
  await act(async () => button("Remove Fri, 25 Dec").click());
  expect(now).toEqual(["2026-11-09", "2027-01-26"]);
  await act(async () => button("1 earlier one").click());
  expect(shown()).toEqual(["Tue, 26 Jan 2027", "Mon, 9 Nov"]);
});

it("takes no more dates than the server keeps", async () => {
  const many = Array.from({ length: MOST_DAYS_OFF }, (_, index) =>
    new Date(Date.UTC(2027, 0, 1 + index)).toISOString().slice(0, 10),
  );
  await act(async () => root.render(<Holidays start={many} />));
  expect(input().disabled).toBe(true);
  expect(button("Add").disabled).toBe(true);
});
