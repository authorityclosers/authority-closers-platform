import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { setKeptStoreForTests } from "../../shell/kept-data";
import { resetHomeReads } from "../../dashboard/home-load";
import { WorkspaceAccessContext } from "../../workspace-access";
import type { SalesXrayWorkspace } from "../../sales-xray-workspaces";
import { TeamRoute } from "./team-page";

vi.mock("next/navigation", () => ({
  usePathname: () => "/organisation/team",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("../../acquisition-shell", () => ({
  AcquisitionShell: ({ children }: { children: React.ReactNode }) => children,
}));

const TENANT = "33333333-3333-4333-8333-333333333333";
const ME = "11111111-1111-4111-8111-111111111111";
const id = (n: number) =>
  `22222222-2222-4222-8222-${String(n).padStart(12, "0")}`;

type Person = { calls?: number; late?: number; name?: string };
let people: Person[];
let targets: unknown[];
let failing: Set<string>;
let calls: { url: string; method: string; body: unknown }[];
let host: HTMLDivElement;
let root: Root;

const side = (calls = 0, late = 0) => ({
  attempted: calls,
  connected: Math.floor(calls / 2),
  talk_seconds: 0,
  leads_attempted: 0,
  reached: 0,
  interested: 0,
  meetings: 0,
  won: 0,
  worked_interested: 0,
  backlog: 0,
  eligible: 0,
  first_call_minutes: null,
  late,
  missed_calls: 0,
  not_called_back: 0,
});

function answer(path: string): unknown {
  if (path.startsWith("/v1/lead-desk/performance/sellers"))
    return {
      days: 1,
      start: "2026-12-23",
      end: "2026-12-23",
      team: true,
      sellers: people.map((person, index) => ({
        person_id: id(index),
        name: person.name ?? `Seller ${index}`,
        inbound: side(person.calls, person.late),
        cold: side(),
        breaks: [],
        unplanned_break_minutes: 0,
        first_call_at: null,
        last_call_at: person.calls ? new Date().toISOString() : null,
        tasks_late: 0,
        missing_recordings: 0,
      })),
      inbound: side(),
      cold: side(),
      missing_recordings: 0,
    };
  if (path === "/v1/lead-desk/targets/team") return { sellers: targets };
  if (path === "/v1/lead-desk/team")
    return {
      reps: people.map((person, index) => ({
        person_id: id(index),
        name: person.name ?? `Seller ${index}`,
        role: "member",
        on_leave: false,
      })),
      settings: { revision: 1, work_hours: null },
      by_stage: {},
      by_source: {},
    };
  if (path === "/v1/lead-desk/owner-alerts")
    return {
      first_call: false,
      missed_call: false,
      no_follow_up: false,
      seller_idle: false,
      first_call_minutes: 5,
      first_call_by_target: false,
      work_hours: true,
      summary_days: [],
      phones: 1,
    };
  return {};
}

const goal = (index: number, value: number, done: number) => ({
  person_id: id(index),
  targets: [{ metric: "calls", period: "day", value }],
  progress: [
    {
      metric: "calls",
      period: "day",
      target: value,
      done,
      pace: 0.5,
      expected: value / 2,
      behind: false,
      short: 0,
    },
  ],
});

beforeEach(() => {
  people = [];
  targets = [];
  failing = new Set();
  calls = [];
  resetHomeReads();
  setKeptStoreForTests(null);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      calls.push({
        url,
        method,
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      if ([...failing].some((part) => url.includes(part)))
        return new Response("{}", { status: 503 });
      return new Response(JSON.stringify(answer(url)), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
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

async function show(role: SalesXrayWorkspace["role"]) {
  await act(async () =>
    root.render(
      <WorkspaceAccessContext.Provider
        value={{
          status: "ready",
          authenticated: true,
          context: { personId: ME, sessionId: "s-1", tenantId: TENANT },
          workspaces: [
            {
              tenant_id: TENANT,
              name: "Example Homes",
              kind: "organisation",
              role,
            } as SalesXrayWorkspace,
          ],
          retry: () => undefined,
        }}
      >
        <TeamRoute />
      </WorkspaceAccessContext.Provider>,
    ),
  );
  await act(async () => {
    await new Promise((done) => setTimeout(done, 20));
  });
}
const button = (words: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) =>
      item.textContent?.trim() === words ||
      item.getAttribute("aria-label") === words,
  );
const desk = () => calls.filter((call) => call.url.includes("/lead-desk/"));

it.each(["owner", "admin", "manager"] as const)(
  "shows %s one row a seller, each opening that seller's page",
  async (role) => {
    people = [{ calls: 12, name: "Asha Example" }, { name: "Ravi Example" }];
    await show(role);
    const rows = [
      ...host.querySelectorAll<HTMLAnchorElement>(
        'a[href^="/organisation/people/"]',
      ),
    ];
    expect(rows.map((row) => row.getAttribute("href"))).toEqual(
      expect.arrayContaining([
        `/organisation/people/${id(0)}`,
        `/organisation/people/${id(1)}`,
      ]),
    );
    expect(host.textContent).toContain("12 calls today");
    expect(host.querySelector('[aria-label="Daily summary at 7 PM"]')).not.toBe(
      null,
    );
  },
);

it.each(["member", "viewer", "finance"] as const)(
  "tells %s calmly whose page it is, and reads nothing",
  async (role) => {
    people = [{ calls: 12 }];
    await show(role);
    expect(host.textContent).toContain("for whoever leads the team");
    expect(desk()).toEqual([]);
    // In the page's own card, not a line lost on a wide screen; who works
    // leads goes on to their own day.
    expect(host.querySelector("section h2")?.textContent).toContain(
      "whoever leads the team",
    );
    expect(
      host
        .querySelector('[data-sx-feature="team_own_day"]')
        ?.getAttribute("href") ?? null,
    ).toBe(role === "member" ? `/organisation/people/${ME}` : null);
  },
);

it("sets everyone's daily calls in a tap and Save", async () => {
  people = [{ calls: 3 }, {}, {}];
  await show("manager");
  await act(async () => button("Set daily targets")!.click());
  expect(button("Save")!.disabled).toBe(true);
  await act(async () => button("Calls a day: 40")!.click());
  await act(async () => button("Save")!.click());
  const write = calls.find((call) => call.method === "PUT")!;
  expect(write.url).toBe("/v1/lead-desk/targets/team");
  expect(write.body).toMatchObject({
    person_ids: expect.arrayContaining([id(0), id(1), id(2)]),
    targets: [{ metric: "calls", period: "day", value: 40 }],
  });
});

it("shows the calls against the target, and the late follow-ups", async () => {
  people = [{ calls: 18, late: 4 }];
  targets = [goal(0, 40, 18)];
  await show("manager");
  expect(host.textContent).toContain("18 of 40");
  expect(host.textContent).toContain("4 late follow-ups");
  expect(host.textContent).toContain("Need your help");
});

it("never shows a bare 0 on a day nobody has called", async () => {
  people = [{}, {}, {}];
  await show("owner");
  expect(host.textContent).toContain("No calls yet today");
  expect(
    [...host.querySelectorAll("strong, b, small")].map((item) =>
      item.textContent?.trim(),
    ),
  ).not.toContain("0");
});

it("asks an owner to invite, and a manager who can't, only says it", async () => {
  await show("owner");
  expect(host.querySelector('a[href="/settings/team?invite=1"]')).not.toBe(
    null,
  );
  await show("manager");
  expect(host.querySelector('a[href="/settings/team?invite=1"]')).toBe(null);
  expect(host.textContent).toContain("once they join");
});

it("shows the first fifteen of sixty, and the rest on a tap", async () => {
  people = Array.from({ length: 60 }, () => ({ calls: 5 }));
  await show("manager");
  const rows = () =>
    host.querySelectorAll('a[href^="/organisation/people/"]').length;
  expect(rows()).toBe(15);
  await act(async () => button("Show all 60")!.click());
  expect(rows()).toBe(60);
});

it("keeps the day on the screen when the targets don't load", async () => {
  people = [{ calls: 7 }];
  failing.add("/targets/team");
  await show("manager");
  expect(host.textContent).toContain("7 calls today");
  expect(button("Set daily targets")).toBeUndefined();
});

it("offers another try when the day itself doesn't load", async () => {
  people = [{ calls: 7 }];
  failing.add("/performance/sellers");
  await show("manager");
  expect(host.textContent).toContain("The team didn't load.");
  failing.clear();
  await act(async () => button("Try again")!.click());
  await act(async () => {
    await new Promise((done) => setTimeout(done, 20));
  });
  expect(host.textContent).toContain("7 calls today");
});

it("sends another number as another request after an answer was lost", async () => {
  people = [{ calls: 3 }];
  await show("manager");
  await act(async () => button("Set daily targets")!.click());
  failing.add("/targets/team");
  const save = async () => {
    await act(async () => button("Save")!.click());
    await act(async () => {
      await new Promise((done) => setTimeout(done, 20));
    });
  };
  await act(async () => button("Calls a day: 40")!.click());
  await save();
  // The same number again is the same request.
  await save();
  await act(async () => button("Calls a day: 60")!.click());
  await save();
  const ids = calls
    .filter((call) => call.method === "PUT")
    .map((call) => (call.body as { command_id: string }).command_id);
  expect(ids).toHaveLength(3);
  expect(ids[1]).toBe(ids[0]);
  expect(ids[2]).not.toBe(ids[0]);
});
