// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const recents = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("../dashboard/dashboard-data", async (real) => ({
  ...(await real<typeof import("../dashboard/dashboard-data")>()),
  readRecentCalls: recents.read,
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a {...props} href={href}>
      {children}
    </a>
  ),
}));

import { AcquisitionShell } from "../acquisition-shell";
import {
  WorkspaceAccessProvider,
  type WorkspaceAccessValue,
} from "../workspace-access";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const HERE: WorkspaceAccessValue = {
  status: "ready",
  authenticated: true,
  context: { personId: "p", sessionId: "s", tenantId: "org-one" },
  workspaces: [
    {
      tenant_id: "org-one",
      kind: "organisation",
      name: "Fictional Homes",
      role: "owner",
      sales_xray_enabled: true,
    },
  ],
  retry: () => {},
};
const NOBODY: WorkspaceAccessValue = {
  ...HERE,
  status: "unauthenticated",
  authenticated: false,
  context: null,
  workspaces: [],
};

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  // Recents reads nothing under test.
  vi.stubEnv("NODE_ENV", "production");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}", { status: 503 })),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  recents.read.mockReset();
});

const mount = (access: WorkspaceAccessValue) =>
  act(async () =>
    root.render(
      <WorkspaceAccessProvider value={access}>
        <AcquisitionShell authenticated active="analyse">
          <p>Page</p>
        </AcquisitionShell>
      </WorkspaceAccessProvider>,
    ),
  );
const bar = () =>
  host.querySelector('aside[aria-label="Sales XRay navigation"]');
const settle = () =>
  act(async () => new Promise((done) => setTimeout(done, 60)));

it("says Recents didn't load, never that there are no calls", async () => {
  recents.read.mockRejectedValueOnce(new Error("no answer"));
  recents.read.mockResolvedValue([]);
  await mount(HERE);
  await settle();
  expect(bar()?.textContent).toContain("Recents didn't load.");
  expect(bar()?.textContent).not.toContain("No calls here yet");
  expect(bar()?.querySelector('[class*="recentSkeleton"]')).toBeNull();

  const again = [...bar()!.querySelectorAll("button")].find(
    (button) => button.textContent === "Try again",
  )!;
  await act(async () => again.click());
  await settle();
  expect(bar()?.textContent).toContain("No calls here yet");
  expect(bar()?.textContent).not.toContain("didn't load");
});

it("waits for no recent calls when nobody is signed in", async () => {
  await mount(NOBODY);
  await settle();
  expect(bar()?.textContent).not.toContain("Recents");
  expect(recents.read).not.toHaveBeenCalled();
});

it("shows that Try again was pressed when the read before it never answered", async () => {
  vi.useFakeTimers();
  try {
    recents.read.mockReturnValue(new Promise(() => {}));
    await mount(HERE);
    await act(async () => vi.advanceTimersByTime(8_000));
    expect(bar()?.textContent).toContain("Recents didn't load.");
    const again = [...bar()!.querySelectorAll("button")].find(
      (button) => button.textContent === "Try again",
    )!;
    await act(async () => again.click());
    expect(bar()?.textContent).not.toContain("didn't load");
    expect(bar()?.querySelector('[class*="recentSkeleton"]')).not.toBeNull();
  } finally {
    vi.useRealTimers();
  }
});
