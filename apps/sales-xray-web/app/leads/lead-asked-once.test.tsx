// @vitest-environment happy-dom
// Home's reminder opens its lead on "How did the call go?" while that call has
// no answer; one answered since just opens the lead.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: ({ children }: { children: unknown }) => children,
}));
vi.mock("../workspace-access", () => ({
  useWorkspaceAccess: () => ({
    context: { personId: "person-1", tenantId: "tenant-1" },
  }),
}));

import { resetWrites, setWriteIdentity } from "../sync/write-queue";
import { LeadSheet } from "./lead-sheet";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const LEAD = "11111111-1111-4111-8111-111111111111";
const NOW = Date.now();
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const event = (kind: string, minutes: number, more: object = {}) => ({
  kind,
  event_id: `22222222-2222-4222-8222-2222222222${String(minutes).padStart(2, "0")}`,
  at: ago(minutes),
  actor_name: "Asha",
  stage: null,
  stage_label: null,
  connected: null,
  note: null,
  ...more,
});
const CALL = event("call", 20, { via: "phone", direction: "outgoing" });
const RESULT = event("result", 18, {
  stage: "interested",
  stage_label: "Interested",
  connected: true,
});
const EARLIER = event("result", 40, {
  stage: "interested",
  stage_label: "Interested",
  connected: true,
});

beforeEach(() => {
  localStorage.clear();
  resetWrites();
  setWriteIdentity("person-1:tenant-1");
  Element.prototype.scrollIntoView = () => undefined;
});
afterEach(() => {
  resetWrites();
  vi.unstubAllGlobals();
});

it.each([
  { what: "no answer yet", events: [CALL, EARLIER], asks: true },
  { what: "an answer since", events: [RESULT, CALL], asks: false },
  {
    what: "been taken back as a mistake",
    events: [{ ...CALL, mistake: true }],
    asks: false,
  },
])(
  "a reminder about a call that has $what: asks $asks",
  async ({ events, asks }) => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (url) =>
        /\/leads\/[0-9a-f-]{36}(\/|\?|$)/.test(String(url))
          ? Response.json({
              lead: {
                lead_id: LEAD,
                revision: 5,
                name: "Meera Example",
                stage: "interested",
                stage_label: "Interested",
                source: "manual",
                source_label: "Added by hand",
                created_at: "2026-12-20T04:30:00.000Z",
                next_action_at: null,
                attempts: 1,
                calls: 1,
              },
              phone: "+910000000000",
              fields: [],
              source_fields: [],
              events,
              can_edit: true,
              reps: [],
              call_mode: "phone",
            })
          : new Response("{}", { status: 404 }),
      ),
    );
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () =>
      root.render(
        <LeadSheet
          leadId={LEAD}
          me={null}
          intent="log"
          shown={{ calledAt: ago(20) }}
          onClose={() => undefined}
          onChanged={() => undefined}
        />,
      ),
    );
    await act(async () => {
      await new Promise((done) => setTimeout(done, 150));
    });
    const text = document.body.textContent ?? "";
    await act(async () => root.unmount());
    host.remove();
    expect(text).toContain("Meera");
    expect(/how did the call/i.test(text)).toBe(asks);
  },
  20_000,
);
