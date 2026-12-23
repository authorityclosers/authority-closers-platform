// @vitest-environment happy-dom
// A lead opened over Home (23 Dec 2026): on a phone its card hides its own
// name for the page's bar, and the sheet has no bar, so nothing said whose
// lead it was; the ⋯ and the X lay over the lead's age.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { LeadSheet } from "./lead-sheet";
import type { LeadDetail } from "./leads-client";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const LEAD = "44444444-4444-4444-8444-444444444444";
const detail = {
  lead: {
    lead_id: LEAD,
    revision: 1,
    name: "Shrikant Fictional",
    city: "Pune",
    interest: "Sales training",
    stage: "follow_up",
    stage_label: "Follow-up",
    source: "manual",
    source_label: "Added by hand",
    owner_person_id: null,
    owner_name: null,
    next_action_at: null,
    created_at: "2026-11-01T04:00:00Z",
    attempts: 0,
    calls: 0,
    test_data: true,
  },
  phone: "+919800000001",
  email: null,
  fields: [],
  source_fields: [],
  events: [],
  can_edit: true,
  can_assign: false,
  reps: [],
  call_mode: "phone",
  moves: [],
} as unknown as LeadDetail;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) =>
      String(input).includes(LEAD)
        ? Response.json(detail)
        : Response.json({ detail: "Not Found" }, { status: 404 }),
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("says whose lead is open over Home, beside its menu and the X", async () => {
  await act(async () =>
    root.render(
      <LeadSheet
        framed="sheet"
        leadId={LEAD}
        me={null}
        onClose={() => undefined}
        onChanged={() => undefined}
      />,
    ),
  );
  await act(async () => new Promise((done) => setTimeout(done, 30)));
  const sheet = [...document.querySelectorAll("dialog")].find((dialog) =>
    dialog.querySelector("[data-lead-head]"),
  )!;
  const bar = sheet.querySelector('[class*="overBar"]');
  expect(bar?.querySelector("strong")?.textContent).toBe("Shrikant Fictional");
  // Readers have the card's own heading: the bar is for the eye.
  expect(bar?.getAttribute("aria-hidden")).toBe("true");
  expect(sheet.querySelector("h2")?.textContent).toBe("Shrikant Fictional");
  expect(sheet.querySelector('[class*="overFoot"]')?.textContent).toContain(
    "Call Shrikant",
  );
});
