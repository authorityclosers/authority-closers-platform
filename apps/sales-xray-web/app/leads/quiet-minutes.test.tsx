// @vitest-environment happy-dom
/**
 * Leads open on a screen (23 Dec 2026): once a minute the app asks one light
 * question (pulse.ts), and the desk, the sides' numbers and the list are read
 * again only when something has changed, so a new lead still shows within the
 * minute; in the fifth quiet minute at the latest; and every minute, as before,
 * where the question has no answer.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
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
import { announceWorkspaceChange } from "../workspace-change";
import { LeadsRoute } from "./leads-page";
import type { ServerLeads } from "./leads-seed";
import { forgetSideNumbers } from "./side-numbers";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const PERSON = "fictional-person";
const SESSION = "fictional-session";
const TENANT = "fictional-workspace";
const MINUTE = 60 * 1000;
const NOW = new Date("2026-12-23T06:30:00Z");
const row = (i: number) => ({
  lead_id: `00000000-0000-4000-8000-00000000020${i}`,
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
  created_at: new Date(NOW.getTime() - 10 * MINUTE).toISOString(),
  attempts: 0,
  calls: 0,
});
let leads = [row(1)];
const desk = () => ({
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
    open: leads.length,
    new: leads.length,
    follow_up_due: 0,
    not_connected: 0,
    later_today: 0,
    unassigned: null,
  },
  queue: leads,
  call_mode: "phone",
  sandbox: false,
  generated_at: NOW.toISOString(),
});
const numbers = () => ({
  inbound: {
    leads: leads.length,
    new: leads.length,
    to_call: 1,
    follow_ups: 0,
  },
  cold: { imported: 0, unworked: 0, attempted: 0 },
});
const list = () => ({ leads, total: leads.length, next_offset: null });

let host: HTMLDivElement;
let root: Root;
let asked: string[] = [];
let mark: string | null = "one";
let refused = new Set<string>();

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  forgetSideNumbers();
  window.localStorage.clear();
  asked = [];
  leads = [row(1)];
  mark = "one";
  refused = new Set();
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const at = new URL(String(input), "https://app.example.test");
    const path = at.pathname.replace("/v1/lead-desk", "") || "/";
    asked.push(path);
    if (refused.has(path)) return Response.json({}, { status: 503 });
    if (path === "/") return Response.json(desk());
    if (path === "/sides") return Response.json(numbers());
    if (path === "/leads") return Response.json(list());
    if (path === "/pulse" && mark)
      return Response.json({
        mark,
        badge:
          at.searchParams.get("mark") === mark
            ? null
            : { overdue: 0, to_call: 1 },
        item: null,
      });
    return Response.json({ detail: "Not Found" }, { status: 404 });
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  announceWorkspaceChange("stayed");
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const count = (path: string) => asked.filter((each) => each === path).length;
const reads = () => [count("/"), count("/sides"), count("/leads")];
const pass = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
/** Minute after minute, as a screen left open lives them. */
async function minutes(count: number) {
  for (let i = 0; i < count; i++) await pass(MINUTE);
}
const names = () =>
  [...host.querySelectorAll("[data-lead-row]")].map(
    (each) => /Fictional prospect \d/.exec(each.textContent ?? "")?.[0],
  );

async function open() {
  const initial = {
    identity: JSON.stringify([PERSON, SESSION, TENANT]),
    desk: desk(),
    firstPage: { scope: "mine", page: list() },
    sides: { scope: "mine", numbers: numbers() },
  } as unknown as ServerLeads;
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
            context: {
              personId: PERSON,
              sessionId: SESSION,
              tenantId: TENANT,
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
      </InitialSessionProvider>,
    ),
  );
  await pass(5 * 1000);
}

it("reads the leads again when something has changed, and not in a quiet minute", async () => {
  await open();
  expect(names()).toEqual(["Fictional prospect 1"]);
  // The first minute can't know yet: everything once more, as before.
  await pass(MINUTE);
  const first = reads();
  expect(count("/pulse")).toBe(1);
  await minutes(3);
  expect(count("/pulse")).toBe(4);
  expect(reads()).toEqual(first);
  // A new lead: on the screen within the minute.
  leads = [row(1), row(2)];
  mark = "two";
  await pass(MINUTE);
  expect(names()).toEqual(["Fictional prospect 1", "Fictional prospect 2"]);
  expect(reads()).toEqual(first.map((value) => value + 1));
});

it("lets the clock go on in a quiet minute, and reads it all in the fifth", async () => {
  await open();
  await pass(MINUTE);
  const first = reads();
  expect(host.textContent).toContain("Waiting 11 min");
  await minutes(3);
  expect(host.textContent).toContain("Waiting 14 min");
  expect(reads()).toEqual(first);
  await minutes(2);
  expect(reads()).toEqual(first.map((value) => value + 1));
  // An hour with the page open and nothing new: twelve reads of each, not sixty.
  asked = [];
  await minutes(60);
  expect(count("/pulse")).toBe(60);
  expect(reads()).toEqual([12, 12, 12]);
});

it("reads every minute, as before, where the server doesn't know the question", async () => {
  mark = null;
  await open();
  const first = reads();
  await minutes(4);
  expect(reads()).toEqual(first.map((value) => value + 4));
  expect(count("/pulse")).toBe(1);
});

it.each(["/", "/sides", "/leads"])(
  "asks again the next minute after %s didn't come, though nothing changed",
  async (path) => {
    await open();
    await minutes(2);
    const before = reads();
    refused.add(path);
    mark = "two";
    await pass(MINUTE);
    refused.clear();
    await pass(MINUTE);
    expect(reads()).toEqual(before.map((value) => value + 2));
    await minutes(2);
    expect(reads()).toEqual(before.map((value) => value + 2));
  },
);
