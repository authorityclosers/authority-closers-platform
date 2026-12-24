import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { PerformanceRoute } from "./performance-page";
import { WorkspaceAccessContext } from "../workspace-access";

vi.mock("../acquisition-shell", () => ({
  AcquisitionShell: ({ children }: { children: React.ReactNode }) => (
    <main>{children}</main>
  ),
}));
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
  vi.unstubAllGlobals();
});

it.each([false, true])(
  "keeps the period and existing sections before coverage (visual=%s)",
  async (visual) => {
    const side = {
      attempted: 0,
      connected: 0,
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
      late: 0,
      missed_calls: 0,
      not_called_back: 0,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (input) => {
        if (String(input).endsWith("/coverage"))
          return Response.json({
            periods: [7, 30, 90].map((days) => ({
              days,
              answered: 4,
              found: 0,
              rate: 0,
            })),
            notes: {
              unmatched_calls: 1,
              dials_without_outcome: 2,
              no_sync_24h: false,
            },
            truncated: false,
          });
        if (String(input).includes("/performance/sellers"))
          return Response.json({
            days: 1,
            start: "2026-12-04T00:00:00Z",
            end: "2026-12-04T12:00:00Z",
            // A manager's Growth says it beside each seller instead (below).
            team: !visual,
            sellers: [],
            inbound: side,
            cold: side,
            missing_recordings: 0,
          });
        return new Response("{}", { status: 404 });
      }),
    );
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () =>
      root.render(
        <WorkspaceAccessContext.Provider
          value={{
            status: "ready",
            authenticated: true,
            context: {
              personId: "fictional-member",
              tenantId: "fictional-workspace",
              sessionId: "fictional-session",
            },
            retry: () => {},
          }}
        >
          <PerformanceRoute
            title={visual ? "My Growth" : "Performance"}
            visual={visual}
          />
        </WorkspaceAccessContext.Provider>,
      ),
    );
    const coverage = [...host.querySelectorAll("h2")].find(
      (h) => h.textContent === "Your recordings found",
    )!;
    expect(coverage).toBeDefined();
    const period = host.querySelector(
      '[role="group"][aria-label="Growth for"]',
    );
    expect(period).not.toBeNull();
    expect(
      period!.compareDocumentPosition(coverage) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    const previous = visual
      ? host.querySelector('[aria-label="From calls to meetings"]')!
      : [...host.querySelectorAll("h3")].find(
          (h) => h.textContent === "Needs attention",
        )!;
    expect(previous).toBeDefined();
    expect(
      previous.compareDocumentPosition(coverage) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // Nothing stands under it.
    expect(host.querySelector("main")?.lastElementChild?.lastElementChild).toBe(
      coverage.closest("[data-panel]"),
    );
    expect(host.textContent).toContain("Recording found · 7 days 0% (0 of 4)");
  },
);

// 23 Dec 2026: Growth's outline is taller than its page, so the recordings
// panel under it stood below the screen and jumped up with the numbers.
it("reads the recordings at once, and shows them with the page's numbers", async () => {
  let numbers: (value: Response) => void = () => {};
  const asked: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input) => {
      asked.push(String(input));
      if (String(input).includes("/performance/sellers"))
        return new Promise<Response>((done) => {
          numbers = done;
        });
      return new Response("{}", { status: 404 });
    }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      <WorkspaceAccessContext.Provider
        value={{
          status: "ready",
          authenticated: true,
          context: {
            personId: "fictional-member",
            tenantId: "fictional-workspace-2",
            sessionId: "fictional-session-2",
          },
          retry: () => {},
        }}
      >
        <PerformanceRoute />
      </WorkspaceAccessContext.Provider>,
    ),
  );
  // The older address, a past month's too, goes by the page's one name.
  expect(host.querySelector("h1")?.textContent).toBe("Growth");
  expect(host.textContent).not.toContain("Performance");
  const foot = () => host.querySelector("[data-growth-foot]")!;
  expect(asked.some((address) => address.endsWith("/coverage"))).toBe(true);
  expect(foot().getAttribute("data-growth-foot")).toBe("waits");
  await act(async () => numbers(new Response("{}", { status: 503 })));
  await vi.waitFor(() =>
    expect(foot().getAttribute("data-growth-foot")).toBe(""),
  );
});
