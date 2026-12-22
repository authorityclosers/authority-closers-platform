// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { LeadPeek, type PeekPart } from "./lead-peek";
import type { LeadRow } from "./leads-client";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// A card's quick look (owner, live bench, 12 Dec 2026): the tapped thing and
// a few facts from the row, then Open lead.
const row: LeadRow = {
  lead_id: "00000000-0000-4000-8000-000000000001",
  revision: 1,
  name: "Anjali Pillai",
  company: null,
  city: null,
  language: null,
  interest: null,
  phone_last4: "1234",
  has_email: true,
  stage: "not_connected",
  stage_label: "Not Connected",
  source: "meta",
  source_label: "Meta Ads: Webinar form",
  owner_person_id: "p1",
  owner_name: "Priya Deshmukh",
  why: "Try again",
  why_kind: "retry",
  next_action_at: "2026-12-12T12:54:00Z",
  created_at: "2026-12-11T11:38:00Z",
  re_enquiry_count: 1,
  attempts: 2,
  calls: 2,
  connected_calls: 0,
  last_result: "no_network",
  last_result_label: "Out of coverage",
  test_data: false,
};

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const show = (part: PeekPart, onOpen = vi.fn(), more: Partial<LeadRow> = {}) =>
  act(() =>
    root.render(
      <LeadPeek
        row={{ ...row, ...more }}
        part={part}
        open
        onClose={() => {}}
        onOpen={onOpen}
        stageWord="Not Connected"
        nextWords="Try again · today 6:24 pm"
        late={false}
      />,
    ),
  );

it("says where the lead came from and how often", () => {
  show("source");
  expect(document.body.textContent).toContain("Meta Ads: Webinar form");
  expect(document.body.textContent).toContain("Where Anjali came from");
  expect(document.body.textContent).toContain("2 times");
});

it("says once when the lead came in, and to whom it was given, by name", () => {
  vi.useFakeTimers({ now: new Date("2026-12-11T14:00:00Z") });
  try {
    show("time", undefined, { assigned_at: "2026-12-11T11:40:00Z" });
    const facts = () =>
      [...document.querySelectorAll("dl dt")].map((fact) => fact.textContent);
    expect(document.body.textContent).toContain("Anjali came in 2 h ago");
    expect(facts()).toEqual(["Given to Priya", "Last call"]);
    // Nobody has it yet, or nobody wrote down when: never a wrong "Not yet".
    show("time", undefined, { owner_person_id: null, owner_name: null });
    expect(facts()).toEqual(["Given to a seller", "Last call"]);
    expect(document.querySelector("dl dd")?.textContent).toBe("Not yet");
    show("time");
    expect(facts()).toEqual(["Last call"]);
    // Another year needs its whole date.
    show("time", undefined, { created_at: "2025-12-11T11:38:00Z" });
    expect(facts()).toEqual(["Came in", "Last call"]);
  } finally {
    vi.useRealTimers();
  }
});

it("shows the owner with their calls", () => {
  show("owner");
  expect(document.body.textContent).toContain("Priya Deshmukh");
  expect(document.body.textContent).toContain("2 made · 0 connected");
  expect(document.body.textContent).toContain("Out of coverage");
});

it("shows the next step and opens the lead from its button", () => {
  const onOpen = vi.fn();
  show("step", onOpen);
  expect(document.body.textContent).toContain("Try again · today 6:24 pm");
  const button = [...document.querySelectorAll("button")].find(
    (b) => b.textContent === "Open lead",
  );
  act(() => button?.click());
  expect(onOpen).toHaveBeenCalledOnce();
});
