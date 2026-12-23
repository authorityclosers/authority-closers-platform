/**
 * The phone's top bar has its final shape while the app is still checking who
 * is here, so the page under it never moves when the answer comes; and Ask
 * Dipak's own head is there from the first frame, where its home has one.
 */
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const place = vi.hoisted(() => ({ path: "/growth" }));
vi.mock("next/navigation", async (original) => ({
  ...(await original<object>()),
  usePathname: () => place.path,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

import { AcquisitionShell } from "../acquisition-shell";
import {
  WorkspaceAccessProvider,
  type WorkspaceAccessValue,
} from "../workspace-access";
import { opensAskHome } from "../ask-dipak/ask-dipak-outline";
import { RouteLoading } from "./route-loading";
import { noteAsked } from "./screen-transition";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise<Response>(() => undefined)),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  noteAsked("");
  vi.unstubAllGlobals();
});

const CHECKING: WorkspaceAccessValue = {
  status: "loading",
  authenticated: null,
  context: null,
  retry: () => {},
};
const HERE: WorkspaceAccessValue = {
  status: "ready",
  authenticated: true,
  context: { personId: "p", sessionId: "s", tenantId: "org-one" },
  workspaces: [
    {
      tenant_id: "org-one",
      kind: "organisation",
      name: "Cedar Studio",
      role: "owner",
      sales_xray_enabled: true,
    },
  ],
  retry: () => {},
};
const show = (access: WorkspaceAccessValue, page: ReactNode) =>
  act(async () =>
    root.render(
      <WorkspaceAccessProvider value={access}>{page}</WorkspaceAccessProvider>,
    ),
  );
const bar = () => host.querySelector("header[data-pull-bar]");
/** The places on the bar's right; a closed sheet beside them takes none. */
const inBar = () =>
  Array.from(bar()?.lastElementChild?.children ?? []).filter(
    (item) => item.tagName !== "DIALOG",
  );

for (const [path, name] of [
  ["/growth", null],
  ["/settings/team", "Settings"],
] as const)
  it(`keeps one bar on ${path} before and after the session is known`, async () => {
    place.path = path;
    await show(
      CHECKING,
      <AcquisitionShell authenticated={false} loading>
        <p>Page</p>
      </AcquisitionShell>,
    );
    expect(bar()?.hasAttribute("data-home")).toBe(true);
    const before = inBar();
    // A page one step down says its name, with Back, from the start.
    if (name)
      expect(bar()?.querySelector("[data-phone-title]")?.textContent).toBe(
        name,
      );
    // Nobody is named before the answer.
    expect(bar()?.textContent).not.toContain("Cedar");
    await show(
      HERE,
      <AcquisitionShell authenticated>
        <p>Page</p>
      </AcquisitionShell>,
    );
    expect(bar()?.hasAttribute("data-home")).toBe(true);
    expect(inBar()).toHaveLength(before.length);
  });

it("leaves a report's bar as it opens, and a signed-out visitor's as it is", async () => {
  place.path = "/analysis/calls/7a5c1f0e-0000-4000-8000-000000000001";
  await show(
    CHECKING,
    <AcquisitionShell authenticated={false} loading>
      <p>Report</p>
    </AcquisitionShell>,
  );
  expect(bar()?.hasAttribute("data-home")).toBe(false);
  place.path = "/growth";
  await show(
    { ...CHECKING, status: "unauthenticated", authenticated: false },
    <AcquisitionShell authenticated={false}>
      <p>Welcome</p>
    </AcquisitionShell>,
  );
  expect(bar()?.hasAttribute("data-home")).toBe(false);
});

it("opens Ask Dipak on his home's own head, and a lesson under the bar", async () => {
  expect(opensAskHome("/ask-dipak")).toBe(true);
  expect(opensAskHome("/ask-dipak/?view=history")).toBe(true);
  expect(opensAskHome("/ask-dipak?lesson=PB03")).toBe(false);
  expect(opensAskHome("/ask-dipak?view=missions#top")).toBe(false);
  place.path = "/growth";
  const outline = () => host.querySelector("[data-ask-outline]");
  noteAsked("/ask-dipak");
  await show(HERE, <RouteLoading pathname="/ask-dipak" />);
  expect(outline()).not.toBeNull();
  // A new outline for each press: the lesson's keeps the workspace's bar.
  noteAsked("/ask-dipak?lesson=PB03");
  await show(HERE, <RouteLoading key="lesson" pathname="/ask-dipak" />);
  expect(outline()).toBeNull();
  // Another link pressed before: his home, as nearly every way in is.
  noteAsked("/leads");
  await show(HERE, <RouteLoading key="other" pathname="/ask-dipak" />);
  expect(outline()).not.toBeNull();
  // A cold start on a lesson: the address says so.
  window.history.replaceState(null, "", "/ask-dipak?lesson=PB03");
  await show(HERE, <RouteLoading key="cold" pathname="/ask-dipak" />);
  expect(outline()).toBeNull();
  window.history.replaceState(null, "", "/");
});
