import { act, type AnchorHTMLAttributes, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...props
  }: AnchorHTMLAttributes<HTMLAnchorElement> & {
    href: string;
    children: ReactNode;
  }) => (
    <a {...props} href={href}>
      {children}
    </a>
  ),
}));

import {
  WorkspaceAccessContext,
  type WorkspaceAccessValue,
} from "../workspace-access";
import { DashboardSkeleton } from "./dashboard-skeleton";
import { ROLE_ATTRIBUTE } from "./home-shape";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
/** The window is a computer's, 900 px or more. */
let wide = false;

beforeEach(() => {
  window.localStorage.clear();
  document.documentElement.removeAttribute("data-home-role");
  wide = false;
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: wide && query.includes("min-width"),
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async () => new Response("{}", { status: 404 })),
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

// The workspace list is still on its way: who is looking is not known yet.
const listing: WorkspaceAccessValue = {
  status: "loading",
  authenticated: null,
  context: null,
  retry: () => {},
};

async function draw(access: WorkspaceAccessValue) {
  await act(async () =>
    root.render(
      <WorkspaceAccessContext.Provider value={access}>
        <DashboardSkeleton />
      </WorkspaceAccessContext.Provider>,
    ),
  );
}

// Orchestrator, 9 Nov 2026: on 3G the route's loading screen drew the old
// dashboard's outline ("Last 30 days", "All reports", a chart) for 1 to 7 s
// before Home. It draws Home's own outline, for the role this device saw last.
it("outlines a seller's Home before this device has seen a role", async () => {
  await draw(listing);
  expect(host.querySelector('[data-mode="mine"]')).not.toBeNull();
  // Whom to call next, then one plate at a time.
  expect(host.textContent).toContain("Next action");
  expect(
    [...host.querySelectorAll("[data-plate]:not([hidden])")].map((plate) =>
      plate.getAttribute("aria-label"),
    ),
  ).toEqual(["Today", "Leads", "Done"]);
  expect(host.textContent).not.toContain("Last 30 days");
});

it("outlines the team's floor where this device last saw an owner", async () => {
  window.localStorage.setItem("sx:home-role", "manager");
  await draw(listing);
  expect(host.querySelector('[data-mode="team"]')).not.toBeNull();
  expect(host.querySelector('[data-look="one"]')).not.toBeNull();
  expect(host.textContent).toContain("Needs you now");
  expect(host.textContent).not.toContain("Last 30 days");
});

it("keeps Home's own outline while the server cannot be reached", async () => {
  window.localStorage.setItem("sx:home-role", "manager");
  await draw({ ...listing, status: "unavailable" });
  expect(host.querySelector('[data-mode="team"]')).not.toBeNull();
  expect(host.textContent).not.toContain("Last 30 days");
  expect(host.textContent).not.toContain("Calls analysed");
});

it("outlines one's own Home where this device last saw no organisation", async () => {
  window.localStorage.setItem("sx:home-role", "none");
  await draw(listing);
  expect(host.querySelector('[aria-label="Loading Home"]')).not.toBeNull();
  // No team, no lead types, nothing of the old dashboard.
  expect(host.querySelector("[data-mode]")).toBeNull();
  expect(host.textContent).toBe("");
});

// 27 Dec 2026: Personal opened on the team's outline, with its Team/Me switch.
it("outlines the Home of the workspace being opened, not the last one's", async () => {
  window.localStorage.setItem("sx:home-role", "manager");
  const opening = (tenantId: string): WorkspaceAccessValue => ({
    ...listing,
    authenticated: true,
    context: { personId: "person-1", sessionId: "session-1", tenantId },
    workspaces: [
      {
        tenant_id: "own-1",
        kind: "personal",
        name: "Personal",
        role: null,
        sales_xray_enabled: true,
      },
      {
        tenant_id: "org-1",
        kind: "organisation",
        name: "Fictional Org",
        role: "member",
        sales_xray_enabled: true,
      },
    ],
  });
  await draw(opening("own-1"));
  expect(host.querySelector("[data-mode]")).toBeNull();
  expect(host.textContent).toBe("");
  await draw(opening("org-1"));
  expect(host.querySelector('[data-mode="mine"]')).not.toBeNull();
});

it("keeps the role the workspace list gives, for the next visit", async () => {
  await draw({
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
  });
  expect(window.localStorage.getItem("sx:home-role")).toBe("manager");
  expect(host.querySelector('[data-mode="team"]')).not.toBeNull();
});

// 23 Dec 2026: the phone apps' first screen is the same for everybody, so an
// owner's Home opened on a seller's until the app had started.
it("sends every outline while nobody has said who is looking", () => {
  const sent = document.createElement("div");
  sent.innerHTML = renderToString(
    <WorkspaceAccessContext.Provider value={listing}>
      <DashboardSkeleton />
    </WorkspaceAccessContext.Provider>,
  );
  const outline = (role: string) =>
    sent.querySelector(`[data-guess="${role}"] [data-mode]`);
  expect(outline("seller")?.getAttribute("data-mode")).toBe("mine");
  expect(outline("manager")?.getAttribute("data-mode")).toBe("team");
  expect(sent.querySelector('[data-guess="none"]')).not.toBeNull();
  expect(outline("none")).toBeNull();
  // And a computer's own shapes, for either layout.
  expect(
    [...sent.querySelectorAll("[data-look][data-role]")].map(
      (shape) =>
        `${shape.getAttribute("data-look")} ${shape.getAttribute("data-role")}`,
    ),
  ).toEqual([
    "calm manager",
    "calm seller",
    "classic manager",
    "classic seller",
    "any none",
  ]);
});

// The phone apps' first screen is drawn when the app is built and opened for
// weeks: with a date in it the app could not take it over from the next day on
// and drew everything again.
it("is the same on whatever day it is drawn, and says the day once the app has started", async () => {
  const drawn = (day: string) => {
    vi.setSystemTime(new Date(day));
    return renderToString(
      <WorkspaceAccessContext.Provider value={listing}>
        <DashboardSkeleton />
      </WorkspaceAccessContext.Provider>,
    );
  };
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const built = drawn("2026-12-23T06:30:00Z");
    expect(drawn("2027-01-05T19:00:00Z")).toBe(built);
    expect(built).not.toContain("23 Dec");
    window.localStorage.setItem("sx:home-role", "manager");
    await draw(listing);
    // 00:30 on the 6th in India.
    expect(host.textContent).toContain("Wed, 6 Jan");
  } finally {
    vi.useRealTimers();
  }
});

