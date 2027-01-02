// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  WorkspaceAccessContext,
  type WorkspaceAccessValue,
} from "../../workspace-access";
import { resetBackCloseForTests } from "../../ui/back-close";
import { CompanyPeople } from "./company-people";
import {
  addMember,
  readMembers,
  readOrganisation,
  removeMember,
  organisationRequest,
} from "../organisation-api";
import { readPhones } from "../../capture-setup/company-health";

vi.mock("../organisation-api", async (original) => ({
  ...(await original<typeof import("../organisation-api")>()),
  readOrganisation: vi.fn(),
  readMembers: vi.fn(),
  organisationRequest: vi.fn(),
  removeMember: vi.fn(),
  addMember: vi.fn(),
}));
vi.mock("../../capture-setup/company-health", async (original) => ({
  ...(await original<typeof import("../../capture-setup/company-health")>()),
  readPhones: vi.fn(),
}));
let root: Root;
let host: HTMLElement;
let issued: string;
const states = [
  "on",
  "paused_signed_out",
  "paused_permission",
  "paused_other_company",
  "silent",
  "never",
];
const access: WorkspaceAccessValue = {
  status: "ready",
  authenticated: true,
  context: {
    tenantId: "org",
    personId: "admin",
    sessionId: "session",
    role: "admin",
  },
  workspaces: [
    {
      tenant_id: "org",
      role: "admin",
      name: "Team",
      kind: "organisation",
      sales_xray_enabled: true,
    },
  ],
  retry: vi.fn(),
};
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  issued = crypto.randomUUID();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.mocked(readOrganisation).mockResolvedValue({
    tenantId: "org",
    name: "Team",
    role: "admin",
    verifiedDomains: [],
    autoJoin: false,
    memberCount: states.length,
  });
  vi.mocked(readMembers).mockResolvedValue(
    states.map((_, i) => ({
      status: "active",
      name: "Seller " + i,
      email: null,
      role: i === 1 ? "owner" : "member",
      personId: "member-" + i,
      inviteId: null,
      joinedAt: null,
      lastActiveAt: null,
      minutesUsed30d: 0,
      calls30d: 0,
    })),
  );
  vi.mocked(readPhones).mockResolvedValue(
    states.map((state, i) => ({
      personId: "member-" + i,
      name: "Seller " + i,
      state,
    })),
  );
  vi.mocked(organisationRequest).mockImplementation(async (_, init) =>
    init?.method === "POST"
      ? { login: "seller", person_id: "member-0", start_password: issued }
      : { logins: [] },
  );
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  resetBackCloseForTests();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});
async function show(value = access) {
  await act(async () =>
    root.render(
      <WorkspaceAccessContext.Provider value={value}>
        <CompanyPeople />
      </WorkspaceAccessContext.Provider>,
    ),
  );
}
function tap(label: string) {
  const button = Array.from(document.querySelectorAll("button")).find(
    (b) =>
      b.textContent?.trim() === label ||
      b.querySelector("strong")?.textContent === label,
  );
  expect(!!button).toBe(true);
  return act(async () => button?.click());
}
it("only administrators with a confirmed current company read people", async () => {
  await show({ ...access, confirmed: false });
  await show({ ...access, context: { ...access.context!, role: "manager" } });
  expect(readOrganisation).not.toHaveBeenCalled();
  await show({
    ...access,
    context: { ...access.context!, tenantId: "changed" },
    workspaces: [{ ...access.workspaces![0], tenant_id: "changed" }],
  });
  expect(readMembers).not.toHaveBeenCalled();
  expect(readPhones).not.toHaveBeenCalled();
});
it("distinguishes each paused reason, silence and no setup", async () => {
  await show();
  for (const text of [
    "No update for a day",
    "Connected",
    "sign in again",
    "another company",
    "phone permission needed",
    "Never set up",
  ])
    expect(host.textContent).toContain(text);
  await tap("Seller 1");
  expect(document.body.textContent).not.toContain("Remove from team");
  expect(document.body.textContent).not.toContain("Give company login");
});
it("issues to the existing member once and forgets the response on close", async () => {
  await show();
  await tap("Seller 0");
  await tap("Give company login");
  expect(organisationRequest).toHaveBeenCalledWith(
    "/company-logins",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ action: "create", person_id: "member-0" }),
    }),
    expect.any(String),
  );
  expect(document.body.textContent?.includes(issued)).toBe(true);
  await tap("Done");
  expect(document.body.textContent?.includes(issued)).toBe(false);
  expect(JSON.stringify(localStorage).includes(issued)).toBe(false);
});
it("requires confirmation to remove a managed member", async () => {
  await show();
  await tap("Seller 0");
  await tap("Remove from team");
  expect(removeMember).not.toHaveBeenCalled();
  await tap("Confirm removal");
  expect(removeMember).toHaveBeenCalledWith("member-0");
});
it("invites a seller through the existing membership API", async () => {
  await show();
  await tap("Invite a teammate");
  const input = document.querySelector<HTMLInputElement>("input[type=email]")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, "invite@example.invalid");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await tap("Invite seller");
  expect(addMember).toHaveBeenCalledWith("invite@example.invalid", "member");
});
it("keeps phone status useful if login administration is unavailable", async () => {
  vi.mocked(organisationRequest).mockRejectedValue(Error());
  await show();
  expect(host.textContent).toContain("Some details are unavailable");
  expect(host.textContent).toContain("No update for a day");
});
it("waits for a tap to copy or open sharing and clears a one-time login on hide", async () => {
  const writeText = vi
    .fn<(text: string) => Promise<void>>()
    .mockResolvedValue(undefined);
  const share = vi
    .fn<(data: ShareData) => Promise<void>>()
    .mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText }, share, onLine: true });
  await show();
  await tap("Seller 0");
  await tap("Give company login");
  const present = (text: string) => !!document.body.textContent?.includes(text);
  for (const text of [
    "Valid for 24 hours",
    "You will not see this password again",
    "Make a new one",
  ])
    expect(present(text)).toBe(true);
  expect(writeText).not.toHaveBeenCalled();
  expect(share).not.toHaveBeenCalled();
  await tap("Copy");
  expect(writeText.mock.calls[0]?.[0].includes(issued)).toBe(true);
  await tap("Share");
  expect(share.mock.calls[0]?.[0].text?.includes(issued)).toBe(true);
  await act(async () => {
    window.dispatchEvent(new Event("pagehide"));
  });
  expect(present(issued)).toBe(false);
});
it("identifies old checks offline without allowing invitations", async () => {
  await show();
  await act(async () => {
    window.dispatchEvent(new Event("offline"));
  });
  expect(host.textContent).toContain("Showing previous checks");
  await tap("Invite a teammate");
  expect(document.querySelector("input")).toBeNull();
  expect(host.textContent).toContain("Seller 0");
});
it("offers a reminder only on a silent phone and never sends it", async () => {
  const writeText = vi.fn();
  vi.stubGlobal("navigator", { clipboard: { writeText }, onLine: true });
  await show();
  await tap("Seller 4");
  expect(writeText).not.toHaveBeenCalled();
  await tap("Copy reminder");
  expect(writeText).toHaveBeenCalledTimes(1);
});

