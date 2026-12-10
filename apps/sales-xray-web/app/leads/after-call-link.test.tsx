// @vitest-environment happy-dom
/**
 * A commitment push's link, /leads#lead=…&after_call=<call> (11 Dec 2026):
 * the lead opens with that call's after-call sheet on top (today's sheet),
 * when the call is the lead's newest; any other id opens just the lead.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: ({ children }: { children: unknown }) => children,
}));
vi.mock("../notice-center", () => ({
  notify: () => undefined,
  dismissNotice: () => undefined,
}));

import { resetBackCloseForTests } from "../ui/back-close";
import { LeadSheet } from "./lead-sheet";
import type { LeadDetail, LeadEvent } from "./leads-client";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const ONE = "11111111-1111-4111-8111-111111111111";
const NEWEST = "00000000-0000-4000-8000-000000000501";
const OLDER = "00000000-0000-4000-8000-000000000502";

const event = (extra: Partial<LeadEvent>): LeadEvent =>
  ({
    actor_name: "You",
    stage: null,
    stage_label: null,
    reason: null,
    reason_label: null,
    connected: true,
    note: null,
    next_action_at: null,
    owner_name: null,
    previous_owner_name: null,
    allocation_reason: null,
    source_label: null,
    submission_id: null,
    simulated: null,
    duration_seconds: 300,
    ...extra,
  }) as LeadEvent;

// Weeks ago and answered: the lead alone never asks about these calls.
const HISTORY: LeadEvent[] = [
  event({ kind: "result", at: "2026-10-18T06:00:00Z", stage: "interested" }),
  event({
    kind: "call",
    at: "2026-10-18T05:00:00Z",
    submission_id: NEWEST,
    via: "phone",
    direction: "outgoing",
  }),
  event({
    kind: "call",
    at: "2026-10-17T05:00:00Z",
    submission_id: OLDER,
    via: "phone",
    direction: "outgoing",
  }),
];

function detail(): LeadDetail {
  return {
    lead: {
      lead_id: ONE,
      revision: 3,
      name: "Ravi Kulkarni",
      company: null,
      city: "Pune",
      language: null,
      interest: null,
      phone_last4: "3210",
      stage: "interested",
      stage_label: "Interested",
      source: "manual",
      source_label: "Added by hand",
      owner_person_id: null,
      owner_name: null,
      why: "Call back now",
      why_kind: "due",
      next_action_at: null,
      created_at: "2026-10-10T04:00:00Z",
      attempts: 2,
      calls: 2,
      last_result: null,
      last_result_label: null,
      test_data: true,
    },
    phone: "+919876543210",
    email: null,
    owner_reason: null,
    next_action_note: null,
    fields: [],
    source_fields: [],
    events: HISTORY,
    can_edit: true,
    can_assign: false,
    reps: [],
    call_mode: "phone",
  };
}

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  Element.prototype.scrollIntoView = () => undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith(`/leads/${ONE}`) && !init?.method)
        return Response.json(detail());
      return Response.json({ detail: "Not Found" }, { status: 404 });
    }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  resetBackCloseForTests();
  vi.unstubAllGlobals();
});

async function open(linkedCall: string | null) {
  await act(async () =>
    root.render(
      <LeadSheet
        leadId={ONE}
        me={null}
        linkedCall={linkedCall}
        onClose={() => undefined}
        onChanged={() => undefined}
      />,
    ),
  );
  await act(async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve();
  });
}

it("opens the newest call's after-call sheet on top of the lead", async () => {
  await open(NEWEST);
  expect(document.querySelector("[data-wrap-up]")).not.toBeNull();
  expect(document.body.textContent).toContain("How did the call with Ravi go?");
});

it.each([
  ["no link", null],
  ["an older call", OLDER],
  ["a call that isn't the lead's", "00000000-0000-4000-8000-000000000999"],
])("opens just the lead for %s", async (_, linkedCall) => {
  await open(linkedCall);
  expect(document.body.textContent).toContain("Ravi Kulkarni");
  expect(document.querySelector("[data-wrap-up]")).toBeNull();
});
