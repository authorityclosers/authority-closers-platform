// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const reads = vi.hoisted(() => ({
  company: vi.fn(),
  seats: vi.fn(),
  health: vi.fn(),
  notify: vi.fn(),
  team: vi.fn(),
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a {...props} href={href} />
  ),
}));
vi.mock("../organisation/organisation-api", () => ({
  readOrganisationSettings: reads.company,
  readSeats: reads.seats,
}));
vi.mock("./connected-apps-client", () => ({ readHealth: reads.health }));
vi.mock("./notifications-client", () => ({ readNotify: reads.notify }));
vi.mock("../capture-setup/capture-setup-client", async (original) => ({
  ...(await original<object>()),
  readCaptureTeam: reads.team,
}));

import { WorkspaceAccessContext } from "../workspace-access";
import { readSetup, SetupChecklist } from "./setup-checklist";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  reads.company.mockResolvedValue({
    logo_url: "/logo",
    legal_name: "",
    gstin: "",
  });
  reads.seats.mockResolvedValue({ activeMembers: 4, pendingInvites: 1 });
  reads.health.mockResolvedValue({
    apps: [{ state: "not_connected", connections: [] }],
  });
  reads.notify.mockResolvedValue({
    working_hours: "10:30 am–7:00 pm, Mon–Sat",
  });
  reads.team.mockResolvedValue({
    people: [
      { name: "Rohan Fictional", state: "phone_pending" },
      { name: "Asha Fictional", state: "set_up" },
    ],
    missingToday: 0,
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const inOrg = (role: "owner" | "manager" | "member") => (
  <WorkspaceAccessContext.Provider
    value={{
      status: "ready",
      authenticated: true,
      context: { personId: "p", sessionId: "s", tenantId: "t1" },
      workspaces: [
        {
          tenant_id: "t1",
          kind: "organisation",
          name: "Fictional Homes",
          role,
          sales_xray_enabled: true,
        },
      ],
      retry: () => {},
    }}
  >
    <SetupChecklist />
  </WorkspaceAccessContext.Provider>
);

it("says how much is set up, with a button for every step left", async () => {
  await act(async () => root.render(inOrg("owner")));
  await act(async () => {
    for (let n = 0; n < 4; n++) await Promise.resolve();
  });
  // The ring, then each step left, one tap from here (22 Dec 2026).
  expect(host.textContent).toContain("Your company is 3 of 5 set up");
  expect(host.textContent).toContain("Connect where your leads come from");
  expect(host.textContent).toContain("Turn on phone setup for Rohan Fictional");
  // The next one first, as the solid button.
  expect(host.querySelector("li[data-next] a")?.textContent).toBe("Connect");
  expect(host.querySelectorAll("li[data-next]")).toHaveLength(1);
  const links = [...host.querySelectorAll("a")].map((link) => [
    link.textContent,
    link.getAttribute("href"),
  ]);
  expect(links).toEqual([
    ["Connect", "/settings/apps"],
    ["Set up phones", "/settings/phones"],
  ]);
  expect(
    host.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow"),
  ).toBe("3");
  // The progress shows once: the ring, no second bar.
  expect(host.querySelectorAll('[role="progressbar"]')).toHaveLength(1);
});

it("shows the other steps while the sellers' phones are still read, then says what came of them", async () => {
  let answer: (team: unknown) => void = () => undefined;
  reads.team.mockReturnValue(
    new Promise((resolve) => {
      answer = resolve;
    }),
  );
  const settle = () =>
    act(async () => {
      for (let n = 0; n < 6; n++) await Promise.resolve();
    });
  await act(async () => root.render(inOrg("owner")));
  await settle();
  expect(host.textContent).toContain("Your company is 3 of 5 set up");
  expect(host.textContent).toContain("Checking your sellers' phones");
  expect([...host.querySelectorAll("a")].map((a) => a.textContent)).toEqual([
    "Connect",
  ]);
  const rows = host.querySelectorAll("li").length;
  answer({
    people: [{ name: "Asha Fictional", state: "set_up" }],
    missingToday: 0,
  });
  await settle();
  expect(host.textContent).toContain("Your company is 4 of 5 set up");
  expect(host.textContent).toContain("Your sellers' phones are ready");
  // The card keeps its height: the page under it doesn't move.
  expect(host.querySelectorAll("li")).toHaveLength(rows);
});

it("offers a sales manager only the steps a manager may take", async () => {
  // The company's details and invites are for an owner or an admin.
  reads.company.mockResolvedValue({ logo_url: "", legal_name: "", gstin: "" });
  reads.seats.mockResolvedValue({ activeMembers: 1, pendingInvites: 0 });
  reads.seats.mockClear();
  await act(async () => root.render(inOrg("manager")));
  await act(async () => {
    for (let n = 0; n < 4; n++) await Promise.resolve();
  });
  expect(host.textContent).toContain("Your company is 1 of 3 set up");
  expect(host.textContent).not.toContain("logo");
  expect(host.textContent).not.toContain("Invite");
  expect(
    [...host.querySelectorAll("a")].map((link) => link.getAttribute("href")),
  ).toEqual(["/settings/apps", "/settings/phones"]);
  // Nor is the server asked for the seats it keeps from a manager.
  expect(reads.seats).not.toHaveBeenCalled();
  // The same company, seen by its owner: every step.
  await act(async () => root.render(inOrg("owner")));
  await act(async () => {
    for (let n = 0; n < 4; n++) await Promise.resolve();
  });
  expect(host.textContent).toContain("Your company is 1 of 5 set up");
  expect(host.querySelectorAll("a")).toHaveLength(4);
});

it("says so, with no button, once everything is set up", async () => {
  reads.health.mockResolvedValue({
    apps: [{ state: "ready", connections: [] }],
  });
  reads.team.mockResolvedValue({
    people: [{ name: "Asha Fictional", state: "set_up" }],
    missingToday: 0,
  });
  await act(async () => root.render(inOrg("owner")));
  await act(async () => {
    for (let n = 0; n < 4; n++) await Promise.resolve();
  });
  expect(host.textContent).toContain("Fictional Homes is all set up");
  expect(host.querySelector("a")).toBeNull();
});

it("reads the cards' facts with the checklist", async () => {
  const { readSetupFacts } = await import("./setup-checklist");
  const { facts } = await readSetupFacts("t1");
  expect(facts).toEqual({
    companyDone: true,
    people: 4,
    invited: 1,
    appsConnected: 0,
    appsToFix: 0,
    sourcesOn: 0,
    hoursSet: true,
    phonesReady: 1,
    phonesTotal: 2,
  });
});

it("counts the apps that bring leads, and the ones to fix, from the same read", async () => {
  reads.health.mockResolvedValue({
    apps: [
      { app: "meta_leads", state: "ready", connections: [] },
      { app: "webhook_sources", state: "not_set_up", connections: [{}] },
      { app: "google_ads", state: "not_connected", connections: [] },
      { app: "whatsapp", state: "problem", connections: [{}] },
    ],
  });
  const { readSetupFacts } = await import("./setup-checklist");
  const { facts } = await readSetupFacts("t1");
  expect(facts).toMatchObject({
    appsConnected: 3,
    appsToFix: 1,
    sourcesOn: 2,
  });
});

it("counts a phone whose recordings stopped as one that needs help", async () => {
  reads.team.mockResolvedValue({
    people: [
      { name: "Asha Fictional", state: "set_up" },
      { name: "Meera Fictional", state: "set_up", call_log_off: "Redmi 13" },
      {
        name: "Rohan Fictional",
        state: "set_up",
        devices: [
          {
            device: "d1",
            name: "Redmi 14C",
            recording: null,
            call_log_off: false,
            capture_health: {
              state: "ready",
              cause: "",
              consecutive_misses: 0,
              reported_at: "2026-12-01T09:00:00Z",
              stale: true,
            },
          },
        ],
      },
    ],
    missingToday: 0,
  });
  const { readSetupFacts } = await import("./setup-checklist");
  const { facts, items } = await readSetupFacts("t1");
  expect(facts).toMatchObject({ phonesReady: 1, phonesTotal: 3 });
  expect(items.find((item) => item.key === "phones")).toMatchObject({
    done: false,
    todo: "Turn on phone setup for 2 sellers",
  });
});

it("leaves out a line whose read failed, and shows nothing to a seller", async () => {
  reads.health.mockRejectedValue(new Error("offline"));
  const items = await readSetup("t1");
  expect(items.map((item) => item.key)).toEqual([
    "company",
    "team",
    "hours",
    "phones",
  ]);
  reads.company.mockClear();
  await act(async () => root.render(inOrg("member")));
  expect(host.textContent).toBe("");
  expect(reads.company).not.toHaveBeenCalled();
});