it("shows a plain directory and member details until a phone reports", async () => {
  vi.mocked(readPhones).mockResolvedValue(
    states.map((_, i) => ({
      personId: "member-" + i,
      name: "Seller " + i,
      state: "never",
    })),
  );
  await show();
  expect(host.textContent).toContain("Members");
  await tap("Seller 0");
  expect(document.body.textContent).toContain("Give company login");
  expect(document.body.textContent).not.toMatch(
    /phones connected|Never set up|Phone status|Last checked/i,
  );
});

it("keeps the same request key for a new seller until the reply arrives", async () => {
  await show();
  await tap("Invite a teammate");
  const input = document.querySelector<HTMLInputElement>(
    "input:not([type=email])",
  )!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, "New seller");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  vi.mocked(organisationRequest).mockRejectedValueOnce(new TypeError());
  await tap("Give company login");
  expect(document.body.textContent).toContain("Couldn’t confirm");
  await tap("Give company login");
  expect(document.body.textContent?.includes(issued)).toBe(true);
  await tap("Done");
  await tap("Seller 0");
  await tap("Give company login");
  const posts = vi
    .mocked(organisationRequest)
    .mock.calls.filter(([, init]) => init?.method === "POST");
  expect(posts).toHaveLength(3);
  expect(posts[0][1]?.headers).toEqual({ "X-SX-Company": "org" });
  expect(posts[0][1]?.body).toBe(
    JSON.stringify({ action: "create", display_name: "New seller" }),
  );
  expect(posts[0][2]).toBeTruthy();
  expect(posts[1][2]).toBe(posts[0][2]);
  expect(posts[2][2]).not.toBe(posts[0][2]);
});

