// @vitest-environment happy-dom
/**
 * A plain /leads drawn on the server (leads-server.ts): with the desk, the
 * first page and the sides' numbers the server read, the rows are in the
 * page's HTML, so a phone sees them before the app's scripts have arrived
 * (13 Dec 2026: on 4G the rows came only ~3 s in, after the scripts, the
 * sides' read and the list). The browser then takes over those same rows.
 */
import { act } from "react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  usePathname: () => "/leads",
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({
    push: () => undefined,
    replace: () => undefined,
    prefetch: () => undefined,
    back: () => undefined,
    refresh: () => undefined,
  }),
}));

import { InitialSessionProvider } from "../initial-session";
import { WorkspaceAccessContext } from "../workspace-access";
import { LeadsRoute } from "./leads-page";
import type { ServerLeads } from "./leads-seed";
import { forgetSideNumbers } from "./side-numbers";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const PERSON = "fictional-person";
const SESSION = "fictional-session";
const TENANT = "fictional-workspace";
let ROLE: string | undefined;
const identity = JSON.stringify([PERSON, SESSION, TENANT]);
const row = (i: number) => ({
  lead_id: `00000000-0000-4000-8000-00000000010${i}`,
  revision: 1,
  name: `Fictional prospect ${i}`,
  company: null,
  city: null,
  language: null,
  interest: null,
  phone_last4: "0000",
  stage: "new",
  stage_label: "New",
  source: "manual",
  source_label: "Added by hand",
  owner_person_id: PERSON,
  owner_name: "Fictional Seller",
  why: "New lead",
  why_kind: "new",
  next_action_at: null,
  created_at: "2026-12-12T06:30:00Z",
  attempts: 0,
  calls: 0,
});
const desk = {
  me: {
    person_id: PERSON,
    name: "Fictional Seller",
    role: "member",
    can_manage: false,
  },
  numbers: {
    calls: 0,
    connected: 0,
    talk_seconds: 0,
    follow_ups_done: 0,
    new_assigned: 0,
  },
  counts: {
    open: 2,
    new: 2,
    follow_up_due: 0,
    not_connected: 0,
    later_today: 0,
    unassigned: null,
  },
  queue: [row(1), row(2)],
  call_mode: "phone",
  sandbox: false,
  generated_at: "2026-12-12T06:30:00Z",
};
const numbers = {
  inbound: { leads: 2, new: 2, to_call: 2, follow_ups: 0 },
  cold: { imported: 0, unworked: 0, attempted: 0 },
};
const seed = (sides: ServerLeads["sides"]) =>
  ({
    identity,
    desk,
    firstPage: {
      scope: "mine",
      page: { leads: [row(1), row(2)], total: 2, next_offset: null },
    },
    sides,
    // The browser says where this person's Leads opens (opening-cookie.ts).
    kept: { side: "inbound", view: "to_call" },
  }) as unknown as ServerLeads;

const page = (initial: ServerLeads) => (
  <InitialSessionProvider
    value={{
      identity: { person_id: PERSON, session_id: SESSION },
      directory: { selected_tenant_id: TENANT },
    }}
  >
    <WorkspaceAccessContext.Provider
      value={{
        status: "ready",
        authenticated: true,
        context: {
          personId: PERSON,
          sessionId: SESSION,
          tenantId: TENANT,
          role: ROLE,
        },
        workspaces: [
          {
            tenant_id: TENANT,
            kind: "organisation",
            name: "Fictional Homes",
            role: "member",
            sales_xray_enabled: true,
          } as never,
        ],
        retry: () => {},
      }}
    >
      <LeadsRoute initial={initial} />
    </WorkspaceAccessContext.Provider>
  </InitialSessionProvider>
);
const rows = (html: string) => (html.match(/data-lead-row/g) ?? []).length;

let host: HTMLDivElement;
let root: Root | null = null;
let asked: string[] = [];
beforeEach(() => {
  forgetSideNumbers();
  window.localStorage.clear();
  asked = [];
  // The browser's own reads never answer here: what is drawn is the server's.
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL) => {
      asked.push(String(input));
      return new Promise<Response>(() => undefined);
    }),
  );
  host = document.createElement("div");
  document.body.append(host);
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  host.remove();
  vi.unstubAllGlobals();
});

it.each([undefined, "member"])(
  "server rows with role in context: %s",
  (role) => {
    ROLE = role;
    const html = renderToString(page(seed({ scope: "mine", numbers })));
    expect(rows(html)).toBe(2);
  },
);
it("hydrates with role: what stands while the browser's own read is on its way", async () => {
  ROLE = "member";
  const p = page(seed({ scope: "mine", numbers }));
  host.innerHTML = renderToString(p);
  await act(async () => {
    root = hydrateRoot(host, page(seed({ scope: "mine", numbers })));
  });
  console.log(
    "LIST READS",
    asked.filter((u) => u.includes("/leads?")).length,
    "ROWS",
    host.querySelectorAll("[data-lead-row]").length,
    "TEXT",
    host.textContent?.slice(0, 300),
  );
  expect(host.querySelectorAll("[data-lead-row]")).toHaveLength(2);
});
