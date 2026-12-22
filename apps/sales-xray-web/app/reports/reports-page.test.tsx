// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ReportsRoute } from "./reports-page";

const role = vi.hoisted(() => ({ now: "seller" }));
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
