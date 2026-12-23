// @vitest-environment happy-dom
import { act, type ComponentProps, type ContextType } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: ({ children, ...rest }: ComponentProps<"a">) => (
    <a {...rest}>{children}</a>
  ),
}));

import { resetBackCloseForTests } from "../ui/back-close";
import { WorkspaceAccessContext } from "../workspace-access";
import { takeHandedLead } from "./lead-handoff";
import { LeadSheet } from "./lead-sheet";
import type { LeadDetail } from "./leads-client";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// Made-up people only.
const ONE = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const PAIR = "33333333-3333-4333-8333-333333333333";
const TENANT = "44444444-4444-4444-8444-444444444444";

const hint = (pair_id: string, other_name: string) => ({
  pair_id,
  other_lead_id: OTHER,
  other_name,
  band: "probable" as const,
  reasons: ["Same email"],
});
const into = (can_open: boolean) => ({
  lead_id: OTHER,
  name: "kiran kulkarni",
  merged_at: "2026-12-21T06:00:00Z",
  can_open,
});

function detail(more: Partial<LeadDetail>): LeadDetail {
  return {
    lead: {
      lead_id: ONE,
      revision: 3,
      name: "Ravi Kulkarni",
      city: "Pune",
      stage: "follow_up",
      stage_label: "Call back",
      source: "manual",
      source_label: "Added by hand",
      owner_person_id: null,
      owner_name: null,
      created_at: "2026-10-18T04:00:00Z",
      attempts: 1,
      calls: 1,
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
    ...more,
  } as unknown as LeadDetail;
}

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  Element.prototype.scrollIntoView = () => undefined;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  takeHandedLead();
  window.history.replaceState(null, "", "/");
  resetBackCloseForTests();
  vi.unstubAllGlobals();
});

async function open(
  more: Partial<LeadDetail>,
  kind: "organisation" | "personal" = "organisation",
) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      url.endsWith(`/leads/${ONE}`)
        ? Response.json(detail(more))
        : Response.json({ detail: "Not Found" }, { status: 404 }),
    ),
  );
  const access = {
    authenticated: true,
    status: "ready",
    context: { personId: "p1", tenantId: TENANT, sessionId: "s1" },
    workspaces: [{ tenant_id: TENANT, name: "Example", kind, role: "manager" }],
  } as unknown as ContextType<typeof WorkspaceAccessContext>;
  await act(async () =>
    root.render(
      <WorkspaceAccessContext.Provider value={access}>
        <LeadSheet
          leadId={ONE}
          me={null}
          onClose={() => undefined}
          onChanged={() => undefined}
        />
      </WorkspaceAccessContext.Provider>,
    ),
  );
  await act(async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve();
  });
}

const link = (feature: string) =>
  document.querySelector<HTMLAnchorElement>(`a[data-sx-feature="${feature}"]`);
const page = () => document.body.textContent ?? "";

it("says who a lead may be the same as, and opens the two side by side", async () => {
  await open({ duplicates: [hint(PAIR, "rohan sharma")] });
  const line = link("lead_maybe_same_open")!;
  expect(line.textContent).toBe("May be the same as Rohan Sharma");
  expect(line.getAttribute("href")).toBe(`/settings/duplicates?pair=${PAIR}`);
});

it("names the likeliest of several and counts the rest", async () => {
  await open({
    duplicates: [
      hint(PAIR, "rohan sharma"),
      hint(ONE, "r sharma"),
      hint(OTHER, "rohan s"),
    ],
  });
  const line = link("lead_maybe_same_open")!;
  expect(line.textContent).toContain("Rohan Sharma");
  expect(line.textContent).toContain("and 2 more");
  expect(line.getAttribute("href")).toContain(PAIR);
});

it("says nothing without one, and from a server that doesn't tell", async () => {
  await open({ duplicates: [], merged_into: null });
  expect(page()).toContain("Pune");
  expect(page()).not.toMatch(/May be the same|Merged into/);
  await act(async () => root.render(null));
  await open({});
  expect(page()).toContain("Pune");
  expect(page()).not.toMatch(/May be the same|Merged into/);
});

it("says nothing in a Personal workspace, which has no Duplicates page", async () => {
  await open({ duplicates: [hint(PAIR, "rohan sharma")] }, "personal");
  expect(page()).toContain("Pune");
  expect(page()).not.toContain("May be the same");
});

it.each([
  ["on the website", "/leads"],
  ["in the phone apps", "/leads/"],
])("opens the lead it was merged into in its place %s", async (_, path) => {
  window.history.replaceState(null, "", path);
  await open({ merged_into: into(true) });
  const line = link("lead_merged_into_open")!;
  expect(line.textContent).toContain("Merged into Kiran Kulkarni");
  expect(line.getAttribute("href")).toBe(`/leads?lead=${OTHER}`);
  const click = new window.MouseEvent("click", {
    bubbles: true,
    cancelable: true,
  });
  await act(async () => void line.dispatchEvent(click));
  expect(click.defaultPrevented).toBe(true);
  expect(takeHandedLead()?.leadId).toBe(OTHER);
});

it("goes to Leads for it from another page", async () => {
  window.history.replaceState(null, "", "/dashboard");
  await open({ merged_into: into(true) });
  let went = false;
  const stop = (event: Event) => {
    went = !event.defaultPrevented;
    event.preventDefault();
  };
  document.addEventListener("click", stop);
  await act(async () => link("lead_merged_into_open")!.click());
  document.removeEventListener("click", stop);
  expect(went).toBe(true);
  expect(takeHandedLead()?.leadId).toBe(OTHER);
});

it("only names it to someone who can't open it", async () => {
  await open({ merged_into: into(false) });
  expect(page()).toContain("Merged into Kiran Kulkarni");
  expect(link("lead_merged_into_open")).toBeNull();
});
