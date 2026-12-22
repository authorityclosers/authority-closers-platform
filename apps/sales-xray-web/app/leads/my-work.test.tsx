// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../notice-center", () => ({ notify: () => undefined }));

import type { ActivityPage, LeadEvent } from "./leads-client";
import { MyWork, workWords } from "./my-work";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const event = (kind: LeadEvent["kind"], at: string, extra = {}): LeadEvent =>
  ({
    kind,
    at,
    actor_name: "Meera Fictional",
    ...extra,
  }) as LeadEvent;

const PAGE: ActivityPage = {
  items: [
    {
      event_id: "e3",
      lead_id: "lead-2",
      lead_name: "ravi sample",
      stage_label: "Interested",
      event: event("note", "2026-10-24T09:30:00Z", {
        note: "Wants the brochure on WhatsApp",
      }),
    },
    {
      event_id: "e2",
      lead_id: "lead-1",
      lead_name: "Asha Fictional",
      stage_label: "Meeting / Demo Scheduled",
      event: event("stage", "2026-10-24T08:00:00Z", {
        v: 2,
        stage_label: "Meeting / Demo Scheduled",
        from_label: "Interested",
      }),
    },
  ],
  next_before: null,
  counts: { note: 1, stage: 1, result: 4, call: 3 },
};

let container: HTMLDivElement;
let root: Root;
let asked: string[];

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  asked = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      asked.push(String(input));
      return new Response(JSON.stringify(PAGE), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }),
  );
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("sums up the work in plain words", () => {
  // A count and its word never part at the end of a line.
  expect(workWords(PAGE.counts)).toBe(
    "4\u00a0calls · 1\u00a0note · 1\u00a0stage\u00a0move",
  );
  expect(workWords({})).toBe("");
});

it("lists the seller's own work newest first, and opens the lead at that line", async () => {
  const opened = vi.fn();
  await act(async () => root.render(<MyWork onOpen={opened} />));
  expect(asked[0]).toContain("/activity?day=today");
  expect(container.textContent?.replaceAll("\u00a0", " ")).toContain(
    "4 calls · 1 note · 1 stage move",
  );
  const rows = [...container.querySelectorAll("button[data-lead-row]")];
  expect(rows).toHaveLength(2);
  // Names with capitals; the seller is "You".
  expect(rows[0].textContent).toContain("Ravi Sample");
  expect(rows[0].textContent).toContain("Wants the brochure on WhatsApp");
  expect(container.textContent).not.toContain("Meera");
  // One clock in the app: "3:00 pm", never 15:00.
  expect(rows[0].querySelector("time")?.textContent).toMatch(
    /^\d{1,2}:\d{2}\s[ap]m$/,
  );
  await act(async () => (rows[1] as HTMLButtonElement).click());
  expect(opened).toHaveBeenCalledWith("lead-1", "2026-10-24T08:00:00Z");

  // Another day asks the server for that day.
  const week = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "This week",
  )!;
  await act(async () => week.click());
  expect(asked.at(-1)).toContain("day=week");
});

it("says a day's work didn't load, with Try again, and then shows it", async () => {
  const read = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockResolvedValueOnce(new Response("{}", { status: 503 }));
  await act(async () => root.render(<MyWork onOpen={() => undefined} />));
  expect(container.textContent).toContain("Your work didn't load");
  // No ghosts left waiting, and never "Nothing yet today".
  expect(container.querySelector('[aria-busy="true"]')).toBeNull();
  expect(container.textContent).not.toContain("Nothing yet");
  vi.mocked(fetch).mockImplementation(read);
  const again = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Try again",
  )!;
  await act(async () => again.click());
  expect(container.textContent).toContain("Ravi Sample");
  expect(container.textContent).not.toContain("didn't load");
});

it("lists each event once when an older page overlaps the one before", async () => {
  const { uniqueEvents } = await import("./my-work");
  const one = { event_id: "e1", lead_id: "l1" };
  const two = { event_id: "e2", lead_id: "l2" };
  expect(uniqueEvents([one, two, { ...one }])).toEqual([one, two]);
});
