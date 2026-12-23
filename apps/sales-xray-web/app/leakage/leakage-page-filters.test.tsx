// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  NO_FILTERS,
  parseLeakage,
  type LeakageFilterValues,
} from "./leakage-client";
import { LeakageFilters } from "./leakage-page-filters";
import { withAmounts } from "./leakage-page-fixture";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
const onChange = vi.fn();

beforeEach(() => {
  onChange.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.replaceChildren();
});

const draw = (value: Partial<LeakageFilterValues> = {}, report = withAmounts) =>
  act(async () =>
    root.render(
      <LeakageFilters
        report={parseLeakage(report)}
        value={{ ...NO_FILTERS, ...value }}
        busy={false}
        onChange={onChange}
      />,
    ),
  );
const button = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) =>
      item.getAttribute("aria-label") === name ||
      item.textContent!.replace(/\s+/gu, " ").trim() === name,
  )!;

it("says which leads and whose, and how many more filters are on", async () => {
  await draw();
  expect(host.textContent).toContain("3 months");
  expect(host.textContent).toContain("Everyone");
  expect(button("Course and source")).toBeDefined();
  await draw({ person: "p-2", course: "A" });
  expect(host.textContent).toContain("Rohan Deshpande");
  expect(button("Course and source, 1 chosen")).toBeDefined();
  await draw({ period: "custom", start: "2026-09-01", end: "2026-09-30" });
  expect(host.textContent).toContain("1 Sep");
  expect(host.textContent).toContain("30 Sep");
});

it("applies a course at once and takes it off again", async () => {
  await draw();
  await act(async () => button("Course and source").click());
  const course = [
    ...document.querySelectorAll<HTMLButtonElement>(
      '[role="radiogroup"][aria-label="Course"] [role="radio"]',
    ),
  ];
  expect(course.map((item) => item.textContent)).toEqual([
    "All courses",
    "Spoken English300",
    "Interview coaching120",
  ]);
  expect(course[0]!.getAttribute("aria-checked")).toBe("true");
  await act(async () => course[1]!.click());
  expect(onChange).toHaveBeenLastCalledWith({ ...NO_FILTERS, course: "A" });
  await draw({ course: "A" });
  await act(async () =>
    document
      .querySelector<HTMLButtonElement>(
        '[role="radiogroup"][aria-label="Course"] [role="radio"]',
      )!
      .click(),
  );
  expect(onChange).toHaveBeenLastCalledWith({ ...NO_FILTERS, course: null });
});

it("offers no filter that has nothing to choose from", async () => {
  await draw(
    {},
    {
      ...withAmounts,
      filters: { ...withAmounts.filters, people: [], courses: [], sources: [] },
    },
  );
  expect(host.textContent).not.toContain("Everyone");
  expect(button("Course and source")).toBeUndefined();
});

it("opens the dates that count again, to change one of them", async () => {
  await draw({ period: "custom", start: "2026-09-01", end: "2026-09-30" });
  const press = (part: string) =>
    act(async () =>
      document
        .querySelector<HTMLElement>(
          `[data-sx-feature="leakage_filters_period"]${part}`,
        )!
        .click(),
    );
  await press("");
  await press('[data-sx-value="custom"]');
  const days = () => [
    ...document.querySelectorAll<HTMLInputElement>('input[type="date"]'),
  ];
  for (let turn = 0; turn < 40 && !days().length; turn += 1)
    await act(async () => new Promise((done) => setTimeout(done, 20)));
  expect(days().map((day) => day.value)).toEqual(["2026-09-01", "2026-09-30"]);
});

it("lets today be picked from midnight on in India", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    // Half past one at night on the 23rd in India; the server's clock says the 22nd.
    vi.setSystemTime(new Date("2026-12-22T20:00:00Z"));
    await draw({}, { ...withAmounts, now: "2026-12-22T20:00:00Z" });
    const press = (part: string) =>
      act(async () =>
        document
          .querySelector<HTMLElement>(
            `[data-sx-feature="leakage_filters_period"]${part}`,
          )!
          .click(),
      );
    await press("");
    await press('[data-sx-value="custom"]');
    const days = () => [
      ...document.querySelectorAll<HTMLInputElement>('input[type="date"]'),
    ];
    for (let turn = 0; turn < 40 && !days().length; turn += 1)
      await act(async () => new Promise((done) => setTimeout(done, 20)));
    expect(days().at(-1)!.max).toBe("2026-12-23");
  } finally {
    vi.useRealTimers();
  }
});
