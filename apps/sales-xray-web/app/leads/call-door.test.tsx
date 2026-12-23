// @vitest-environment happy-dom
/**
 * What the last call left open, on the lead's own page: one line that opens
 * "From your call", gone once it is answered, and a task that added itself
 * from a call, said so and taken back with one tap. Made-up people only.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const notices = vi.hoisted(() => [] as { title: string; message?: string }[]);
vi.mock("next/link", () => ({
  default: ({ children }: { children: unknown }) => children,
}));
vi.mock("../notice-center", () => ({
  notify: (notice: { title: string }) => notices.push(notice),
  dismissNotice: () => undefined,
}));

import { resetBackCloseForTests } from "../ui/back-close";
import { LeadSheet } from "./lead-sheet";
import type { Desk, LeadDetail, LeadEvent } from "./leads-client";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const LEAD = "11111111-1111-4111-8111-111111111111";
const ME = "22222222-2222-4222-8222-222222222222";
const TASK = "33333333-3333-4333-8333-333333333333";
const LAST = "00000000-0000-4000-8000-000000000501";
const BEFORE = "00000000-0000-4000-8000-000000000502";

const call = (submission: string, at: string): LeadEvent =>
  ({
    kind: "call",
    at,
    submission_id: submission,
    via: "phone",
    direction: "outgoing",
    connected: true,
    duration_seconds: 300,
    actor_name: "Sneha",
    actor_person_id: ME,
  }) as LeadEvent;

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
  call: { submission_id: LAST },
  ...extra,
});

let host: HTMLDivElement;
let root: Root;
let lead: Record<string, unknown>;
let detail: Record<string, unknown>;
let left: ReturnType<typeof thing>[] | null;
let sent: string[];
let callReads: boolean;
/** Each command as the server got it; the answers still to be lost on the way. */
let commands: string[];
let lost: number;
beforeEach(() => {
  notices.length = 0;
  sent = [];
  left = [thing("one"), thing("two", { kind: "meeting", label: "Meeting" })];
  callReads = true;
  commands = [];
  lost = 0;
  lead = { stage: "interested", stage_label: "Interested" };
  detail = {};
  Element.prototype.scrollIntoView = () => undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const answered = /\/commitments\/([^/]+)\/(decision|undo)$/.exec(url);
      if (answered) {
        sent.push(`${answered[2]} ${answered[1]}`);
        commands.push(JSON.parse(String(init?.body)).command_id);
        if (lost-- > 0) throw new TypeError("Failed to fetch");
        left = (left ?? []).filter((item) => item.id !== answered[1]);
        return Response.json({ items: [] });
      }
      if (url.endsWith(`/commitments?lead_id=${LEAD}&open=true`))
        return left
          ? Response.json({ items: left })
          : Response.json({ detail: "No" }, { status: 422 });
      if (url.includes("/commitments?call_id=") && callReads)
        return Response.json({ items: left });
      if (url.endsWith(`/leads/${LEAD}`) && !init?.method) {
        sent.push("read");
        return Response.json(shown());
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
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const shown = (): LeadDetail =>
  ({
    lead: {
      lead_id: LEAD,
      revision: 3,
      name: "Ravi Kulkarni",
      city: "Pune",
      phone_last4: "3210",
      source: "manual",
      source_label: "Added by hand",
      owner_person_id: ME,
      owner_name: "Sneha",
      next_action_at: null,
      created_at: "2026-10-10T04:00:00Z",
      attempts: 2,
      calls: 2,
      ...lead,
    },
    phone: "+919876543210",
    email: null,
    fields: [],
    source_fields: [],
    events: [
      { ...call(LAST, "2026-10-18T06:00:00Z"), kind: "result" },
      call(LAST, "2026-10-18T05:00:00Z"),
      call(BEFORE, "2026-10-17T05:00:00Z"),
    ],
    can_edit: true,
    can_assign: false,
    reps: [],
    call_mode: "phone",
    ...detail,
  }) as unknown as LeadDetail;

const settle = () =>
  act(async () => {
    for (let i = 0; i < 14; i++) await Promise.resolve();
  });
async function open(person = ME) {
  await act(async () =>
    root.render(
      <LeadSheet
        leadId={LEAD}
        me={{ person_id: person, can_manage: person !== ME } as Desk["me"]}
        onClose={() => undefined}
        onChanged={() => undefined}
      />,
    ),
  );
  await settle();
  sent.length = 0;
}
const door = () =>
  document.querySelector<HTMLButtonElement>(
    '[data-sx-feature="lead_call_things"]',
  );
const button = (words: string) =>
  [...document.querySelectorAll("button")].find(
    (item) => item.textContent === words,
  )!;
const sheet = () => document.querySelector("[data-wrap-up]");

it("has one line to what the last call agreed, gone once it is answered", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await open();
  expect(door()?.textContent).toBe("2 things from your call");
  expect(sheet()).toBeNull();
  await act(async () => door()!.click());
  await settle();
  expect(sheet()?.textContent).toContain("From your call with Ravi");
  expect(sheet()?.textContent).toContain("Friday at four is good for me");
  await act(async () => button("All right").click());
  await settle();
  await act(async () => void vi.advanceTimersByTime(700));
  await settle();
  expect(sent).toEqual(["decision one", "decision two", "read"]);
  expect(sheet()).toBeNull();
  expect(door()).toBeNull();
});

it("counts what is left after Back, and reads the lead only when it moved", async () => {
  await open();
  const back = () =>
    document.querySelector<HTMLButtonElement>(
      '[data-sx-feature="wrap_up_later"]',
    )!;
  await act(async () => door()!.click());
  await settle();
  await act(async () => back().click());
  await settle();
  expect(sent).toEqual([]);
  await act(async () => door()!.click());
  await settle();
  await act(async () => button("Right").click());
  await settle();
  await act(async () => back().click());
  await settle();
  expect(sent).toEqual(["decision one", "read"]);
  expect(door()?.textContent).toBe("1 thing from your call");
});

it("says the last call to whoever didn't make it", async () => {
  await open("44444444-4444-4444-8444-444444444444");
  expect(door()?.textContent).toBe("2 things from the last call");
  await act(async () => door()!.click());
  await settle();
  expect(sheet()?.textContent).toContain("From the call with Ravi");
});

it.each([
  [
    "an older call",
    () => (left = [thing("a", { call: { submission_id: BEFORE } })]),
  ],
  ["what was answered", () => (left = [thing("a", { state: "confirmed" })])],
  ["a closed lead", () => (lead = { stage: "won", stage_label: "Won" })],
  ["a lead the viewer can't change", () => (detail = { can_edit: false })],
  ["a server that can't say", () => (left = null)],
])("shows no line for %s", async (_, set) => {
  set();
  await open();
  expect(document.body.textContent).toContain("Ravi Kulkarni");
  expect(door()).toBeNull();
});

it("says so when the things don't open, and stays on the lead", async () => {
  callReads = false;
  await open();
  await act(async () => door()!.click());
  await settle();
  expect(sheet()).toBeNull();
  expect(notices.at(-1)?.title).toBe("Didn't open");
  expect(door()).not.toBeNull();
});

const task = (id: string, title: string) => ({
  task_id: id,
  lead_id: LEAD,
  kind: "call_back",
  title,
  note: "Auto from call · Wants the price first",
  starts_at: "2099-12-25T10:30:00Z",
  status: "open",
  source: "commitment",
  revision: 1,
  snoozes: 0,
});

it("says which task added itself, and takes it back in one tap", async () => {
  detail = {
    tasks: [task(TASK, "Call back Ravi"), task("mine", "Send the brochure")],
  };
  left = [
    thing("auto", {
      state: "auto",
      can_undo: true,
      task: {
        task_id: TASK,
        starts_at: "2099-12-25T10:30:00Z",
        status: "open",
      },
      // From an older call: no line for it, its task still says so.
      call: { submission_id: BEFORE },
    }),
  ];
  await open();
  const rows = [...document.querySelectorAll('[aria-label="Open tasks"] li')];
  expect(rows[0].textContent).toContain("Auto-added from the call");
  expect(rows[0].textContent).not.toContain("Auto from call");
  expect(rows[0].textContent).toContain("Wants the price first");
  expect(rows[1].textContent).not.toContain("Auto-added");
  detail = { tasks: [task("mine", "Send the brochure")] };
  await act(async () => button("Undo").click());
  await settle();
  expect(sent.slice(0, 2)).toEqual(["undo auto", "read"]);
  expect(notices.at(-1)?.title).toBe("Taken off the plan");
  expect(document.body.textContent).not.toContain("Auto-added");
});

it("sends the same Undo again when its answer was lost on the way", async () => {
  detail = { tasks: [task(TASK, "Call back Ravi")] };
  left = [
    thing("auto", {
      state: "auto",
      can_undo: true,
      task: {
        task_id: TASK,
        starts_at: "2099-12-25T10:30:00Z",
        status: "open",
      },
    }),
  ];
  await open();
  lost = 1;
  await act(async () => button("Undo").click());
  await settle();
  expect(notices.at(-1)?.title).toBe("Not undone");
  await act(async () => button("Undo").click());
  await settle();
  expect(commands).toHaveLength(2);
  expect(commands[1]).toBe(commands[0]);
  expect(notices.at(-1)?.title).toBe("Taken off the plan");
});
