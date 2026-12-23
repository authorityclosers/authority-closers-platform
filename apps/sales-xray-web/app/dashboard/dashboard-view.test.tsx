// @vitest-environment happy-dom
process.env.NEXT_PUBLIC_SX_SANDBOX_CARD = "1"; // the card is off on Home (owner, 15 Nov 2026); these tests keep it working
import { act, StrictMode, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { WorkspaceAccessContext } from "../workspace-access";
import type { SalesXrayWorkspace } from "../sales-xray-workspaces";
import { DashboardView as DashboardPage } from "./dashboard-view";
import { resetHomeReads } from "./home-load";
import { InitialSessionProvider } from "../initial-session";
import { setKeptStoreForTests, type KeptStore } from "../shell/kept-data";

/** The session the server read this document's data for. */
const SERVED = {
  identity: { person_id: "person-1", session_id: "session-1" },
  directory: { selected_tenant_id: "tenant-1" },
};

// Exercise the real dashboard reads without the shell's separate profile reads.
vi.mock("../shell/lightbox-shell", () => ({
  LightboxShell: ({ children }: { children: ReactNode }) => (
    <main>{children}</main>
  ),
}));

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
let fetchMock: ReturnType<typeof vi.fn>;
const signIn = vi.fn();
const base = "/v1/conversation/acquisition";

async function renderPage(
  authenticated: boolean,
  workspaces?: readonly SalesXrayWorkspace[],
  tenantId = "tenant-1",
) {
  await act(async () => {
    root.render(
      <WorkspaceAccessContext.Provider
        value={{
          status: authenticated ? "ready" : "unauthenticated",
          authenticated,
          ...(workspaces ? { workspaces } : {}),
          context: authenticated
            ? {
                personId: "person-1",
                sessionId: "session-1",
                tenantId,
              }
            : null,
          retry: () => {},
          requestAccountSignIn: signIn,
        }}
      >
        <DashboardPage />
      </WorkspaceAccessContext.Provider>,
    );
  });
}

beforeEach(() => {
  // Every case starts from nothing kept.
  resetHomeReads();
  setKeptStoreForTests(null);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  signIn.mockClear();
  fetchMock = vi
    .fn()
    .mockImplementation(
      async () =>
        new Response(JSON.stringify({ detail: "Not Found" }), { status: 404 }),
    );
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("skips all dashboard reads for guests and uses the existing sign-in action", async () => {
  await renderPage(false);
  expect(fetchMock).not.toHaveBeenCalled();
  expect(host.textContent).toContain("Sign in to see your dashboard");
  expect(host.textContent).not.toContain("Couldn't load");
  // Signed out, this is the public landing ("/" redirects here): the site's
  // footer stays. Signed-in pages never show it (owner, 10 Oct).
  const policyLinks = host.querySelectorAll<HTMLAnchorElement>(
    'nav[aria-label="Sales XRay policy pages"] a',
  );
  expect([...policyLinks].map((link) => link.getAttribute("href"))).toEqual([
    "/pricing",
    "/terms",
    "/privacy",
    "/refunds",
    "/delivery",
    "/contact",
  ]);
  const link = host.querySelector<HTMLAnchorElement>('a[href="/login"]')!;
  expect(link.textContent).toBe("Sign in");
  await act(async () => link.click());
  expect(signIn).toHaveBeenCalledOnce();
});

it("starts the four account reads after sign-in and preserves missing-route errors", async () => {
  await renderPage(false);
  await renderPage(true);
  expect(
    host.querySelector('nav[aria-label="Sales XRay policy pages"]'),
  ).toBeNull();
  expect(fetchMock.mock.calls.map(([path]) => path).sort()).toEqual(
    [
      "/submissions/summary",
      "/activity",
      "/session",
      // Owners and admins get each call's owner; others' lists are unchanged.
      "/submissions?include_owners=true&order=reports_first&include_summary=true&include_leads=true",
    ]
      .map((path) => base + path)
      .sort(),
  );
  expect(host.textContent).not.toContain("Sign in to see your dashboard");
  // Summary/activity keep their existing unavailable state; session/recents
  // keep their errors. A missing API must not become invented empty data.
  // No analysis numbers at all: one line says how to start (25 Oct 2026).
  expect(host.textContent).toContain(
    "Your call analysis shows here once a call is analysed.",
  );
  // Failed reads keep their skeletons and raise one corner card that retries.
  expect(host.textContent).not.toContain("Couldn't load");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "Some dashboard numbers could not load",
  );
});

it("aborts pending reads and removes the cards when the session signs out", async () => {
  fetchMock.mockImplementation(() => new Promise(() => {}));
  await renderPage(true);
  const signals = fetchMock.mock.calls.map(
    ([, init]) => init.signal as AbortSignal,
  );
  expect(signals).toHaveLength(4);
  expect(signals.every((signal) => !signal.aborted)).toBe(true);
  await renderPage(false);
  expect(signals.every((signal) => signal.aborted)).toBe(true);
  expect(host.textContent).toContain("Sign in to see your dashboard");
  expect(host.textContent).not.toContain("Calls analysed");
  expect(fetchMock).toHaveBeenCalledTimes(4);
});

it("explains a workspace without Sales XRay access instead of failing each card", async () => {
  fetchMock.mockImplementation(
    async () =>
      new Response(JSON.stringify({ detail: "Forbidden" }), { status: 403 }),
  );
  await renderPage(true);
  expect(host.textContent).toContain(
    "Sales XRay isn't on for this workspace yet",
  );
  expect(host.textContent).not.toContain("Couldn't load");
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(
    [...host.querySelectorAll("button")].some(
      (button) => button.textContent === "Switch account",
    ),
  ).toBe(true);
});

it.each([
  [
    {
      allowance_seconds: 6000,
      committed_seconds: 1800,
      available_seconds: 4200,
      unlimited: false,
    },
  ],
  [
    {
      allowance_seconds: 0,
      committed_seconds: 0,
      available_seconds: 0,
      unlimited: true,
    },
  ],
])(
  "never shows minutes on Home (owner, 19 Oct 2026) for %j",
  async (allowance) => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith("/session"))
        return new Response(JSON.stringify({ allowance }), { status: 200 });
      return new Response(JSON.stringify({ detail: "Not Found" }), {
        status: 404,
      });
    });

    await renderPage(true);

    expect(host.querySelector("#metric-minutes-left")).toBeNull();
    expect(host.textContent).not.toMatch(
      /Minutes left|min left|min used|Unlimited|Analysis time/i,
    );
  },
);

