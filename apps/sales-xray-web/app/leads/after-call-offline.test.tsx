// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

type Shown = { title: string; action?: { label: string } };
const notices = vi.hoisted(() => ({ shown: [] as Shown[] }));
vi.mock("next/link", () => ({
  default: ({ children }: { children: unknown }) => children,
}));
vi.mock("../notice-center", async (load) => ({
  ...(await load<typeof import("../notice-center")>()),
  notify: (notice: Shown) => notices.shown.push(notice),
  dismissNotice: () => undefined,
}));
vi.mock("../workspace-access", () => ({
  useWorkspaceAccess: () => ({
    context: { personId: "person-1", tenantId: "tenant-1" },
  }),
}));

import {
  replayWrites,
  resetWrites,
  setWriteIdentity,
  unsentWrites,
} from "../sync/write-queue";
import { resetBackCloseForTests } from "../ui/back-close";
import { keepDraft, readDraft } from "./drafts";
import { LeadSheet, NoteBox } from "./lead-sheet";
import type { LeadDetail } from "./leads-client";
import type { NativeCall } from "./native-phone";
import { callToAnswer, rememberCallToAnswer } from "./pending-answer";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const ACCOUNT = "tenant-1:person-1";
const LEAD = "11111111-1111-4111-8111-111111111111";

const ended = (): NativeCall => ({
  leadId: LEAD,
  number: "+910000000000",
  startedMs: Date.now() - 120_000,
  endedMs: Date.now() - 30_000,
  durationSeconds: 90,
  connected: true,
  result: "answered",
  recording: null,
  final: true,
});

const lead = (revision: number, more: object = {}): LeadDetail =>
  ({
    lead: {
      lead_id: LEAD,
      revision,
      name: "Fictional Meera",
      stage: "new",
      stage_label: "New",
      source: "manual",
      source_label: "Added by hand",
      created_at: "2026-12-20T04:30:00.000Z",
      next_action_at: null,
      attempts: 0,
      calls: 1,
      ...more,
    },
    phone: "+910000000000",
    fields: [],
    source_fields: [],
    events: [],
    can_edit: true,
    reps: [],
    call_mode: "phone",
  }) as unknown as LeadDetail;

let online = false;
let onServer: LeadDetail;
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  localStorage.clear();
  resetWrites();
  setWriteIdentity("person-1:tenant-1");
  notices.shown.length = 0;
  online = false;
  onServer = lead(3);
  Element.prototype.scrollIntoView = () => undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (url, init) => {
      const write = (init?.method ?? "GET") !== "GET";
      if (write && !online) throw new TypeError("Failed to fetch");
      if (write)
        onServer = {
          ...lead(4, {
            stage: "not_connected",
            stage_label: "Not Connected",
            next_action_at: "2026-12-23T04:30:00.000Z",
          }),
          undo_result: { event_id: "answer-1", until: "2026-12-23T04:30:00Z" },
        } as unknown as LeadDetail;
      if (/\/leads\/[0-9a-f-]{36}(\/|$)/.test(String(url)))
        return Response.json(onServer);
      return Response.json({ values: [], items: [] });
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
  resetWrites();
  vi.unstubAllGlobals();
});

async function flush() {
  for (let round = 0; round < 4; round++)
    await act(async () => {
      for (let i = 0; i < 12; i++) await Promise.resolve();
    });
}
const button = (label: string) =>
  [...document.querySelectorAll("button")].find(
    (item) => item.textContent?.trim() === label,
  )!;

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

// Without internet an answer is safe on the phone once it is given: the seller
// goes on at once, and hears where the lead went when it arrives.
it("lets the seller go once the answer is safe on the phone, and tells where the lead went when it arrives", async () => {
  const call = ended();
  rememberCallToAnswer(ACCOUNT, call);
  await open();
  expect(document.body.textContent).toContain("How did the call with");
  await act(async () => button("No answer").click());
  await flush();

  // Nobody is held, the answer waits here, and the screen says so.
  expect(callToAnswer(ACCOUNT)).toBeNull();
  expect(unsentWrites()).toEqual([
    expect.objectContaining({ label: "A call result", state: "waiting" }),
  ]);
  expect(document.body.textContent).toContain("Saved on this phone");
  expect(document.body.textContent).toContain("No answer · next call");
  expect(document.body.textContent).not.toContain("How did the call with");
  // The phone's second report of the same call doesn't ask again.
  expect(rememberCallToAnswer(ACCOUNT, call)).toBe(false);

  await act(async () => button("Back to Fictional").click());
  await flush();
  expect(document.body.textContent).not.toContain("How did the call with");

  online = true;
  await act(async () => replayWrites({ force: true }));
  await flush();
  expect(unsentWrites()).toEqual([]);
  const said = notices.shown.at(-1);
  expect(said?.title).toBe("Moved to Not Connected");
  expect(said?.action?.label).toBe("Undo");
});

it("opens the question after a call at its top, with the lead's name in view", async () => {
  const moved = vi.fn();
  Element.prototype.scrollIntoView = moved;
  rememberCallToAnswer(ACCOUNT, ended());
  await open();
  expect(document.body.textContent).toContain("How did the call with");
  expect(moved).not.toHaveBeenCalled();
});

it("doesn't offer the note of a kept answer a second time", async () => {
  keepDraft(`after-call:${LEAD}`, "Asked for the fee sheet");
  rememberCallToAnswer(ACCOUNT, ended());
  await open();
  await act(async () => button("No answer").click());
  await flush();
  expect(unsentWrites()[0].body).toContain("Asked for the fee sheet");
  expect(readDraft(`after-call:${LEAD}`)).toBe("");
});

it("empties the note box once the note waits on the phone", async () => {
  await act(async () =>
    root.render(<NoteBox leadId={LEAD} onSaved={() => undefined} />),
  );
  const box = host.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )!.set!.call(box, "Wants the weekend batch");
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(readDraft(`note:${LEAD}`)).toBe("Wants the weekend batch");
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>('button[aria-label="Add note"]')!
      .click(),
  );
  await flush();
  expect(unsentWrites()[0].body).toContain("Wants the weekend batch");
  expect(box.value).toBe("");
  expect(readDraft(`note:${LEAD}`)).toBe("");
  expect(host.textContent).toContain("Saved on this phone");
  expect(host.querySelector('[role="alert"]')).toBeNull();
});
