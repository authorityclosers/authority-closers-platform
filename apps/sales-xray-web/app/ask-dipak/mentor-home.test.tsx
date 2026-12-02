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
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ enabled: false }))),
  );
  primeLessons(LESSONS);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  resetLessons();
  vi.unstubAllGlobals();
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

it("shows optional labelled AI drafts only after the admin enables a route and the seller opts in", async () => {
  const requests: { path: string; init?: RequestInit }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      requests.push({ path, init });
      return new Response(
        JSON.stringify(
          init?.method === "POST"
            ? {
                enabled: true,
                draft: true,
                answer: "A synthetic AI draft",
                lesson_ids: ["PB03"],
              }
            : { enabled: true },
        ),
      );
    }),
  );
  await act(async () => root.render(<MentorHome initialLesson="PB03" />));
  expect(requests.filter((r) => r.init?.method === "POST")).toHaveLength(0);
  expect(host.textContent).toContain(LESSONS.PB03.quick);
  await click("Use AI drafts");
  const field = host.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )!.set!.call(field, "How can I practise?");
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await act(async () =>
    host
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  expect(host.querySelector('[aria-label="AI draft"]')?.textContent).toContain(
    "Not reviewed by Dipak",
  );
  expect(host.textContent).toContain("A synthetic AI draft");
  expect(
    JSON.parse(
      requests.find((r) => r.init?.method === "POST")!.init!.body as string,
    ),
  ).toEqual({ question: "How can I practise?", lesson_id: "PB03" });
  await click("Use approved lessons");
  expect(host.querySelector('[aria-label="AI draft"]')).toBeNull();
  expect(host.textContent).toContain(LESSONS.PB03.quick);
});

it("keeps approved lessons available when no AI route exists", async () => {
  await act(async () => root.render(<MentorHome initialLesson="PB03" />));
  expect(host.textContent).not.toContain("Use AI drafts");
  expect(host.textContent).toContain(LESSONS.PB03.quick);
});