function routeReads(routes: Record<string, () => Response>) {
  fetchMock.mockImplementation(async (url: string) => {
    const path = url.replace(base, "");
    return (
      routes[path]?.() ??
      new Response(JSON.stringify({ detail: "Not Found" }), { status: 404 })
    );
  });
}

it("shows one Get started panel for a brand-new account instead of zero figures", async () => {
  routeReads({
    "/submissions/summary": () =>
      Response.json({
        total: 0,
        processing: 0,
        completed: 0,
        needs_attention: 0,
      }),
    "/submissions?include_owners=true&order=reports_first&include_summary=true&include_leads=true":
      () => Response.json({ submissions: [], next_cursor: null }),
    "/session": () =>
      Response.json({
        allowance: {
          allowance_seconds: 1800,
          committed_seconds: 0,
          available_seconds: 1800,
          unlimited: false,
        },
      }),
  });
  await renderPage(true);
  // A brand-new account: one welcome line and three one-tap steps (owner, #20).
  expect(host.querySelector("h2#first-run-title")?.textContent).toBe(
    "Welcome to Sales XRay. Start here.",
  );
  expect(host.querySelector('[aria-label="Dashboard figures"]')).toBeNull();
  expect(host.querySelectorAll("ol li")).toHaveLength(3);
  expect(
    host.querySelector('a[href="/leads?import=file"]')?.textContent,
  ).toContain("Add your leads");
});

