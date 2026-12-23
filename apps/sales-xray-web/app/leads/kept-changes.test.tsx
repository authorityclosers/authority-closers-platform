// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

type Said = { tone: string; title: string; message?: string };
const said = vi.hoisted(() => [] as unknown[]) as Said[];
vi.mock("../notice-center", async (original) => ({
  ...(await original<typeof import("../notice-center")>()),
  notify: (notice: Said) => said.push(notice),
}));
// The newest call's Report names a day for the next step.
const report = vi.hoisted(() => ({
  structure: {
    final_call_outcome: {
      follow_up_on: "2099-01-15",
      next_steps: [{ text: "Call about the plan" }],
    },
  },
}));
vi.mock("../prospect-latest-call", async (original) => ({
  ...(await original<typeof import("../prospect-latest-call")>()),
  useLatestCallReport: () => ({ state: "ready", latest: { report } }),
}));

import {
  resetWrites,
  setWriteIdentity,
  unsentWrites,
} from "../sync/write-queue";
import { SuggestedStage } from "./journey/stage-suggestion";
import { LeadActions } from "./lead-actions";
import { LeadBrief } from "./lead-brief";
import { KEPT_MESSAGE, type LeadDetail, type LeadRow } from "./leads-client";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// Made-up people and ids throughout.
const LEAD = "00000000-0000-4000-8000-000000000001";
const CALL = "00000000-0000-4000-8000-000000000002";
const row = {
  lead_id: LEAD,
  revision: 3,
  name: "Neha Example",
  stage: "interested",
  stage_label: "Interested",
  step: "interested",
  phone_last4: "3210",
  calls: 1,
  attempts: 1,
} as LeadRow;
const detail = {
  lead: row,
  fields: [],
  source_fields: [],
  events: [{ kind: "call", at: "2026-12-20T09:00:00Z", submission_id: CALL }],
  reps: [],
  can_edit: true,
  stage_suggestion: {
    kind: "forward",
    step: "meeting_scheduled",
    label: "Meeting Scheduled",
    why: "They asked to meet on Friday.",
  },
} as unknown as LeadDetail;

let host: HTMLDivElement;
let root: Root;
/** What Sales XRay answers; null: nothing gets through. */
let answer: ((method: string) => Response) | null;

beforeEach(() => {
  said.length = 0;
  answer = null;
  localStorage.clear();
  resetWrites();
  setWriteIdentity("person-1:tenant-1");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      if (!answer) throw new TypeError("Failed to fetch");
      return answer(init?.method ?? "GET");
    }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  resetWrites();
  vi.unstubAllGlobals();
});

const show = (node: ReactNode) => act(async () => root.render(node));
const tap = async (words: string) => {
  const button = [...document.querySelectorAll("button")].find((item) =>
    item.textContent?.startsWith(words),
  );
  expect(button, words).toBeTruthy();
  await act(async () => button!.click());
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
};

it("books the next call from a lead's quick actions without internet, and closes", async () => {
  const closed = vi.fn();
  await show(
    <LeadActions
      row={row}
      canManage={false}
      onClose={closed}
      onCall={() => {}}
      onMessage={() => {}}
      onOpen={() => {}}
      onChanged={() => {}}
    />,
  );
  await tap("In 1 hour");
  expect(said).toEqual([
    expect.objectContaining({
      tone: "info",
      title: expect.stringMatching(/^Next call /),
      message: KEPT_MESSAGE,
    }),
  ]);
  expect(closed).toHaveBeenCalledTimes(1);
  expect(document.querySelector('[role="alert"]')).toBeNull();
  expect(unsentWrites()).toHaveLength(1);
});

it("books the last call's next step without internet, with its time", async () => {
  await show(<LeadBrief detail={detail} onChanged={() => {}} />);
  await tap("Use as follow-up");
  expect(said).toEqual([
    expect.objectContaining({
      tone: "info",
      title: expect.stringMatching(/^Next call booked for /),
      message: KEPT_MESSAGE,
    }),
  ]);
  expect(unsentWrites()).toHaveLength(1);
});

it("doesn't offer the last call's day when that is the next call already", async () => {
  // The team opens at 9:30 in India: the day named without a time is then.
  const booked = {
    ...detail,
    lead: { ...row, next_action_at: "2099-01-15T04:00:00Z" },
    work_hours: { days: [0, 1], start: "09:30", timezone: "Asia/Kolkata" },
  } as unknown as LeadDetail;
  await show(<LeadBrief detail={booked} onChanged={() => {}} />);
  expect(host.textContent).toContain("Call about the plan");
  expect(host.textContent).not.toContain("Use as follow-up");
});

it("takes the last call's stage without internet, and offers it no more", async () => {
  await show(<SuggestedStage detail={detail} onChanged={() => {}} />);
  await tap("Move to Meeting Scheduled");
  expect(host.textContent).toBe("");
  expect(unsentWrites()).toHaveLength(1);
});

it("shows the new stage when the move is made and the lead can't be read again yet", async () => {
  answer = (method) => {
    if (method === "GET") throw new TypeError("Failed to fetch");
    return Response.json({
      leadId: LEAD,
      revision: 4,
      stage: "meeting",
      step: "meeting_scheduled",
      stepLabel: "Meeting Scheduled",
      stageAt: "2026-12-23T09:00:00Z",
      meetingId: null,
    });
  };
  const changed = vi.fn();
  await show(<SuggestedStage detail={detail} onChanged={changed} />);
  await tap("Move to Meeting Scheduled");
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(changed).toHaveBeenCalledTimes(1);
  expect(changed.mock.calls[0][0]).toMatchObject({
    lead: {
      lead_id: LEAD,
      revision: 4,
      step: "meeting_scheduled",
      stage_label: "Meeting Scheduled",
    },
    stage_suggestion: null,
  });
});
