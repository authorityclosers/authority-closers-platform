import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";

import {
  FormChecklist,
  formMatches,
  type ChecklistForm,
} from "./form-checklist";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// The forms picker (owner, 9 Dec 2026): hundreds of forms, search, select
// all, deselect all, only active, a count. Fictional forms only.
let root: Root;
let host: HTMLDivElement;
const seen = { picked: new Set<string>() };
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const many = (count: number): ChecklistForm[] =>
  Array.from({ length: count }, (_, index) => ({
    id: String(5000000 + index),
    name: `${index % 2 ? "Sales" : "Hiring"} form ${index}`,
    status: index % 5 === 0 ? "ARCHIVED" : "ACTIVE",
    leads: index,
  }));

function Harness({
  forms,
  start = [],
  onlyActive = false,
}: {
  forms: ChecklistForm[];
  start?: string[];
  onlyActive?: boolean;
}) {
  const [picked, setPicked] = useState(new Set(start));
  return (
    <FormChecklist
      label="Forms"
      forms={forms}
      selected={picked}
      onChange={(next) => {
        seen.picked = next;
        setPicked(next);
      }}
      defaultOnlyActive={onlyActive}
    />
  );
}
const show = (props: Parameters<typeof Harness>[0]) =>
  act(async () => root.render(<Harness {...props} />));
const button = (label: string) =>
  [...host.querySelectorAll("button")].find(
    (item) => item.textContent?.trim() === label,
  )!;
const count = () => host.querySelector('[role="status"]')!.textContent;
const type = (value: string) =>
  act(async () => {
    const input = host.querySelector<HTMLInputElement>('input[type="search"]')!;
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

it("matches every typed word against name, id and Page", () => {
  const form = { id: "123456", name: "Sales Executive dec", group: "Estates" };
  expect(formMatches(form, "")).toBe(true);
  expect(formMatches(form, "exec SALES")).toBe(true);
  expect(formMatches(form, "1234 estates")).toBe(true);
  expect(formMatches(form, "hiring")).toBe(false);
});

it("selects and deselects all 300 forms at once and says the count", async () => {
  await show({ forms: many(300) });
  expect(count()).toBe("0 of 300 selected");
  expect(button("Deselect all").disabled).toBe(true);
  await act(async () => button("Select all").click());
  expect(seen.picked.size).toBe(300);
  expect(count()).toBe("300 of 300 selected");
  expect(button("Select all").disabled).toBe(true);
  await act(async () => button("Deselect all").click());
  expect(seen.picked.size).toBe(0);
});

it("narrows Select all and Deselect all to what a search shows", async () => {
  await show({ forms: many(300), start: ["5000000"] });
  await type("sales");
  expect(count()).toContain("150 shown");
  await act(async () => button("Select all 150 shown").click());
  expect(seen.picked.size).toBe(151);
  expect(seen.picked.has("5000000")).toBe(true);
  await act(async () => button("Deselect all 150 shown").click());
  expect([...seen.picked]).toEqual(["5000000"]);
  await type("nothing like this");
  expect(host.textContent).toContain("No forms match “nothing like this”.");
});

it("hides inactive forms on request and still counts the ones picked", async () => {
  await show({ forms: many(10), start: ["5000000"], onlyActive: true });
  expect(host.textContent).not.toContain("Hiring form 0");
  expect(host.textContent).not.toContain("Hiring form 5");
  expect(count()).toContain("1 of 10 selected");
  expect(count()).toContain("1 inactive form picked, hidden");
  await act(async () => button("Select all 8 shown").click());
  expect(seen.picked.size).toBe(9);
  // Turned off, the archived ones are back and the note goes.
  const only = [...host.querySelectorAll("label")]
    .find((label) => label.textContent === "Only active forms")!
    .querySelector("input")!;
  expect(only.checked).toBe(true);
  await act(async () => only.click());
  expect(host.textContent).toContain("Hiring form 0");
  expect(count()).toBe("9 of 10 selected");
});

it("groups by Page and keeps a picked id the list no longer has", async () => {
  const forms: ChecklistForm[] = [
    { id: "11", name: "One", status: "ACTIVE", group: "Fictional Estates" },
    { id: "22", name: "Two", status: "ACTIVE", group: "Fictional Homes" },
  ];
  await show({ forms, start: ["11", "99"], onlyActive: true });
  const text = host.textContent!;
  expect(text).toContain("Fictional Estates");
  expect(text).toContain("Fictional Homes");
  expect(text).toContain("No longer listed");
  expect(text).toContain("Form 99");
  expect(count()).toBe("2 of 3 selected");
  const stale = [...host.querySelectorAll("label")]
    .find((label) => label.textContent?.includes("Form 99"))!
    .querySelector("input")!;
  await act(async () => stale.click());
  expect([...seen.picked]).toEqual(["11"]);
  expect(host.textContent).not.toContain("No longer listed");
});

it("says so when there are no forms", async () => {
  await show({ forms: [] });
  expect(host.textContent).toContain("No forms to pick from yet.");
  expect(button("Select all").disabled).toBe(true);
});
