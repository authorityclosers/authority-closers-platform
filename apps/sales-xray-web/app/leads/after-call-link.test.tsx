// @vitest-environment happy-dom
/**
 * A commitment push's link, /leads#lead=…&after_call=<call> (11 Dec 2026):
 * the things agreed in that call open on top of the lead, each with one tap;
 * then the question, for the lead's newest call without an answer yet. A call
 * with nothing agreed goes straight there; any other id opens just the lead.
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
    events: history,
    can_edit: true,
    can_assign: false,
    reps: [],
    call_mode: "phone",
  };
}

const thing = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  who: "we",
  kind: "call_back",
  label: "Call back",
  text: "Call back on Friday",
  due_at: "2099-12-25T10:30:00Z",
  confidence: 0.9,
  evidence: [{ quote: "Friday at four is good for me" }],
  state: "pending",
  seller_time: null,
  ...extra,
});

let host: HTMLDivElement;
let root: Root;
let history = HISTORY;
let agreed: unknown[] | null = null;
let answers: { id: string; body: Record<string, unknown> }[] = [];
beforeEach(() => {
  history = HISTORY;
  agreed = null;
  answers = [];
  Element.prototype.scrollIntoView = () => undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith(`/leads/${ONE}`) && !init?.method)
        return Response.json(detail());
      if (agreed && url.includes(`/commitments?call_id=`))
        return Response.json({ items: agreed });
      const answered = /\/commitments\/([^/]+)\/decision$/.exec(url);
      if (answered) {
        const body = JSON.parse(String(init?.body));
        answers.push({ id: answered[1], body });
        return Response.json({ items: [] });
      }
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

const button = (words: string, at = 0) =>
  [...document.querySelectorAll("button")].filter(
    (item) => item.textContent === words,
  )[at];
const settle = () =>
  act(async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve();
  });

it("asks about the newest call when nothing was agreed and nobody answered", async () => {
  history = HISTORY.filter((item) => item.kind !== "result");
  await open(NEWEST);
  expect(document.querySelector("[data-wrap-up]")).not.toBeNull();
  expect(document.body.textContent).toContain("How did the call with Ravi go?");
});

it("never asks again about a call that has its answer", async () => {
  await open(NEWEST);
  expect(document.body.textContent).toContain("Ravi Kulkarni");
  expect(document.querySelector("[data-wrap-up]")).toBeNull();
});

it("opens what was agreed in the call, one tap each, then the question", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    history = HISTORY.filter((item) => item.kind !== "result");
    agreed = [
      thing("one"),
      // The seller had set another time: Right is what the customer said.
      thing("two", {
        kind: "meeting",
        label: "Meeting",
        due_at: "2099-12-26T05:30:00Z",
        seller_time: { at: "2026-12-24T04:30:00Z", same: false },
      }),
      thing("three", { who: "they", state: "auto" }),
      // Answered before: not asked again.
      thing("four", { state: "confirmed" }),
    ];
    await open(NEWEST);
    const sheet = document.querySelector("[data-wrap-up]")!;
    expect(sheet.textContent).toContain("From your call with Ravi");
    expect(sheet.textContent).toContain("Friday at four is good for me");
    expect(sheet.querySelectorAll("section")).toHaveLength(3);
    expect(sheet.textContent).not.toContain("How did the call");
    await act(async () => button("No", 2).click());
    await settle();
    expect(sheet.textContent).toContain("Left out");
    await act(async () => button("All right").click());
    await settle();
    expect(
      answers.map(({ id, body }) => [id, body.decision, body.due_at]),
    ).toEqual([
      ["three", "dismiss", undefined],
      ["one", "confirm", undefined],
      ["two", "edit", "2099-12-26T05:30:00Z"],
    ]);
    // All answered: it goes on by itself to the question.
    await act(async () => void vi.advanceTimersByTime(700));
    await settle();
    expect(document.body.textContent).toContain(
      "How did the call with Ravi go?",
    );
  } finally {
    vi.useRealTimers();
  }
});

it("asks for a new time when the one agreed has passed", async () => {
  agreed = [thing("one", { due_at: "2026-10-20T10:30:00Z" })];
  await open(NEWEST);
  expect(button("Right")).toBeUndefined();
  expect(button("Pick a time")).toBeDefined();
});

it("never moves a next call in the plan to a time that has passed", async () => {
  agreed = [
    thing("one", {
      state: "auto",
      due_at: "2026-10-20T10:30:00Z",
      task: { starts_at: "2099-12-25T05:30:00Z", status: "open" },
    }),
  ];
  await open(NEWEST);
  expect(document.body.textContent).toContain("In your plan · ");
  expect(button("Right")).toBeUndefined();
  expect(button("Pick a time")).toBeDefined();
});

it("doesn't ask about a thing added by itself that is done or cancelled", async () => {
  agreed = [
    thing("one", {
      state: "auto",
      task: { starts_at: "2099-12-25T10:30:00Z", status: "done" },
    }),
  ];
  await open(NEWEST);
  expect(document.body.textContent).toContain("Ravi Kulkarni");
  expect(document.querySelector("[data-wrap-up]")).toBeNull();
});

it("shows an older call's things too, and asks nothing after them", async () => {
  agreed = [thing("one")];
  await open(OLDER);
  expect(document.body.textContent).toContain("From your call with Ravi");
  // One thing: its own answers are enough.
  expect(button("All right")).toBeUndefined();
  await act(async () =>
    document
      .querySelector<HTMLButtonElement>('[data-sx-feature="wrap_up_later"]')!
      .click(),
  );
  expect(document.querySelector("[data-wrap-up]")).toBeNull();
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

it("shows the lead as it is now after leaving what was agreed half answered", async () => {
  agreed = [thing("one"), thing("two", { kind: "meeting", label: "Meeting" })];
  await open(NEWEST);
  await act(async () => button("Right").click());
  await settle();
  const reads = () =>
    vi
      .mocked(fetch)
      .mock.calls.filter(([url]) => String(url).endsWith(`/leads/${ONE}`))
      .length;
  const before = reads();
  await act(async () =>
    document
      .querySelector<HTMLButtonElement>('[data-sx-feature="wrap_up_later"]')!
      .click(),
  );
  await settle();
  expect(document.querySelector("[data-wrap-up]")).toBeNull();
  expect(reads()).toBe(before + 1);
});
