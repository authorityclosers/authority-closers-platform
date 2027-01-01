// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { heardPlaces } from "../map/map-door";
import { ReportsRoute } from "./reports-page";

const role = vi.hoisted(() => ({ now: "seller", here: null as string | null }));
vi.mock("../acquisition-shell", () => ({
  AcquisitionShell: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../dashboard/dashboard-body", () => ({
  useSalesRole: () => role.now,
  useHomeOutline: () => role.now,
}));
vi.mock("../workspace-access", () => ({
  useWorkspaceAccess: () => ({
    authenticated: true,
    status: "ready",
    context: { personId: "person-1", tenantId: "tenant-1" },
    workspaces: role.here
      ? [{ tenant_id: "tenant-1", kind: "organisation", role: role.here }]
      : [],
  }),
}));

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
let asked: string[];

beforeEach(() => {
  asked = [];
  localStorage.clear();
  role.here = null;
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      asked.push(url);
      return url.includes("/leads?")
        ? Response.json({ leads: [], total: 4 })
        : new Response("{}", { status: 404 });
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

async function overdue() {
  await act(async () => root.render(<ReportsRoute />));
  await act(
    async () => new Promise<void>((done) => setTimeout(() => done(), 20)),
  );
  const figure = [...host.querySelectorAll("a")].find((link) =>
    link.textContent?.includes("overdue"),
  );
  return {
    words: figure?.textContent,
    href: figure?.getAttribute("href"),
    read: asked.filter((url) => url.includes("/leads?")),
  };
}

it("counts a seller's overdue follow-ups on the list the figure opens", async () => {
  role.now = "seller";
  expect(await overdue()).toEqual({
    words: "4 follow-ups overdue",
    href: "/leads?tab=all&due=late",
    read: [
      "/v1/lead-desk/leads?scope=mine&side=inbound&due=late&view=to_call&offset=100000",
    ],
  });
});

it("counts the team's on the list Home opens", async () => {
  role.now = "manager";
  expect(await overdue()).toEqual({
    words: "4 follow-ups overdue",
    href: "/leads?tab=all&due=late&side=all",
    read: [
      "/v1/lead-desk/leads?scope=team&due=late&view=to_call&offset=100000",
    ],
  });
});

// It counts everybody's leads: a salesperson has no row and nothing is asked.
it.each([
  ["owner", "manager", true],
  ["viewer", "manager", true],
  ["member", "seller", false],
] as const)(
  "has Revenue leakage for %s: %s home, %s",
  async (here, home, has) => {
    role.now = home;
    role.here = here;
    await overdue();
    expect(host.querySelector('a[href="/reports/leakage"]') !== null).toBe(has);
    // Nothing is known of the map yet: no row leads to it.
    expect(host.querySelector('a[href="/reports/map"]')).toBeNull();
    expect(host.querySelector('a[href="/reports/campaigns"]') !== null).toBe(
      here === "owner",
    );
    expect(asked.some((url) => url.includes("/v1/lead-desk/campaigns"))).toBe(
      here === "owner",
    );
    expect(asked.some((url) => url.includes("/v1/lead-desk/leakage"))).toBe(
      has,
    );
  },
);

it("has a row to the map where this person's map has a place on it", async () => {
  role.here = "member";
  const map = () => host.querySelector('a[href="/reports/map"]');
  heardPlaces("tenant-1:person-1", true);
  await overdue();
  expect(map()).not.toBeNull();
  // Another person's map on this device says nothing about this one's.
  heardPlaces("tenant-1:person-2", true);
  await act(async () => root.unmount());
  root = createRoot(host);
  await overdue();
  expect(map()).toBeNull();
});

it("says that Campaigns didn't load, and reads it again", async () => {
  role.now = "manager";
  role.here = "owner";
  await overdue();
  const row = host.querySelector('a[href="/reports/campaigns"]')!;
  expect(row.textContent).toContain("Didn't load");
  const reads = () =>
    asked.filter((url) => url.includes("/v1/lead-desk/campaigns")).length;
  const before = reads();
  const card = host.querySelector("[data-didnt-load]")!;
  expect(card.textContent).toContain("Campaigns didn't load");
  await act(async () => card.querySelector("button")!.click());
  expect(reads()).toBe(before + 1);
});
