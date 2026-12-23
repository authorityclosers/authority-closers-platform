// @vitest-environment happy-dom
/**
 * The report's doors into Leads, opened for real: All Leads asks the server for
 * every open lead of that kind, not for today's calls alone.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

let query = "";
vi.mock("next/navigation", () => ({
  usePathname: () => "/leads",
  useSearchParams: () => new URLSearchParams(query),
  useRouter: () => ({
    push: () => undefined,
    replace: () => undefined,
    prefetch: () => undefined,
    back: () => undefined,
    refresh: () => undefined,
  }),
}));

import { InitialSessionProvider } from "../initial-session";
import { LeadsRoute } from "../leads/leads-page";
import type { ServerLeads } from "../leads/leads-seed";
import { forgetSideNumbers } from "../leads/side-numbers";
import { WorkspaceAccessContext } from "../workspace-access";
import { leadsHref } from "./reason-words";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const PERSON = "fictional-person";
const SESSION = "fictional-session";
const TENANT = "fictional-workspace";
const seed = {
  identity: JSON.stringify([PERSON, SESSION, TENANT]),
  desk: {
    me: {
      person_id: PERSON,
      name: "Fictional Manager",
      role: "owner",
      can_manage: true,
    },
    numbers: {
      calls: 0,
      connected: 0,
      talk_seconds: 0,
      follow_ups_done: 0,
      new_assigned: 0,
    },
    counts: {
      open: 0,
      new: 0,
      follow_up_due: 0,
      not_connected: 0,
      later_today: 0,
      unassigned: 0,
    },
    queue: [],
    call_mode: "phone",
    sandbox: false,
    generated_at: "2026-12-12T06:30:00Z",
  },
  firstPage: {
    scope: "team",
    page: { leads: [], total: 0, next_offset: null },
  },
  sides: {
    scope: "team",
    numbers: {
      inbound: { leads: 2, new: 2, to_call: 2, follow_ups: 0 },
      cold: { imported: 0, unworked: 0, attempted: 0 },
    },
  },
} as unknown as ServerLeads;

let host: HTMLDivElement;
let root: Root;
let asked: URLSearchParams[];

beforeEach(() => {
  forgetSideNumbers();
  window.localStorage.clear();
  asked = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://app.example.test");
      if (url.pathname.endsWith("/leads")) asked.push(url.searchParams);
      return new Promise<Response>(() => undefined);
    }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const open = async (href: string) => {
  query = href.split("?")[1]!;
  window.history.replaceState(null, "", href);
  await act(async () =>
    root.render(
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
            context: { personId: PERSON, sessionId: SESSION, tenantId: TENANT },
            workspaces: [
              {
                tenant_id: TENANT,
                kind: "organisation",
                name: "Fictional Homes",
                role: "owner",
                sales_xray_enabled: true,
              } as never,
            ],
            retry: () => {},
          }}
        >
          <LeadsRoute initial={seed} />
        </WorkspaceAccessContext.Provider>
      </InitialSessionProvider>,
    ),
  );
};
/** What the list of rows asked for last. */
const list = async () => {
  await vi.waitFor(() => expect(asked.length).toBeGreaterThan(0));
  return asked.at(-1)!;
};
const everyone = { person: null, course: null, source: null };

it.each<[string, Record<string, string>]>([
  ["unassigned", { scope: "unassigned" }],
  ["no_next_step", { due: "none" }],
  ["missed_promise", { due: "late" }],
])("asks for every open lead of %s", async (key, wanted) => {
  await open(leadsHref(key, everyone)!);
  const said = await list();
  expect(said.get("view")).toBe("all");
  expect(said.get("side")).toBe("inbound");
  for (const [name, value] of Object.entries(wanted))
    expect(said.get(name)).toBe(value);
});

it("asks for the ones nobody called yet, of one person and one course", async () => {
  await open(
    leadsHref("never_called", {
      person: "made-up-person",
      course: "Evening",
      source: null,
    })!,
  );
  const said = await list();
  expect(said.get("view")).toBe("to_call");
  expect(said.get("contact")).toBe("never");
  expect(said.get("owner")).toBe("made-up-person");
  expect(said.get("interest")).toBe("Evening");
});