it("says a failed read did not load instead of keeping a skeleton forever", async () => {
  routeReads({
    "/submissions/summary": () =>
      new Response(JSON.stringify({ detail: "Unavailable" }), { status: 503 }),
    "/submissions?include_owners=true&order=reports_first&include_summary=true&include_leads=true":
      () => Response.json({ submissions: [], next_cursor: null }),
  });
  await renderPage(true);
  const ready = host.querySelector("#metric-reports-ready")!;
  expect(ready.textContent).toContain("Not loaded");
  expect(ready.querySelector('[aria-hidden="true"]')).toBeNull();
  expect(host.textContent).toContain("Not loaded. It retries by itself.");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "Some dashboard numbers could not load",
  );
});

it("never paints Not loaded for reads cancelled by a re-run of the page effect", async () => {
  // Every read waits: StrictMode's first effect run is cancelled, and only
  // the second run's reads are answered, with a brand-new account's data.
  const bodies: Record<string, unknown> = {
    "/submissions/summary": {
      total: 0,
      processing: 0,
      completed: 0,
      needs_attention: 0,
    },
    "/submissions?include_owners=true&order=reports_first&include_summary=true&include_leads=true":
      {
        submissions: [],
        next_cursor: null,
      },
    "/session": {
      allowance: {
        allowance_seconds: 1800,
        committed_seconds: 0,
        available_seconds: 1800,
        unlimited: false,
      },
    },
  };
  const pending: Array<() => void> = [];
  fetchMock.mockImplementation(
    (url: string, init?: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("Aborted", "AbortError")),
        );
        const body = bodies[url.replace(base, "")];
        pending.push(() =>
          resolve(
            body
              ? Response.json(body)
              : new Response(JSON.stringify({ detail: "Not Found" }), {
                  status: 404,
                }),
          ),
        );
      }),
  );
  await act(async () => {
    root.render(
      <StrictMode>
        <WorkspaceAccessContext.Provider
          value={{
            status: "ready",
            authenticated: true,
            context: {
              personId: "person-1",
              sessionId: "session-1",
              tenantId: "tenant-1",
            },
            retry: () => {},
            requestAccountSignIn: signIn,
          }}
        >
          <DashboardPage />
        </WorkspaceAccessContext.Provider>
      </StrictMode>,
    );
  });
  expect(host.textContent).not.toContain("Not loaded");
  expect(host.querySelector('[role="alert"]')).toBeNull();
  await act(async () => pending.forEach((answer) => answer()));
  expect(host.textContent).not.toContain("Not loaded");
  expect(host.querySelector("h2#first-run-title")).not.toBeNull();
});

