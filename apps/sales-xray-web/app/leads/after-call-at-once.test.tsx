// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { NativeCall } from "./native-phone";

vi.mock("next/link", () => ({
  default: ({ children }: { children: unknown }) => children,
}));
vi.mock("../notice-center", () => ({
  notify: () => undefined,
  dismissNotice: () => undefined,
}));
// A phone app that takes its time: it says how the call ended when told to.
const phone = vi.hoisted(() => ({
  listeners: new Set<(call: unknown) => void>(),
  forgotten: [] as string[],
}));
vi.mock("./native-phone", async (original) => ({
  ...(await original<typeof import("./native-phone")>()),
  inPhoneApp: () => true,
  readLastCall: () => new Promise(() => undefined),
  forgetCall: async (leadId: string) => void phone.forgotten.push(leadId),
  onPhoneCall: (listener: (call: unknown) => void) => {
    phone.listeners.add(listener);
    return () => phone.listeners.delete(listener);
  },
}));

// Whose phone this is, for what it keeps of the answers saved on it.
const who = vi.hoisted(() => ({ access: null as unknown }));
vi.mock("../workspace-access", async (original) => ({
  ...(await original<typeof import("../workspace-access")>()),
  useWorkspaceAccess: () => who.access,
}));

import { resetBackCloseForTests } from "../ui/back-close";
import { LeadSheet, rememberAppCall } from "./lead-sheet";
import type { LeadDetail } from "./leads-client";
import { answeredCallFor } from "./pending-answer";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const LEAD = "11111111-1111-4111-8111-111111111111";
const lead = (revision = 3): LeadDetail => ({
  lead: {
    lead_id: LEAD,
    revision,
    name: "Ravi Kulkarni",
    company: null,
    city: null,
    language: null,
    interest: null,
    phone_last4: "3210",
    stage: "new",
    stage_label: "New",
    source: "manual",
    source_label: "Added by hand",
    owner_person_id: null,
    owner_name: null,
    why: "Call back now",
    why_kind: "due",
    next_action_at: null,
    created_at: "2026-10-18T04:00:00Z",
    attempts: 1,
    calls: 1,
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
  events: [],
  can_edit: true,
  can_assign: false,
  reps: [],
  call_mode: "phone",
});

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  localStorage.clear();
  phone.listeners.clear();
  phone.forgotten = [];
  who.access = null;
  Element.prototype.scrollIntoView = () => undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      String(url).includes(`/leads/${LEAD}`)
        ? Response.json(lead())
        : Response.json({ detail: "Not Found" }, { status: 404 }),
    ),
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

async function flush() {
  await act(async () => {
    for (let i = 0; i < 16; i++) await Promise.resolve();
  });
}
const tile = (label: string) =>
  [...document.querySelectorAll("button")].find((button) =>
    button.textContent?.startsWith(label),
  )!;
const answers = () =>
  vi
    .mocked(fetch)
    .mock.calls.filter(([url]) => String(url).endsWith("/dispose"))
    .map(([, init]) => JSON.parse(String(init?.body)));
async function open() {
  await act(async () =>
    root.render(
      <LeadSheet
        leadId={LEAD}
        me={null}
        onClose={() => undefined}
        onChanged={() => undefined}
      />,
    ),
  );
  await flush();
}
const dialled = () => rememberAppCall(LEAD, Date.now() - 20_000);
const back = () =>
  act(async () => {
    window.dispatchEvent(
      new CustomEvent("sx-phone", { detail: { event: "resume" } }),
    );
  });
const report = async (call: Partial<NativeCall>) => {
  const whole: NativeCall = {
    leadId: LEAD,
    number: "+919876543210",
    startedMs: Date.now() - 20_000,
    endedMs: Date.now() - 1_000,
    durationSeconds: 0,
    connected: false,
    result: "no_answer",
    recording: null,
    final: true,
    ...call,
  };
  await act(async () => phone.listeners.forEach((listener) => listener(whole)));
  await flush();
};
const talked = {
  connected: true,
  result: "answered",
  durationSeconds: 15,
} as const;

it("draws the question on coming back, and the phone's word fills it in", async () => {
  await open();
  dialled();
  await back();
  // Nothing heard from the phone yet.
  expect(document.querySelector("[data-wrap-up]")).not.toBeNull();
  expect(tile("Not connected").getAttribute("aria-pressed")).toBe("false");

  await report({});
  expect(document.body.textContent).toContain(
    "Your phone says nobody answered.",
  );
  expect(tile("Not connected").getAttribute("aria-pressed")).toBe("true");
  // No date to pick, no next step, no recording to look for: Save, and when.
  expect(document.querySelector('[aria-label="When"]')).toBeNull();
  expect(document.querySelector('[aria-label="Next step"]')).toBeNull();
  expect(document.body.textContent).not.toContain("recording");
  expect(document.body.textContent).toMatch(/Next try .*\d{1,2}:\d{2}/);
  await act(async () => tile("Save").click());
  await flush();
  expect(answers()).toHaveLength(1);
  expect(answers()[0]).toMatchObject({
    connected: false,
    reason: "did_not_pick",
  });
  expect(new Date(answers()[0].follow_up_at).getTime()).toBeGreaterThan(
    Date.now(),
  );
});

it("opens on the reason the phone gave", async () => {
  await open();
  await report({ result: "rejected" });
  expect(tile("Cut the call").getAttribute("aria-pressed")).toBe("true");
  await act(async () => tile("Save").click());
  await flush();
  expect(answers()[0]).toMatchObject({ reason: "disconnected" });
});

it("keeps what is being answered when the phone reports the call meanwhile", async () => {
  await open();
  dialled();
  await back();
  await act(async () => tile("We talked").click());
  await act(async () => tile("Call back").click());
  await report(talked);
  expect(tile("Call back").getAttribute("aria-pressed")).toBe("true");
  await act(async () => tile("Save").click());
  await flush();
  expect(answers()).toHaveLength(1);
  expect(answers()[0]).toMatchObject({ connected: true, stage: "follow_up" });
});

it("doesn't ask again when the phone reports a call answered already", async () => {
  await open();
  dialled();
  await back();
  await act(async () => tile("Not connected").click());
  await flush();
  expect(answers()).toHaveLength(1);
  await act(async () => tile("Back to Ravi").click());
  await report(talked);
  expect(document.querySelector("[data-wrap-up]")).toBeNull();
  expect(document.body.textContent).not.toContain("How did the call");
  // The phone keeps nothing for it either.
  expect(phone.forgotten).toContain(LEAD);
  // A call after that one asks.
  await report({
    ...talked,
    startedMs: Date.now() + 10_000,
    endedMs: Date.now() + 60_000,
  });
  expect(document.querySelector("[data-wrap-up]")).not.toBeNull();
});

it("doesn't ask again on a lead opened anew, when the report came after the next lead's answer", async () => {
  who.access = { context: { personId: "person-1", tenantId: "tenant-1" } };
  await open();
  dialled();
  await back();
  await act(async () => tile("Not connected").click());
  await flush();
  expect(answers()).toHaveLength(1);
  answeredCallFor("tenant-1:person-1", "another-lead");
  await act(async () => root.unmount());
  root = createRoot(host);
  await open();
  await report(talked);
  expect(document.querySelector("[data-wrap-up]")).toBeNull();
  expect(document.body.textContent).not.toContain("How did the call");
  expect(phone.forgotten).toContain(LEAD);
});
