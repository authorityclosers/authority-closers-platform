// @vitest-environment happy-dom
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
import {
  WorkspaceAccessContext,
  type WorkspaceAccessValue,
} from "../workspace-access";
import { LeadSheet } from "./lead-sheet";
import type { LeadDetail } from "./leads-client";
import { noteStageUsed, usedMost } from "./used-stages";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// SX-KAVITA-1222 (Dipak, 22 Dec 2026): after a talk, the stages this seller
// uses most are in sight under the four next steps; Change stage keeps the
// company's full list as it was. A fictional company's own stages.
const ONE = "11111111-1111-4111-8111-111111111111";
const TENANT = "00000000-0000-4000-8000-00000000000a";
const PERSON = "00000000-0000-4000-8000-00000000000b";
const ME = `${TENANT}:${PERSON}`;
const access: WorkspaceAccessValue = {
  status: "ready",
  authenticated: true,
  context: { personId: PERSON, tenantId: TENANT, sessionId: "s" },
  retry: () => undefined,
};
const CHOICES: NonNullable<LeadDetail["stage_choices"]> = [
  { key: "open_leads", label: "Open Leads", kind: "follow_up", meaning: "" },
  { key: "keen", label: "Keen", kind: "interested", meaning: "" },
  {
    key: "meeting_done",
    label: "Meeting Done",
    kind: "interested",
    meaning: "",
  },
  { key: "demo_given", label: "Demo Given", kind: "interested", meaning: "" },
  { key: "won", label: "Won", kind: "won", meaning: "" },
  { key: "lost", label: "Closed", kind: "lost", meaning: "" },
];

/** What a test's own lead has on top of the one below. */
let extra: Partial<LeadDetail> = {};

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
      stage: "not_connected",
      stage_label: "Not Connected",
      source: "manual",
      source_label: "Added by hand",
      owner_person_id: PERSON,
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
    stage_choices: CHOICES,
    ...extra,
  };
}

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  window.localStorage.clear();
  Element.prototype.scrollIntoView = () => undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      url.endsWith(`/leads/${ONE}`) || url.endsWith(`/leads/${ONE}/dispose`)
        ? Response.json(detail())
        : Response.json({ detail: "Not Found" }, { status: 404 }),
    ),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  extra = {};
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  resetBackCloseForTests();
  vi.unstubAllGlobals();
});

async function flush() {
  await act(async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve();
  });
}
const tile = (label: string) =>
  [...document.querySelectorAll("button")].find((button) =>
    button.textContent?.startsWith(label),
  )!;
async function talked() {
  await act(async () =>
    root.render(
      <WorkspaceAccessContext.Provider value={access}>
        <LeadSheet
          leadId={ONE}
          me={null}
          intent="log"
          onClose={() => undefined}
          onChanged={() => undefined}
        />
      </WorkspaceAccessContext.Provider>,
    ),
  );
  await flush();
  await act(async () => tile("We talked").click());
}
const used = () =>
  document.querySelector<HTMLElement>(
    '[role="group"][aria-labelledby$="-used"]',
  );
const words = (group: Element | null) =>
  [...(group?.querySelectorAll("button") ?? [])].map((b) => b.textContent);

it("shows no Used most before this seller has used a stage", async () => {
  await talked();
  expect(used()).toBeNull();
  expect(document.body.textContent).not.toContain("Used most");
});

it("puts the most used stages under the four, the full list unchanged", async () => {
  noteStageUsed(ME, "demo_given", "interested");
  noteStageUsed(ME, "meeting_done", "interested");
  noteStageUsed(ME, "demo_given", "interested");
  // Keen is one of the four already (Interested): not shown twice.
  noteStageUsed(ME, "keen", "interested");
  noteStageUsed(ME, "keen", "interested");
  noteStageUsed(ME, "keen", "interested");
  await talked();
  expect(words(document.querySelector('[aria-label="Next step"]'))).toEqual([
    "Interested",
    "Send details",
    "Call back",
    "Not interested",
  ]);
  expect(words(used())).toEqual(["Demo Given", "Meeting Done"]);
  // The full list stays one tap down, as it was.
  expect(document.querySelector('[aria-label="What happens next"]')).toBeNull();
  await act(async () => tile("Demo Given").click());
  expect(tile("Demo Given").getAttribute("aria-pressed")).toBe("true");
  // Picking one in sight opens nothing else: nothing moves under the finger.
  expect(document.querySelector('[aria-label="What happens next"]')).toBeNull();
  await act(async () => tile("Change stage").click());
  expect(
    words(document.querySelector('[aria-label="What happens next"]')),
  ).toEqual(["Meeting Done", "Demo Given", "Won"]);
  await act(async () => tile("Save").click());
  await flush();
  const sent = vi
    .mocked(fetch)
    .mock.calls.find(([url]) => String(url).endsWith("/dispose"));
  expect(JSON.parse(String(sent?.[1]?.body))).toMatchObject({
    connected: true,
    stage: "interested",
    step: "demo_given",
  });
  // Counted: Demo Given three times now, ahead of Keen's three by being later.
  expect(
    usedMost(ME, [
      { step: "keen", kind: "interested" },
      { step: "demo_given", kind: "interested" },
    ]).map((item) => item.step),
  ).toEqual(["demo_given", "keen"]);
});

it("tells the last call before details are sent, also one the message log never saw", async () => {
  const at = new Date();
  at.setDate(at.getDate() - 1);
  extra = {
    outreach: {
      channel: "whatsapp",
      verdict: "ok",
      reasons: [],
      words: "Not contacted yet",
      last_touch_at: null,
    },
    events: [{ kind: "call", at: at.toISOString() }] as LeadDetail["events"],
  };
  await talked();
  const lines = () =>
    [...document.querySelectorAll('[data-sx-feature="outreach_line"]')].map(
      (line) => line.textContent,
    );
  // The lead's own head has it; Send details brings it before the message.
  expect(lines()).toHaveLength(1);
  await act(async () => tile("Send details").click());
  expect(lines()).toHaveLength(2);
  for (const words of lines()) expect(words).toContain("Last call yesterday");
});

// 24 Dec 2026: Home opens a lead as a sheet, which the browser draws over the
// whole page and lets nothing outside it be tapped. The question after a call
// was put in the page: it stood behind the lead, and nothing seemed to happen.
it("asks over the lead's sheet when the lead was opened on Home, and in the page elsewhere", async () => {
  const lead = (framed: "sheet" | "page") => (
    <WorkspaceAccessContext.Provider value={access}>
      <LeadSheet
        key={framed}
        framed={framed}
        leadId={ONE}
        me={null}
        intent="log"
        onClose={() => undefined}
        onChanged={() => undefined}
      />
    </WorkspaceAccessContext.Provider>
  );
  const asked = () => document.querySelector<HTMLElement>("[data-wrap-up]")!;
  await act(async () => root.render(lead("sheet")));
  await flush();
  expect(asked().textContent).toContain("We talked");
  expect(asked().closest("dialog[open]")).not.toBeNull();
  expect(asked().getAttribute("popover")).toBe("manual");
  await act(async () => root.render(lead("page")));
  await flush();
  expect(asked().parentElement).toBe(document.body);
  expect(asked().hasAttribute("popover")).toBe(false);
});