it("gives company credentials a website handoff before any management request", async () => {
  await show({ ...access, issuedCompanyLogin: true });
  expect(host.textContent).toContain("Use the website with your own sign-in");
  expect(host.textContent).not.toContain("Invite a teammate");
  expect(readOrganisation).not.toHaveBeenCalled();
  expect(organisationRequest).not.toHaveBeenCalled();
});
it("allows an owner to create their own login without offering self removal", async () => {
  vi.mocked(readOrganisation).mockResolvedValue({
    tenantId: "org",
    name: "Team",
    role: "owner",
    verifiedDomains: [],
    autoJoin: false,
    memberCount: states.length,
  });
  await show({
    ...access,
    context: { ...access.context!, personId: "member-1", role: "owner" },
  });
  await tap("Seller 1");
  expect(document.body.textContent).not.toContain("Remove from team");
  await tap("Give company login");
  expect(organisationRequest).toHaveBeenCalledWith(
    "/company-logins",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ action: "create", person_id: "member-1" }),
    }),
    expect.any(String),
  );
});

/** The team with everyone holding a company login already. */
async function showWithLogins(personId: string, role: "owner" | "admin") {
  vi.mocked(readOrganisation).mockResolvedValue({
    tenantId: "org",
    name: "Team",
    role,
    verifiedDomains: [],
    autoJoin: false,
    memberCount: states.length,
  });
  vi.mocked(organisationRequest).mockImplementation(async (_, init) =>
    init?.method === "POST"
      ? {
          login: "seller",
          person_id: JSON.parse(String(init.body)).person_id,
          start_password: issued,
        }
      : {
          logins: states.map((_, i) => ({
            person_id: "member-" + i,
            login: "seller-" + i,
            state: "active",
          })),
        },
  );
  await show({
    ...access,
    context: { ...access.context!, personId, role },
  });
}
const posts = () =>
  vi
    .mocked(organisationRequest)
    .mock.calls.filter(([, init]) => init?.method === "POST");
it.each([
  ["their own", "Seller 1", "member-1"],
  ["a member's", "Seller 0", "member-0"],
])(
  "lets an owner reset %s company login after a confirmation",
  async (_, name, id) => {
    await showWithLogins("member-1", "owner");
    await tap(name);
    await tap("Reset company login");
    expect(document.body.textContent).toContain(
      "The old password will stop working.",
    );
    expect(posts()).toHaveLength(0);
    await tap("Reset login");
    expect(posts()).toHaveLength(1);
    expect(posts()[0][0]).toBe("/company-logins");
    expect(posts()[0][1]?.body).toBe(
      JSON.stringify({ action: "reset", person_id: id }),
    );
    expect(document.body.textContent?.includes(issued)).toBe(true);
  },
);
it("offers no reset and no confirmation for a login that may not be reset", async () => {
  await showWithLogins("admin", "admin");
  await tap("Seller 1");
  expect(document.body.textContent).toContain("Company login · seller-1");
  expect(document.body.textContent).not.toMatch(
    /Reset company login|Reset login|The old password will stop working/,
  );
  expect(posts()).toHaveLength(0);
});
