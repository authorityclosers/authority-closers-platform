// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/organisation/insights",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("../../acquisition-shell", () => ({
  AcquisitionShell: ({ children }: { children: React.ReactNode }) => (
    <main>{children}</main>
  ),
}));
vi.mock("../../notice-center", () => ({
  notify: vi.fn(),
  dismissNotice: vi.fn(),
}));

import { resetBrandingForTests } from "../../shell/branding-store";
import { WorkspaceAccessContext } from "../../workspace-access";
import { DEFAULT_FILTERS, INSIGHTS_PATH } from "./insights-data";
import { InsightsPage } from "./insights-page";
import type { InsightsSeed } from "./insights-view";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const TENANT = "00000000-0000-4000-8000-000000000004";

let root: Root;
let host: HTMLDivElement;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  fetchMock = vi
    .fn()
    .mockImplementation(
      async () => new Response(JSON.stringify({}), { status: 404 }),
    );
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  resetBrandingForTests();
});

async function render(role: "member" | "viewer", initial: InsightsSeed = null) {
  await act(async () =>
    root.render(
      <WorkspaceAccessContext.Provider
        value={{
          status: "ready",
          authenticated: true,
          context: { personId: "p", sessionId: "s", tenantId: TENANT },
          workspaces: [
            {
              tenant_id: TENANT,
              kind: "organisation",
              name: "Fictional Homes",
              role,
              sales_xray_enabled: true,
            },
          ],
          retry: () => {},
        }}
      >
        <InsightsPage
          filters={DEFAULT_FILTERS}
          view="overview"
          initial={initial}
          initialCalls={initial}
        />
      </WorkspaceAccessContext.Provider>,
    ),
  );
}

const insightsReads = () =>
  fetchMock.mock.calls.filter(([url]) => String(url).startsWith(INSIGHTS_PATH));

// Insights are the team's figures (roles.ts "team.view"): a Seller who follows
// a link here reads a calm line with a way back, never a 403, and nothing of
// the team's is read.
it("shows a Seller a calm line with a way back, and reads no Insights", async () => {
  await render("member");
  expect(host.textContent).toContain(
    "Only owners and managers can see Insights",
  );
  const back = [...host.querySelectorAll<HTMLAnchorElement>("a")].find(
    (link) => link.textContent === "Back to Results",
  );
  expect(back?.getAttribute("href")).toBe("/reports");
  expect(
    [
      ...host.querySelectorAll<HTMLAnchorElement>(
        'nav[aria-label="Organisation"] a',
      ),
    ].map((link) => link.textContent),
  ).not.toContain("Insights");
  expect(insightsReads()).toEqual([]);
});

it("reads Insights for a Viewer, who sees the team", async () => {
  await render("viewer");
  expect(host.textContent).not.toContain(
    "Only owners and managers can see Insights",
  );
  expect(insightsReads().length).toBeGreaterThan(0);
});

it.each([
  "/organisation/insights",
  // As the phone apps have it.
  "/organisation/insights/",
])(
  "comes back from a call on the filters and the view chosen there: %s",
  async (place) => {
    // The page starts again on what it first opened with; the address has more.
    const asked = "?range=30d&outcome=won&view=calls";
    const chosen = `/organisation/insights${asked}`;
    window.history.replaceState({ sxStep: 4 }, "", `${place}${asked}`);
    try {
      await render("viewer");
      expect(insightsReads().map(([url]) => String(url))).toEqual([
        `${INSIGHTS_PATH}?range=30d&outcome=won`,
        `${INSIGHTS_PATH}/calls?range=30d&outcome=won`,
      ]);
      expect(`${window.location.pathname}${window.location.search}`).toBe(
        chosen,
      );
      expect(window.history.state).toEqual({ sxStep: 4 });
    } finally {
      window.history.replaceState(null, "", "/");
    }
  },
);

it("keeps the address's filters on Back when the server's first read is there", async () => {
  // What the page first opened with has its figures; the address has more.
  const chosen = "/organisation/insights?range=30d&outcome=won&view=calls";
  window.history.replaceState({ sxStep: 4 }, "", chosen);
  try {
    await render("viewer", { status: 200, body: {} });
    expect(`${window.location.pathname}${window.location.search}`).toBe(chosen);
    expect(window.history.state).toEqual({ sxStep: 4 });
    expect(insightsReads().map(([url]) => String(url))).toEqual([
      `${INSIGHTS_PATH}?range=30d&outcome=won`,
      `${INSIGHTS_PATH}/calls?range=30d&outcome=won`,
    ]);
  } finally {
    window.history.replaceState(null, "", "/");
  }
});
