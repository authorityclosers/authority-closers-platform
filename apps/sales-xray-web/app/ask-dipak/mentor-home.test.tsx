import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MentorHome } from "./mentor-home";
import { primeLessons, resetLessons } from "./lessons";
import { LESSONS } from "./test-lessons";

vi.mock("../notice-center", () => ({ notify: vi.fn() }));
(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  resetLessons();
  primeLessons(LESSONS);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  resetLessons();
});
const click = async (label: string) => {
  const el = Array.from(host.querySelectorAll("button")).find(
    (button) => button.textContent?.trim() === label,
  )!;
  await act(async () => el.click());
};

it("answers with the stored lesson first and asks one question at a time", async () => {
  await act(async () => root.render(<MentorHome initialLesson="PB03" />));
  expect(host.textContent).toContain(LESSONS.PB03.quick);
  expect(host.querySelector('[aria-label="Your turn"]')).not.toBeNull();
  expect(
    host.querySelector('[aria-label="One follow-up question"]'),
  ).toBeNull();
  const option = host.querySelector<HTMLButtonElement>(
    '[aria-label="Your turn"] button',
  )!;
  await act(async () => option.click());
  expect(host.textContent).toContain(LESSONS.PB03.options[0][1]);
  expect(host.querySelector('[aria-label="Your turn"]')).toBeNull();
  expect(
    host.querySelector('[aria-label="One follow-up question"]'),
  ).not.toBeNull();
  await click("Compare other options");
  for (const choice of LESSONS.PB03.options)
    expect(host.textContent).toContain(choice[1]);
});

it("allows Skip without an answer and never evaluates arbitrary text as if it were Dipak", async () => {
  await act(async () => root.render(<MentorHome initialLesson="DM02" />));
  await click("Skip for now");
  expect(host.querySelector('[aria-label="Your turn"]')).toBeNull();
  expect(
    host.querySelector('[aria-label="One follow-up question"]'),
  ).toBeNull();
  expect(host.textContent).toContain(LESSONS.DM02.mission);
  expect(host.textContent).toContain("Approved stored lesson");
  await click("New question");
  expect(host.querySelector("article")).toBeNull();
});
