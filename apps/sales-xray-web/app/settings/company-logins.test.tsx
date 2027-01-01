// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { CompanyLogins } from "./company-logins";

const api = vi.hoisted(() => ({
  request: vi.fn(),
  role: "admin",
  confirmed: true,
}));
vi.mock("../organisation/organisation-api", () => ({
  ORG_ROLES: ["owner", "admin", "member"],
  organisationRequest: api.request,
  seatsFull: () => false,
  readMembers: async () => [
    { status: "active", personId: "one", name: "Seller", role: "member" },
    { status: "active", personId: "two", name: "Owner", role: "owner" },
    { status: "invited", role: "member", name: "Pending" },
  ],
}));
vi.mock("../workspace-access", () => ({
  useWorkspaceAccess: () => ({
    status: "ready",
    confirmed: api.confirmed,
    context: { personId: "two", sessionId: "session", tenantId: "selected" },
    workspaces: [
      { tenant_id: "selected", role: api.role, kind: "organisation" },
    ],
  }),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const host = document.createElement("div");
let root: Root;
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  api.request.mockReset();
  api.role = "admin";
  api.confirmed = true;
  vi.restoreAllMocks();
});
async function mount() {
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<CompanyLogins />));
}
function button(text: string) {
  const node = Array.from(host.querySelectorAll("button")).find(
    (item) => item.textContent === text,
  );
  if (!node) throw new Error("Missing action " + text);
  return node;
}
const tap = (text: string) => act(async () => button(text).click());
it("keeps the handover out of the directory and clears it on Back", async () => {
  const start = crypto.randomUUID();
  const login = { person_id: "one", login: "sales-01", state: "start" };
  api.request
    .mockResolvedValueOnce({ logins: [] })
    .mockResolvedValueOnce({ ...login, start_password: start })
    .mockResolvedValueOnce({ logins: [login] })
    .mockResolvedValueOnce({
      ...login,
      state: "blocked",
      start_password: null,
    });
  await mount();
  await tap("Manage company logins");
  expect(host.textContent).not.toMatch(/Owner|Pending/);
  await tap("Give company login");
  expect(api.request.mock.calls[1][1].headers["X-SX-Company"]).toBe("selected");
  expect(JSON.parse(api.request.mock.calls[1][1].body)).toEqual({
    action: "create",
    person_id: "one",
  });
  expect(host.textContent?.includes(start)).toBe(true);
  expect(host.textContent?.includes("Valid for 24 hours")).toBe(true);
  expect(
    host.textContent?.includes("You will not see this password again"),
  ).toBe(true);
  expect(button("Copy")).toBeTruthy();
  expect(button("Make a new one")).toBeTruthy();
  await act(async () => {
    window.dispatchEvent(new Event("popstate"));
  });
  expect(host.querySelector("dialog")).toBeNull();
  await tap("Manage company logins");
  expect(host.textContent?.includes(start)).toBe(false);
  await tap("Block login");
  expect(host.textContent).toContain("Company login blocked.");
  expect(button("Unblock and reset")).toBeTruthy();
});
it("does not issue a login offline or after leaving the screen", async () => {
  let finish!: (value: unknown) => void;
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  api.request.mockResolvedValueOnce({ logins: [] }).mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  await mount();
  await tap("Manage company logins");
  expect(button("Give company login").disabled).toBe(true);
  online.mockReturnValue(true);
  await act(async () => {
    window.dispatchEvent(new Event("online"));
  });
  await tap("Give company login");
  expect(host.textContent).toContain("Saving…");
  await act(async () => {
    window.dispatchEvent(new Event("pagehide"));
  });
  expect(api.request.mock.calls[1][1].signal.aborted).toBe(true);
  await act(async () => finish({ start_password: crypto.randomUUID() }));
  expect(host.querySelector("dialog")).toBeNull();
});
it("only appears after confirming the administrator’s company", async () => {
  api.confirmed = false;
  await mount();
  expect(host.textContent).toBe("");
  api.confirmed = true;
  api.role = "member";
  await act(async () => root.render(<CompanyLogins />));
  expect(host.textContent).toBe("");
  expect(api.request).not.toHaveBeenCalled();
});

it("lets an owner choose their own login from the web directory", async () => {
  api.role = "owner";
  api.request.mockResolvedValueOnce({ logins: [] });
  await mount();
  await tap("Manage company logins");
  expect(host.textContent).toContain("Owner");
  expect(host.textContent).toContain("Give company login");
});