// Owner, 28 Oct 2026 (#71, #72): no call-analysis figures under an
// organisation's Home; Calls and Reports hold them.
it("keeps call-analysis figures off an organisation's Home", async () => {
  routeReads({
    "/submissions/summary": () =>
      Response.json({
        total: 9,
        processing: 1,
        completed: 7,
        needs_attention: 1,
      }),
    "/submissions?include_owners=true&order=reports_first&include_summary=true&include_leads=true":
      () => Response.json({ submissions: [], next_cursor: null }),
  });
  await act(async () => {
    root.render(
      <WorkspaceAccessContext.Provider
        value={{
          status: "ready",
          authenticated: true,
          context: {
            personId: "person-1",
            sessionId: "session-1",
            tenantId: "org-1",
          },
          workspaces: [
            {
              tenant_id: "org-1",
              kind: "organisation",
              name: "Fictional Org",
              role: "owner",
              sales_xray_enabled: true,
            },
          ],
          retry: () => {},
          requestAccountSignIn: signIn,
        }}
      >
        <DashboardPage />
      </WorkspaceAccessContext.Provider>,
    );
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(host.querySelector("#metric-analysed")).toBeNull();
  expect(host.querySelector("#metric-reports-ready")).toBeNull();
  expect(host.textContent).not.toContain("Your calls analysed per day");
  expect(host.textContent).not.toContain("Everyone in the organisation");
  // And reads none of what it does not show: only the saved calls, which the
  // Calls list then opens with.
  expect(
    fetchMock.mock.calls
      .map(([path]) => String(path))
      .filter((path) => path.startsWith(base)),
  ).toEqual([
    `${base}/submissions?include_owners=true&order=reports_first&include_summary=true&include_leads=true`,
  ]);
});

it("shows a rename made elsewhere in Recent calls at once", async () => {
  const id = "00000000-0000-4000-8000-000000000001";
  routeReads({
    "/submissions/summary": () =>
      Response.json({
        total: 1,
        processing: 0,
        completed: 1,
        needs_attention: 0,
      }),
    "/submissions?include_owners=true&order=reports_first&include_summary=true&include_leads=true":
      () =>
        Response.json({
          submissions: [
            {
              submission_id: id,
              created_at: "2026-10-09T06:30:00Z",
              duration_seconds: 300,
              state: "completed",
              has_report: true,
              display_name: "Old name",
              display_name_revision: 1,
            },
          ],
          next_cursor: null,
        }),
  });
  await renderPage(true);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  const list = () => host.querySelector('ul[aria-label="Recent calls"]');
  expect(list()?.textContent).toContain("Old name");
  await act(async () => {
    window.dispatchEvent(
      new CustomEvent("sales-xray:call-label", {
        detail: {
          submissionId: id,
          label: { displayName: "New name", revision: 2 },
        },
      }),
    );
  });
  expect(list()?.textContent).toContain("New name");
  // An older revision arriving late never undoes it.
  await act(async () => {
    window.dispatchEvent(
      new CustomEvent("sales-xray:call-label", {
        detail: {
          submissionId: id,
          label: { displayName: "Stale name", revision: 1 },
        },
      }),
    );
  });
  expect(list()?.textContent).toContain("New name");
});

it("arrives whole from the server's reads, without reading again", async () => {
  const summary = { total: 9, processing: 1, completed: 7, needs_attention: 1 };
  await act(async () => {
    root.render(
      <InitialSessionProvider value={SERVED}>
        <WorkspaceAccessContext.Provider
          value={{
            status: "ready",
            authenticated: true,
            context: {
              personId: "person-1",
              sessionId: "session-1",
              tenantId: "tenant-1",
            },
            retry: () => {},
            requestAccountSignIn: signIn,
          }}
        >
          <DashboardPage
            initial={{
              summary: { status: 200, body: summary },
              activity: { status: 404, body: null },
              allowance: {
                status: 200,
                body: {
                  allowance: {
                    allowance_seconds: 6000,
                    committed_seconds: 1800,
                    available_seconds: 4200,
                    unlimited: false,
                  },
                },
              },
              recent: {
                status: 200,
                body: { submissions: [], next_cursor: null },
              },
            }}
          />
        </WorkspaceAccessContext.Provider>
      </InitialSessionProvider>,
    );
  });
  // Shown at once (no skeleton) and nothing read again in the browser.
  expect(host.querySelector('[aria-busy="true"]')).toBeNull();
  expect(host.querySelector("#metric-reports-ready")?.textContent).toContain(
    "7",
  );
  // The allowance is read, never shown (owner, 19 Oct 2026).
  expect(host.textContent).not.toContain("70 min");
  expect(fetchMock).not.toHaveBeenCalled();
});

it("reads in the browser only what the server could not", async () => {
  await act(async () => {
    root.render(
      <InitialSessionProvider value={SERVED}>
        <WorkspaceAccessContext.Provider
          value={{
            status: "ready",
            authenticated: true,
            context: {
              personId: "person-1",
              sessionId: "session-1",
              tenantId: "tenant-1",
            },
            retry: () => {},
            requestAccountSignIn: signIn,
          }}
        >
          <DashboardPage
            initial={{
              summary: {
                status: 200,
                body: {
                  total: 0,
                  processing: 0,
                  completed: 0,
                  needs_attention: 0,
                },
              },
              activity: null,
              allowance: { status: 401, body: null },
              recent: {
                status: 200,
                body: { submissions: [], next_cursor: null },
              },
            }}
          />
        </WorkspaceAccessContext.Provider>
      </InitialSessionProvider>,
    );
  });
  expect(fetchMock.mock.calls.map(([path]) => path).sort()).toEqual(
    [`${base}/activity`, `${base}/session`].sort(),
  );
});

it("never seeds another session (signed in again in place) with the server's reads", async () => {
  await act(async () => {
    root.render(
      <InitialSessionProvider
        value={{
          ...SERVED,
          identity: { person_id: "person-1", session_id: "session-0" },
        }}
      >
        <WorkspaceAccessContext.Provider
          value={{
            status: "ready",
            authenticated: true,
            context: {
              personId: "person-1",
              sessionId: "session-1",
              tenantId: "tenant-1",
            },
            retry: () => {},
            requestAccountSignIn: signIn,
          }}
        >
          <DashboardPage
            initial={{
              summary: {
                status: 200,
                body: {
                  total: 9,
                  processing: 1,
                  completed: 7,
                  needs_attention: 1,
                },
              },
            }}
          />
        </WorkspaceAccessContext.Provider>
      </InitialSessionProvider>,
    );
  });
  expect(fetchMock.mock.calls.map(([path]) => path)).toContain(
    `${base}/submissions/summary`,
  );
});

it("explains the fictional AC Sandbox to its owner, with links to its views", async () => {
  fetchMock.mockImplementation(async (path: string) =>
    path === "/v1/organisation/sandbox"
      ? new Response(
          JSON.stringify({
            sandbox: true,
            businesses: 10,
            representatives: 60,
            calls: 3360,
            reports: 3360,
            outcomes: 3360,
            history_summaries: 177615,
            approved_at: "2026-10-11T20:48:00+00:00",
          }),
          { status: 200 },
        )
      : new Response(JSON.stringify({ detail: "Not Found" }), { status: 404 }),
  );
  await renderPage(true, [
    {
      tenant_id: "tenant-1",
      kind: "organisation",
      name: "AC Sandbox",
      role: "owner",
      sales_xray_enabled: true,
    },
  ]);
  expect(fetchMock.mock.calls.map(([path]) => path)).toContain(
    "/v1/organisation/sandbox",
  );
  expect(host.textContent).toContain("A made-up sales team");
  expect(host.textContent).toContain("3,360");
  expect(host.textContent).toContain("1,77,615");
  // Learnt after the first paint, it closes the page: it pushes nothing down
  // (robot 95650d5c, 1 Nov 2026).
  const card = host.querySelector('[aria-labelledby="sandbox-title"]');
  expect(card?.parentElement?.lastElementChild).toBe(card);
  const views = [
    ...host.querySelectorAll<HTMLAnchorElement>(
      'nav[aria-label="Sandbox views"] a',
    ),
  ].map((link) => link.getAttribute("href"));
  expect(views).toEqual([
    "/organisation/insights?range=all",
    "/coaching?view=team",
    "/settings/team",
    "/analysis/calls",
  ]);
});

it("asks nothing about a sandbox for a plain member or a personal workspace", async () => {
  await renderPage(true, [
    {
      tenant_id: "tenant-1",
      kind: "organisation",
      name: "A real team",
      role: "member",
      sales_xray_enabled: true,
    },
  ]);
  expect(fetchMock.mock.calls.map(([path]) => path)).not.toContain(
    "/v1/organisation/sandbox",
  );
  expect(host.textContent).not.toContain("A made-up sales team");
});

// Insights are for those who see the team (roles.ts "team.view"), Team
// coaching for those the server reads it for (team-coaching-access.ts): a
// member's sandbox card keeps only what is theirs to open.
it("offers a member no Team coaching or Insights from the sandbox card", async () => {
  // The member's desk and sides answer, so Home's sales block draws and the
  // card follows it (QA robot 474deee5, 9 Nov 2026); everything else waits.
  fetchMock.mockImplementation(async (path: string) =>
    path === "/v1/lead-desk"
      ? new Response(
          JSON.stringify({
            me: {
              person_id: "person-1",
              name: "asha",
              role: "member",
              can_manage: false,
            },
            numbers: {
              calls: 5,
              connected: 2,
              talk_seconds: 300,
              follow_ups_done: 1,
              new_assigned: 0,
            },
            counts: {
              open: 3,
              new: 1,
              follow_up_due: 0,
              not_connected: 0,
              later_today: 0,
              unassigned: null,
            },
            queue: [],
            call_mode: "phone",
            sandbox: true,
            generated_at: "2026-10-22T05:30:00Z",
          }),
        )
      : path.startsWith("/v1/lead-desk/sides")
        ? new Response("{}")
        : new Promise<Response>(() => {}),
  );
  await act(async () => {
    root.render(
      <InitialSessionProvider value={SERVED}>
        <WorkspaceAccessContext.Provider
          value={{
            status: "ready",
            authenticated: true,
            workspaces: [
              {
                tenant_id: "tenant-1",
                kind: "organisation",
                name: "AC Sandbox",
                role: "member",
                sales_xray_enabled: true,
              },
            ],
            context: {
              personId: "person-1",
              sessionId: "session-1",
              tenantId: "tenant-1",
            },
            retry: () => {},
            requestAccountSignIn: signIn,
          }}
        >
          <DashboardPage
            initial={{
              sandbox: {
                status: 200,
                body: {
                  sandbox: true,
                  businesses: 10,
                  representatives: 60,
                  calls: 3360,
                  reports: 3360,
                  outcomes: 3360,
                  history_summaries: 0,
                  approved_at: "2026-10-11T20:48:00+00:00",
                },
              },
            }}
          />
        </WorkspaceAccessContext.Provider>
      </InitialSessionProvider>,
    );
  });
  await vi.waitFor(() =>
    expect(host.textContent).toContain("A made-up sales team"),
  );
  const views = [
    ...host.querySelectorAll<HTMLAnchorElement>(
      'nav[aria-label="Sandbox views"] a',
    ),
  ].map((link) => link.getAttribute("href"));
  // People and All calls are the team's too: a member's card links nowhere
  // they can't open (persona QA, 31 Oct 2026).
  expect(views).toEqual([]);
});

it("shows the sandbox card from the server's read, from the first paint", async () => {
  fetchMock.mockImplementation(() => new Promise<Response>(() => {}));
  await act(async () => {
    root.render(
      <InitialSessionProvider value={SERVED}>
        <WorkspaceAccessContext.Provider
          value={{
            status: "ready",
            authenticated: true,
            context: {
              personId: "person-1",
              sessionId: "session-1",
              tenantId: "tenant-1",
            },
            retry: () => {},
            requestAccountSignIn: signIn,
          }}
        >
          <DashboardPage
            initial={{
              sandbox: {
                status: 200,
                body: {
                  sandbox: true,
                  businesses: 10,
                  representatives: 60,
                  calls: 3360,
                  reports: 3360,
                  outcomes: 3360,
                  history_summaries: 0,
                  approved_at: "2026-10-11T20:48:00+00:00",
                },
              },
            }}
          />
        </WorkspaceAccessContext.Provider>
      </InitialSessionProvider>,
    );
  });
  // There from the first paint, and at the page's end, its one place: put
  // first while Home's sales block was not yet known, it jumped to the end
  // when the block came (QA robot 474deee5, 9 Nov 2026).
  expect(host.textContent).toContain("A made-up sales team");
  const card = host.querySelector('[aria-labelledby="sandbox-title"]');
  const figures = host.querySelector('dl[aria-label="Dashboard figures"]');
  expect(card).not.toBeNull();
  expect(card?.parentElement?.lastElementChild).toBe(card);
  expect(
    figures === null ||
      Boolean(
        card!.compareDocumentPosition(figures) &
          Node.DOCUMENT_POSITION_PRECEDING,
      ),
  ).toBe(true);
});

// 23 Dec 2026: after a new start of the app a personal Home was an outline
// until its four reads had answered.
it("draws a personal Home as it was when the app starts again, for that company alone", async () => {
  type Kept = Awaited<ReturnType<KeptStore["all"]>>[number];
  const disk = new Map<string, Kept>();
  const start = async () => {
    await act(async () => root.render(null));
    resetHomeReads();
    setKeptStoreForTests({
      all: async () => [...disk.values()],
      put: async (entry) => {
        disk.set(`${entry.owner} ${entry.name}`, entry);
      },
      drop: async (entries) => {
        for (const { owner, name } of entries) disk.delete(`${owner} ${name}`);
      },
      clear: async () => disk.clear(),
    });
  };
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-23T18:00:00+05:30"));
  await start();
  routeReads({
    "/submissions/summary": () =>
      Response.json({
        total: 9,
        processing: 1,
        completed: 7,
        needs_attention: 1,
      }),
    "/activity": () =>
      Response.json({
        timezone: "Asia/Kolkata",
        analysed_last_30_days: 41,
        analysed_previous_30_days: 30,
        days: Array.from({ length: 30 }, (_, back) => ({
          date: new Date(Date.UTC(2026, 10, 24 + back))
            .toISOString()
            .slice(0, 10),
          analysed: back === 29 ? 12 : 1,
          analysed_seconds: 300,
        })),
      }),
    "/session": () =>
      Response.json({
        allowance: {
          allowance_seconds: 6000,
          committed_seconds: 1800,
          available_seconds: 4200,
          unlimited: false,
        },
      }),
    "/submissions?include_owners=true&order=reports_first&include_summary=true&include_leads=true":
      () =>
        Response.json({
          submissions: [
            {
              submission_id: "00000000-0000-4000-8000-000000000001",
              created_at: "2026-12-23T06:30:00Z",
              duration_seconds: 300,
              state: "completed",
              has_report: true,
              display_name: "Asha about the flat",
              display_name_revision: 1,
            },
          ],
          next_cursor: null,
        }),
  });
  await renderPage(true);
  await vi.waitFor(() =>
    expect(host.textContent).toContain("Asha about the flat"),
  );
  const before = host.textContent;
  expect(before).toContain("41");
  expect(before).toContain("1 call needs a look");

  // Nothing has answered yet: the page stands as it was.
  fetchMock.mockImplementation(() => new Promise<Response>(() => {}));
  await start();
  await renderPage(true);
  expect(host.textContent).toBe(before);
  expect(host.querySelector('[aria-busy="true"]')).toBeNull();
  // The reads behind it fail: it stands, and says so.
  fetchMock.mockImplementation(async () => new Response("{}", { status: 503 }));
  await start();
  await renderPage(true);
  await vi.waitFor(() =>
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "Some dashboard numbers could not load",
    ),
  );
  expect(host.textContent).toContain("Asha about the flat");
  // The next India day waits for its own numbers.
  fetchMock.mockImplementation(() => new Promise<Response>(() => {}));
  vi.setSystemTime(new Date("2026-12-24T07:00:00+05:30"));
  await start();
  await renderPage(true);
  expect(host.textContent).not.toContain("41");
  // Another company never sees any of it.
  vi.setSystemTime(new Date("2026-12-23T19:00:00+05:30"));
  await start();
  await renderPage(true, undefined, "tenant-2");
  expect(host.textContent).not.toContain("41");
  expect(host.textContent).not.toContain("Asha about the flat");
  expect(disk.size).toBe(0);
  vi.useRealTimers();
});
