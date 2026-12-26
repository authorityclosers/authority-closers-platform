// @vitest-environment happy-dom
/**
 * A plain /leads drawn on the server (leads-server.ts): with the desk, the
 * first page and the sides' numbers the server read, the rows are in the
 * page's HTML, so a phone sees them before the app's scripts have arrived
 * (13 Dec 2026: on 4G the rows came only ~3 s in, after the scripts, the
 * sides' read and the list). The browser then takes over those same rows.
 */
import { act } from "react";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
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
import { askForBlankLead } from "./leads-client";
import { LeadsRoute } from "./leads-page";
import type { ServerLeads } from "./leads-seed";
import { forgetSideNumbers } from "./side-numbers";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const PERSON = "fictional-person";
const SESSION = "fictional-session";
const TENANT = "fictional-workspace";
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
        context: { personId: PERSON, sessionId: SESSION, tenantId: TENANT },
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

it("draws the first rows on the server when it read the sides' numbers too", () => {
  const html = renderToString(page(seed({ scope: "mine", numbers })));
  expect(rows(html)).toBe(2);
  expect(html).toContain("Fictional prospect 1");
});

it("draws only the outline without them, or with another scope's (the browser reads them, as before)", () => {
  expect(rows(renderToString(page(seed(null))))).toBe(0);
  expect(rows(renderToString(page(seed({ scope: "team", numbers }))))).toBe(0);
});

it("the browser takes over the server's rows without redrawing them, then reads the sides afresh", async () => {
  const html = renderToString(page(seed({ scope: "mine", numbers })));
  host.innerHTML = html;
  const shown = host.querySelector("[data-lead-row]");
  const errors: unknown[] = [];
  await act(async () => {
    root = hydrateRoot(host, page(seed({ scope: "mine", numbers })), {
      onRecoverableError: (error) => errors.push(error),
    });
  });
  expect(errors).toEqual([]);
  expect(host.querySelectorAll("[data-lead-row]")).toHaveLength(2);
  // The same element: hydrated, not drawn again.
  expect(host.querySelector("[data-lead-row]")).toBe(shown);
  // A fresh read still goes (its bell lines, the numbers now).
  expect(
    asked.some((url) => url.includes("/v1/lead-desk/sides?scope=mine")),
  ).toBe(true);
});

it("opens the empty Add lead form from Home's link, once, and cleans the address", async () => {
  window.history.replaceState(null, "", "/leads#add=lead");
  root = createRoot(host);
  await act(async () => {
    root!.render(page(seed({ scope: "mine", numbers })));
  });
  // The form's code is fetched when it is first asked for.
  await vi.waitFor(
    async () => {
      await act(async () => undefined);
      expect(
        document.querySelectorAll("dialog[open], [role=dialog]"),
      ).toHaveLength(1);
    },
    { timeout: 10_000 },
  );
  expect(document.body.textContent).toContain("Add lead");
  expect(window.location.hash).toBe("");
}, 15_000);

it("takes over the rows when the minute turns between the server's draw and the browser's", async () => {
  const fresh = (): ServerLeads => {
    const made = seed({ scope: "mine", numbers });
    const waiting = {
      ...row(1),
      side: "inbound",
      created_at: "2026-12-12T06:24:30Z",
    };
    return {
      ...made,
      desk: { ...made.desk, queue: [waiting] },
      firstPage: {
        scope: "mine",
        page: { leads: [waiting], total: 1, next_offset: null },
      },
    } as unknown as ServerLeads;
  };
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime("2026-12-12T06:30:00Z");
    host.innerHTML = renderToString(page(fresh()));
    expect(host.textContent).toContain("5 min");
    const errors: unknown[] = [];
    vi.setSystemTime("2026-12-12T06:31:00Z");
    await act(async () => {
      root = hydrateRoot(host, page(fresh()), {
        onRecoverableError: (error) => errors.push(error),
      });
    });
    expect(errors).toEqual([]);
    // Then this phone's own clock, at once.
    expect(host.textContent).toContain("6 min");
    expect(host.textContent).not.toContain("5 min");
  } finally {
    vi.useRealTimers();
  }
});

it("opens the empty Add lead form once when the set-up asked for it", async () => {
  window.history.replaceState(null, "", askForBlankLead());
  expect(window.location.hash).toBe("");
  const dialogs = () =>
    document.querySelectorAll("dialog[open], [role=dialog]").length;
  root = createRoot(host);
  await act(async () => {
    root!.render(page(seed({ scope: "mine", numbers })));
  });
  await vi.waitFor(async () => {
    await act(async () => undefined);
    expect(dialogs()).toBe(1);
  });
  // Leads again, later in the same visit: no form.
  await act(async () => root!.unmount());
  root = createRoot(host);
  await act(async () => {
    root!.render(page(seed({ scope: "mine", numbers })));
  });
  await act(async () => new Promise((done) => setTimeout(done, 50)));
  expect(dialogs()).toBe(0);
});
