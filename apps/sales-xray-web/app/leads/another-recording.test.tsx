import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  hasRecording,
  LinkUploadedCall,
  recordingPickWords,
  unlinkedCalls,
  uploadProblem,
} from "./another-recording";
import { LeadsError, type LeadDetail, type LeadEvent } from "./leads-client";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// Rajesh (Dipak, 11 Dec 2026): a dropped call the phone captured, then a
// 30-minute call from his other number uploaded by hand.
const LEAD = "11111111-1111-4111-8111-111111111111";
const DROPPED = "22222222-2222-4222-8222-222222222222";
const LONG = "33333333-3333-4333-8333-333333333333";
const OTHER_LEAD = "44444444-4444-4444-8444-444444444444";
const ELSEWHERE = "55555555-5555-4555-8555-555555555555";

const call = (over: Partial<LeadEvent>): LeadEvent =>
  ({ kind: "call", at: "2026-12-11T09:30:00Z", ...over }) as LeadEvent;

const lead = (events: LeadEvent[]): LeadDetail =>
  ({
    lead: { lead_id: LEAD, name: "Rajesh Fictional", revision: 4 },
    events,
    can_edit: true,
  }) as unknown as LeadDetail;

const row = (id: string, extra: Record<string, unknown> = {}) => ({
  submission_id: id,
  created_at: "2026-12-11T10:00:00Z",
  duration_seconds: 1800,
  state: "report_ready",
  has_report: true,
  display_name: null,
  display_name_revision: 0,
  ...extra,
});
const lineup = {
  submissions: [
    row(LONG, {
      display_name: "Rajesh other number",
      display_name_revision: 1,
    }),
    row(ELSEWHERE, {
      lead: {
        lead_id: OTHER_LEAD,
        name: "Asha Fictional",
        stage: "new",
        step: null,
        pipeline: "default",
      },
    }),
  ],
  next_cursor: null,
};

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

it("offers another call's recording once a call on the lead is recorded", () => {
  const fresh = lead([call({ recording: false })]);
  const recorded = lead([
    call({ recording: true, submission_id: DROPPED } as Partial<LeadEvent>),
  ]);
  expect(hasRecording(fresh)).toBe(false);
  expect(hasRecording(recorded)).toBe(true);
  expect(recordingPickWords(fresh, false).label).toBe("Add the recording");
  expect(recordingPickWords(recorded, false).label).toBe(
    "Add another call’s recording",
  );
  expect(recordingPickWords(recorded, false).sub).toContain(
    "from another number",
  );
  expect(recordingPickWords(recorded, true).label).toBe(
    "Pick a different recording",
  );
  // Right after a call it is that call's recording.
  expect(recordingPickWords(recorded, false, true).label).toBe(
    "Add the recording",
  );
});

it("says a refused copy plainly, and keeps other refusals as the server said", () => {
  expect(
    uploadProblem(
      new LeadsError(
        "This recording is already on another call. Your phone looks for this call's own recording; try again.",
        409,
      ),
    ),
  ).toBe(
    "This recording is already on another call. Pick the recording of the call you want to add.",
  );
  expect(uploadProblem(new LeadsError("Not yours.", 403))).toBe("Not yours.");
});

it("lists only uploaded calls no lead has yet", () => {
  expect(unlinkedCalls(lineup).map((item) => item.id)).toEqual([LONG]);
});

it("adds a call already uploaded to this lead as a call of its own", async () => {
  const calls: { url: string; init?: RequestInit }[] = [];
  const after = lead([
    call({ recording: true, submission_id: DROPPED } as Partial<LeadEvent>),
    call({ recording: true, submission_id: LONG } as Partial<LeadEvent>),
  ]);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      const body = url.includes("/submissions") ? lineup : after;
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }),
  );
  const done = vi.fn();
  await act(async () =>
    root.render(
      <LinkUploadedCall
        detail={lead([
          call({
            recording: true,
            submission_id: DROPPED,
          } as Partial<LeadEvent>),
        ])}
        onDone={done}
      />,
    ),
  );
  const trigger = [...host.querySelectorAll("button")].find(
    (button) => button.textContent === "Add a call you already uploaded",
  )!;
  await act(async () => trigger.click());
  await act(async () => undefined);
  const list = document.querySelector('[aria-label="Uploaded calls"]');
  expect(list?.textContent).toContain("Rajesh other number");
  expect(list?.textContent).toContain("30 min");
  expect(list?.textContent).not.toContain("Asha");
  const add = [...document.querySelectorAll("button")].find((button) =>
    button.textContent?.startsWith("Add to Rajesh"),
  )!;
  expect(add.disabled).toBe(true);
  await act(async () =>
    document.querySelector<HTMLInputElement>('input[type="radio"]')!.click(),
  );
  expect(add.disabled).toBe(false);
  await act(async () => add.click());
  // The command's id is hashed first, which can take longer than one turn.
  await act(() => vi.waitFor(() => expect(done).toHaveBeenCalledWith(after)));
  const posted = calls.find((item) => item.init?.method === "POST")!;
  expect(posted.url).toBe(`/v1/lead-desk/leads/${LEAD}/recordings`);
  const body = JSON.parse(String(posted.init?.body)) as Record<string, string>;
  expect(body.submission_id).toBe(LONG);
  // A call of its own: it names no earlier call on the lead.
  expect(body).not.toHaveProperty("call_event_id");
});
