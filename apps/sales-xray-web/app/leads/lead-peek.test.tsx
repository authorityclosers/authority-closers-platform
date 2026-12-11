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

const show = (part: PeekPart, onOpen = vi.fn()) =>
  act(() =>
    root.render(
      <LeadPeek
        row={row}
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