it("shows the one this device had last, by the mark the first script sets", () => {
  for (const sheet of ["home-first.module.css", "desk-wait.module.css"]) {
    const css = readFileSync(join(__dirname, sheet), "utf8");
    for (const role of ["manager", "none"])
      expect(css).toContain(`html[${ROLE_ATTRIBUTE}="${role}"]`);
  }
});

it("keeps the shape of its own Home on a Classic computer", async () => {
  wide = true;
  window.localStorage.setItem("sx:home-role", "manager");
  await draw(listing);
  expect(host.querySelector("[data-mode]")).toBeNull();
  expect(host.querySelector('[data-look="classic"]')).not.toBeNull();
  expect(
    host.querySelectorAll(
      '[role="status"][aria-label="Loading your dashboard"]',
    ),
  ).toHaveLength(1);
  // Once the list says who is looking, theirs alone.
  await draw({
    ...listing,
    status: "ready",
    authenticated: true,
    context: { tenantId: "t1", membershipId: "m1" },
    workspaces: [
      {
        tenant_id: "t1",
        membership_id: "m1",
        name: "Made-up Academy",
        kind: "organisation",
        role: "owner",
      },
    ],
  } as unknown as WorkspaceAccessValue);
  expect(host.querySelectorAll("[data-look]")).toHaveLength(2);
  expect(host.querySelector("[data-role]")).toBeNull();
});
