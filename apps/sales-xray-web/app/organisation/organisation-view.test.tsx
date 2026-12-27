// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import type { SalesXrayWorkspace } from "../sales-xray-workspaces";
import { resetInvitesForTests } from "../shell/invites-store";
import { setKeptStoreForTests } from "../shell/kept-data";
import { CREATE_ORGANISATION_EVENT } from "../shell/shell-store";
import { WorkspaceAccessContext } from "../workspace-access";
import type { OrgMember } from "./organisation-api";
import { needsManager, OrganisationView } from "./organisation-view";
import { receiptFixture } from "./receipt-activity.fixture";

vi.mock("../acquisition-shell", () => ({
  AcquisitionShell: ({ children }: { children: ReactNode }) => (
    <main>{children}</main>
  ),
}));
const notices = vi.hoisted(() => ({
  notify: vi.fn(),
  dismissNotice: vi.fn(),
}));
vi.mock("../notice-center", () => notices);
(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
const ownerId = "00000000-0000-4000-8000-000000000001";
const memberId = "00000000-0000-4000-8000-000000000002";
const inviteId = "00000000-0000-4000-8000-000000000003";
const tenantId = "00000000-0000-4000-8000-000000000004";
const active = {
  person_id: ownerId,
  invite_id: null,
  name: "Admin",
  email: "admin@example.com",
  role: "owner",
  status: "active",
  joined_at: "2026-09-01T12:00:00Z",
  last_active_at: "2026-10-01T12:00:00Z",
  minutes_used_30d: 12,
  calls_30d: 3,
};
let root: Root;
let host: HTMLDivElement;
let routes: Record<string, unknown>;
let fetchMock: ReturnType<typeof vi.fn>;
let writeStatus: number;
let writeDetail: string;
let accessRetry: ReturnType<typeof vi.fn<() => void>>;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });
beforeEach(() => {
  resetInvitesForTests();
  setKeptStoreForTests(null);
  window.history.replaceState(null, "", "/organisation");
  notices.notify.mockClear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  writeStatus = 204;
  writeDetail = "";
  accessRetry = vi.fn();
  routes = {
    "/v1/me/sales-xray-workspaces": {
      selected_tenant_id: tenantId,
      workspaces: [
        {
          tenant_id: "personal",
          kind: "personal",
          name: "Personal",
          role: null,
          sales_xray_enabled: true,
        },
        {
          tenant_id: tenantId,
          kind: "organisation",
          name: "Directory name",
          role: "owner",
          sales_xray_enabled: true,
        },
      ],
    },
    "/v1/organisation": {
      tenant_id: tenantId,
      name: "Authority Closers",
      role: "owner",
      verified_domains: ["example.com"],
      auto_join: true,
      member_count: 2,
    },
    "/v1/organisation/settings": {
      tenant_id: tenantId,
      name: "Authority Closers",
      legal_name: "Fictional Limited",
      gstin: "",
      address: "123 Example Street",
      industry: "Training",
      team_size: "3-10",
      website: "https://example.test",
      city: "Example City",
      logo_url: null,
    },
    "/v1/organisation/members": {
      members: [
        active,
        {
          ...active,
          person_id: memberId,
          name: "Dipak",
          email: "dipak@example.com",
          role: "member",
          calls_30d: 0,
          minutes_used_30d: 0,
        },
        {
          ...active,
          person_id: null,
          invite_id: inviteId,
          name: null,
          email: "new@example.com",
          role: "member",
          status: "invited",
          joined_at: null,
          last_active_at: null,
          calls_30d: 0,
          minutes_used_30d: 0,
        },
      ],
    },
  };
  fetchMock = vi.fn(async (path: string, init?: RequestInit) => {
    if (
      path === "/v1/organisation/settings" &&
      init?.method === "PUT" &&
      writeStatus === 204
    ) {
      const details = JSON.parse(String(init.body)) as Record<string, string>;
      const canonical = Object.fromEntries(
        Object.entries(details).map(([key, value]) => [key, value.trim()]),
      );
      routes[path] = { ...(routes[path] as object), ...canonical };
      routes["/v1/organisation"] = {
        ...(routes["/v1/organisation"] as object),
        name: canonical.name,
      };
      return json(routes[path]);
    }
    if (init?.method && init.method !== "GET")
      return writeStatus === 204
        ? new Response(null, { status: 204 })
        : json({ detail: writeDetail }, writeStatus);
    return path in routes
      ? json(routes[path])
      : json({ detail: "Not Found" }, 404);
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
async function render(contextTenant = tenantId, authenticated = true) {
  await act(async () =>
    root.render(
      <WorkspaceAccessContext.Provider
        value={{
          status: "ready",
          authenticated,
          context: {
            personId: ownerId,
            sessionId: "s-1",
            tenantId: contextTenant,
          },
          retry: accessRetry,
        }}
      >
        <OrganisationView />
      </WorkspaceAccessContext.Provider>,
    ),
  );
}
const button = (name: string) =>
  [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) =>
      item.getAttribute("aria-label") === name ||
      item.textContent?.trim() === name,
  )!;
const click = (name: string) => act(async () => button(name).click());
/** A person's actions sit in their row's More sheet (owner bugs #182, #185). */
const sheetButtons = () => [
  ...host.querySelectorAll<HTMLButtonElement>("dialog[open] button"),
];
const pick = async (who: string, item: string) => {
  await click(`More actions for ${who}`);
  await act(async () =>
    sheetButtons()
      .find((each) => each.textContent?.trim() === item)!
      .click(),
  );
  // The More sheet slides away before the confirmation is read.
  await vi.waitFor(() =>
    expect(
      host.querySelector('dialog[open] [aria-label^="Actions for"]'),
    ).toBeNull(),
  );
};
const moreItems = async (who: string) => {
  await click(`More actions for ${who}`);
  const items = [
    ...host.querySelectorAll('dialog[open] [aria-label^="Actions for"] button'),
  ].map((each) => each.textContent?.trim());
  await act(async () => {
    host
      .querySelector<HTMLDialogElement>("dialog[open]")
      ?.dispatchEvent(new Event("cancel", { cancelable: true }));
  });
  return items;
};
/** The confirmation's action button is named for its verb (Add, Remove…). */
const confirm = () =>
  act(async () =>
    [
      ...host.querySelectorAll<HTMLButtonElement>(
        'dialog[open] button, [role="dialog"] button',
      ),
    ]
      .at(-1)!
      .click(),
  );
const noticeText = () =>
  notices.notify.mock.calls
    .map(([notice]) => `${notice.title} ${notice.message ?? ""}`)
    .join("\n");
const writes = () =>
  fetchMock.mock.calls.filter(
    ([, init]) => init?.method && init.method !== "GET",
  );
const org = () =>
  routes["/v1/organisation"] as { role: string; member_count: number };
/** A role picker: its button reads its name before the choice. */
const picker = (label: string) =>
  [
    ...host.querySelectorAll<HTMLButtonElement>(
      'button[aria-haspopup="listbox"]',
    ),
  ].find((item) => item.textContent?.startsWith(`${label} `)) ?? null;
/** The roles offered in a choice of roles, by name, in their order. */
const roleNames = (label: string) =>
  [
    ...host.querySelectorAll(`[role="group"][aria-label="${label}"] strong`),
  ].map((item) => item.textContent);
async function select(label: string, value: string) {
  await act(async () =>
    host
      .querySelector<HTMLElement>(
        `[role="group"][aria-label="${label}"] [data-role="${value}"]`,
      )!
      .click(),
  );
}
/** The ownership sheet asks for the organisation's name (owner, 25 Oct 2026). */
async function typeOrganisationName(value: string) {
  await act(async () => {
    const input = host.querySelector<HTMLInputElement>(
      'input[aria-label="Organisation name"]',
    )!;
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
/** The invite sheet's own Invite (the toolbar's Invite opens the sheet). */
const sendInvite = () =>
  host.querySelector<HTMLButtonElement>('dialog[open] button[type="submit"]')!;
/** People's + opens the invite sheet (owner's bug 185); its X closes it. */
const openInvite = () => click("Invite people");
const closeInvite = () =>
  act(async () =>
    host
      .querySelector<HTMLButtonElement>(
        'dialog[open] button[aria-label="Close"]',
      )!
      .click(),
  );
async function add() {
  await openInvite();
  await act(async () => {
    const input = host.querySelector<HTMLInputElement>(
      'input[aria-label="Email to invite"]',
    )!;
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, "add@example.com");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () =>
    host
      .querySelector<HTMLInputElement>('input[aria-label="Email to invite"]')!
      .form!.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      ),
  );
}

it("reads the header, zero usage, dates and invite identity from the real contract", async () => {
  await render();
  expect(host.querySelector("h1")?.textContent).toBe("Authority Closers");
  expect(host.textContent).toContain("2 people");
  await click("Members");
  // People, then Invites: one list at a time (sx-redesign board, pick 03 C).
  expect(host.querySelectorAll('[role="row"]')).toHaveLength(2);
  expect(host.textContent).toContain("Admin(you)");
  await click("Invites (1)");
  expect(host.querySelectorAll('[role="row"]')).toHaveLength(1);
  expect(host.textContent).toContain("Invited");
  expect(host.textContent).toContain("Has not joined yet");
  expect(button("More actions for new@example.com")).toBeDefined();
  expect(picker("Role for new@example.com")).toBeNull();
  // Usage figures live on Overview only, from one source; no zero columns here.
  expect(host.textContent).not.toContain("Minutes");
});

it("sends an invite from its sheet as one keyed action and refreshes both reads", async () => {
  // The invite sheet is the deliberate step, so Invite sends at once (owner's
  // bug 185, 6 Nov 2026: "a nicer pop-up way to invite people").
  await render();
  await click("Members");
  await add();
  expect(writes()).toHaveLength(1);
  const [url, init] = writes()[0];
  expect(url).toBe("/v1/organisation/members");
  expect(init.method).toBe("POST");
  expect(JSON.parse(String(init.body))).toEqual({
    email: "add@example.com",
    role: "member",
  });
  expect(new Headers(init.headers).get("Idempotency-Key")).toMatch(
    /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/,
  );
  // The invite sheet slides away, then closes.
  await vi.waitFor(() =>
    expect(host.querySelector('dialog[open], [role="dialog"]')).toBeNull(),
  );
  for (const read of ["/v1/organisation", "/v1/organisation/members"])
    expect(
      fetchMock.mock.calls.filter(([url]) => url === read).length,
    ).toBeGreaterThan(1);
});

it.each([
  [
    "remove",
    () => pick("Dipak", "Remove"),
    `/v1/organisation/members/${memberId}`,
    "DELETE",
    undefined,
  ],
  [
    "transfer",
    async () => {
      await pick("Dipak", "Make owner");
      await typeOrganisationName("Authority Closers");
    },
    "/v1/organisation/owner",
    "POST",
    { person_id: memberId, confirm_name: "Authority Closers" },
  ],
  [
    "revoke",
    async () => {
      await click("Invites (1)");
      await pick("new@example.com", "Revoke invite");
    },
    `/v1/organisation/invites/${inviteId}`,
    "DELETE",
    undefined,
  ],
] as const)(
  "confirms %s before sending one keyed action and refreshing both reads",
  async (_, action, path, method, body) => {
    await render();
    await click("Members");
    await action();
    expect(host.querySelector('dialog[open], [role="dialog"]')).not.toBeNull();
    expect(writes()).toHaveLength(0);
    await confirm();
    expect(writes()).toHaveLength(1);
    const [url, init] = writes()[0];
    expect(url).toBe(path);
    expect(init.method).toBe(method);
    expect(init.body ? JSON.parse(String(init.body)) : undefined).toEqual(body);
    expect(new Headers(init.headers).get("Idempotency-Key")).toMatch(
      /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/,
    );
    // The confirmation sheet slides away, then closes.
    await vi.waitFor(() =>
      expect(host.querySelector('dialog[open], [role="dialog"]')).toBeNull(),
    );
    for (const read of ["/v1/organisation", "/v1/organisation/members"])
      expect(
        fetchMock.mock.calls.filter(([url]) => url === read).length,
      ).toBeGreaterThan(1);
  },
);
it("starts from the app's workspace directory, so its own reads start at once", async () => {
  const directory = routes["/v1/me/sales-xray-workspaces"] as {
    workspaces: SalesXrayWorkspace[];
  };
  await act(async () =>
    root.render(
      <WorkspaceAccessContext.Provider
        value={{
          status: "ready",
          authenticated: true,
          context: { personId: ownerId, sessionId: "s-1", tenantId },
          workspaces: directory.workspaces,
          retry: accessRetry,
        }}
      >
        <OrganisationView />
      </WorkspaceAccessContext.Provider>,
    ),
  );
  const paths = fetchMock.mock.calls.map(([path]) => path);
  // No second directory read before the organisation's own reads.
  expect(paths).not.toContain("/v1/me/sales-xray-workspaces");
  expect(paths).toEqual(
    expect.arrayContaining([
      "/v1/organisation",
      "/v1/organisation/members",
      "/v1/organisation/activity?days=30",
    ]),
  );
  expect(host.querySelector("h1")?.textContent).toBe("Authority Closers");
});

it("refreshes ownership permissions and uses member additions after a transfer", async () => {
  await render();
  await click("Members");
  await openInvite();
  await select("Role for the new person", "admin");
  await closeInvite();
  await pick("Dipak", "Make owner");
  await typeOrganisationName("Authority Closers");
  org().role = "admin";
  await confirm();
  expect(host.querySelector("header")?.textContent).toContain(
    "Your role: Admin",
  );
  // An admin now: Dipak can be removed, never made owner from here.
  expect(await moreItems("Dipak")).toEqual(["Change role", "Remove"]);
  expect(picker("Role for Dipak")).toBeNull();
  // The invite sheet's Invite sends; no second sheet asks again (bug 185).
  await add();
  expect(JSON.parse(String(writes()[1][1].body)).role).toBe("member");
});
it("allows admins to add/remove members and revoke pending invites", async () => {
  org().role = "admin";
  const list = routes["/v1/organisation/members"] as {
    members: (typeof active)[];
  };
  list.members[2].role = "admin";
  await render();
  await click("Members");
  await openInvite();
  // Finance pays, which an admin cannot: the owner gives it (roles.ts).
  expect(roleNames("Role for the new person")).toEqual([
    "Seller",
    "Sales manager",
    "Viewer",
  ]);
  await closeInvite();
  expect(picker("Role for Dipak")).toBeNull();
  expect(button("More actions for Admin")).toBeUndefined();
  expect(button("More actions for Dipak").disabled).toBe(false);
  // An admin removes a seller but never hands over ownership.
  expect(await moreItems("Dipak")).toEqual(["Change role", "Remove"]);
  // Every row opens that person's profile (an invitation by its id).
  const links = () =>
    [...host.querySelectorAll('a[href^="/organisation/people/"]')].map((link) =>
      link.getAttribute("href"),
    );
  expect(links()).toEqual([
    `/organisation/people/${ownerId}`,
    `/organisation/people/${memberId}`,
  ]);
  await click("Invites (1)");
  // An admin's invite is the owner's to send again or take back (roles.ts).
  expect(button("More actions for new@example.com")).toBeUndefined();
  expect(links()).toEqual([`/organisation/people/${inviteId}`]);
});
it("lets an admin send again or take back a seller's invite", async () => {
  org().role = "admin";
  await render();
  await click("Members");
  await click("Invites (1)");
  expect(await moreItems("new@example.com")).toEqual([
    "Resend invite",
    "Send on WhatsApp",
    "Revoke invite",
  ]);
  // The same link as in the mail; WhatsApp asks who to send it to.
  const opened = vi.spyOn(window, "open").mockReturnValue(null);
  await click("More actions for new@example.com");
  await click("Send on WhatsApp");
  const [address] = opened.mock.lastCall!;
  opened.mockRestore();
  expect(String(address)).toMatch(/^https:\/\/wa\.me\/\?text=/);
  const words = new URL(String(address)).searchParams.get("text")!;
  expect(words).toContain(`/organisation/invites?invite_id=${inviteId}\n`);
  expect(words).not.toContain("@");
});
it("uses the API role and shows members only their own row read-only", async () => {
  org().role = "member";
  await render();
  await click("Members");
  expect(host.querySelector("header")?.textContent).toContain(
    "Your role: Seller",
  );
  expect(host.querySelectorAll('[role="row"]')).toHaveLength(1);
  expect(host.textContent).not.toContain("dipak@example.com");
  expect(host.textContent).not.toContain("new@example.com");
  // Members see one quiet line instead of a form they cannot use.
  expect(host.querySelector('input[aria-label="Email to invite"]')).toBeNull();
  expect(host.textContent).toContain(
    "You see only yourself here. Owners and admins add people and change roles.",
  );
  expect(button("More actions for Admin")).toBeUndefined();
});
it("tells a sales manager, who sees everyone, only who adds people and changes roles", async () => {
  org().role = "manager";
  await render();
  await click("Members");
  expect(host.textContent).toContain("dipak@example.com");
  expect(host.textContent).toContain(
    "Only owners and admins add people or change roles.",
  );
  expect(host.textContent).not.toContain("You see only yourself here");
  expect(button("Invite people")).toBeUndefined();
});
it.each([
  [403, "Only the owner can change roles."],
  [404, "Member not found."],
  [409, "Transfer ownership first."],
] as const)("shows the %s action message", async (status, detail) => {
  writeStatus = status;
  writeDetail = detail;
  await render();
  await click("Members");
  await pick("Dipak", "Remove");
  await confirm();
  // Errors are corner cards, never banners inside the page.
  expect(noticeText()).toContain(detail);
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.querySelector('dialog[open], [role="dialog"]')).not.toBeNull();
});
it("hides Organisation after a Personal 404 on a write", async () => {
  writeStatus = 404;
  writeDetail = "No organisation selected.";
  await render();
  await click("Members");
  await pick("Dipak", "Remove");
  await confirm();
  expect(host.textContent).toContain("You are on your personal account");
  expect(
    host.querySelector('nav[aria-label="Organisation sections"]'),
  ).toBeNull();
  expect(host.querySelector('[role="alert"]')).toBeNull();
});
it.each(["/v1/organisation", "/v1/organisation/members"])(
  "hides Organisation for Personal 404 from %s",
  async (path) => {
    const ordinaryFetch = fetchMock.getMockImplementation()! as (
      path: string,
      init?: RequestInit,
    ) => Promise<Response>;
    fetchMock.mockImplementation((url, init) =>
      url === path
        ? Promise.resolve(json({ detail: "No organisation selected." }, 404))
        : ordinaryFetch(url, init),
    );
    await render();
    expect(host.textContent).toContain("You are on your personal account");
    expect(host.querySelector('[role="alert"]')).toBeNull();
  },
);
it("gives a new organisation one next step instead of zero tiles", async () => {
  (routes["/v1/organisation"] as { member_count: number }).member_count = 1;
  routes["/v1/organisation/activity?days=30"] = {
    members: [],
    calls: [],
    per_day: [],
    per_rep: [],
  };
  await render();
  expect(host.textContent).toContain("Bring your team in");
  expect(host.textContent).not.toContain("Minutes recorded");
  expect(host.textContent).not.toContain("Calls by person");
  await click("Invite people");
  expect(
    host
      .querySelector('button[aria-label="Members"]')
      ?.getAttribute("aria-pressed"),
  ).toBe("true");
  // Straight into the invite sheet (owner's bug 185).
  expect(
    host.querySelector('dialog[open] input[aria-label="Email to invite"]'),
  ).not.toBeNull();

  // With a team but no calls yet: the next step is a call, not an invite.
  await act(async () => root.unmount());
  root = createRoot(host);
  window.history.replaceState(null, "", "/organisation");
  (routes["/v1/organisation"] as { member_count: number }).member_count = 3;
  await render();
  expect(host.textContent).toContain("No analysed calls in the last 30 days");
  expect(
    host.querySelector('a[href*="/analysis/new"], a[href*="new=1"]'),
  ).not.toBeNull();
  expect(host.textContent).not.toContain("Invite people");
});
it("lets everyone open their own profile from their row, and no one else's", async () => {
  await render();
  await click("Members");
  const edit = host.querySelectorAll('[aria-label="Edit your profile"]');
  expect(edit).toHaveLength(1);
  expect(edit[0].closest('[role="row"]')?.textContent).toContain("(you)");
  await act(async () => (edit[0] as HTMLButtonElement).click());
  expect(window.location.hash).toBe("#settings/profile");
  window.history.replaceState(null, "", "/organisation");
});
it("keeps your profile and your leave in your own row's menu, whatever your phone says", async () => {
  const leave = (person_id: string, name: string) => ({
    person_id,
    name,
    revision: 1,
    status: "available",
    state: "available",
    starts_on: null,
    ends_on: null,
    reason: null,
    assigned_leads: 2,
    today: "2026-12-22",
  });
  routes["/v1/lead-desk/availability"] = {
    people: [leave(ownerId, "Admin"), leave(memberId, "Dipak")],
  };
  routes["/v1/sales-xray/call-ai/capture-setup/team"] = {
    schema: "sales-xray-capture-setup-team/1",
    people: [
      {
        person_id: ownerId,
        name: "Admin",
        role: "owner",
        state: "set_up",
        at: null,
        phone: "Redmi 13",
      },
    ],
    missing_today: 0,
  };
  await render();
  await click("Members");
  await vi.waitFor(() => expect(host.textContent).toContain("Phone ready"));
  await vi.waitFor(() => expect(host.textContent).toContain("2 open leads"));
  expect(await moreItems("Admin")).toEqual([
    "Edit your profile",
    "Schedule leave",
  ]);
  expect(await moreItems("Dipak")).not.toContain("Edit your profile");
});
it("does not invent rows or usage when members cannot load", async () => {
  delete routes["/v1/organisation/members"];
  await render();
  await click("Members");
  expect(host.querySelectorAll('[role="row"]')).toHaveLength(0);
  expect(host.textContent).toContain("Members could not be loaded");
  expect(host.textContent).not.toContain("admin@example.com");
  expect(button("Invite people").disabled).toBe(true);
});
it("says on Team how many phones are ready, each person's phone in their row, and helps who isn't", async () => {
  // sx-redesign board, pick 03 C (owner 21 Nov 2026): the phones' list is on
  // Sellers' phones; Team says how many are ready and offers the steps.
  routes["/v1/sales-xray/call-ai/capture-setup/team"] = {
    schema: "sales-xray-capture-setup-team/1",
    people: [
      {
        person_id: ownerId,
        name: "Admin",
        role: "owner",
        state: "set_up",
        at: null,
        phone: "Redmi 13",
      },
      {
        person_id: memberId,
        name: "Dipak",
        role: "member",
        state: "not_started",
        at: null,
        phone: null,
      },
    ],
    missing_today: 0,
  };
  await render();
  await click("Members");
  await vi.waitFor(() =>
    expect(host.textContent).toContain("Set up 1 more phone"),
  );
  expect(host.textContent).toContain("Dipak's phone is not ready");
  expect(host.textContent).toContain("Phone ready");
  expect(host.textContent).toContain("Not set up");
  expect(host.textContent).not.toContain("Call capture");
  await click("Help Dipak set up");
  expect(
    host.querySelector('dialog[open], [role="dialog"]')?.textContent,
  ).toContain("Settings, Selling, Phone setup, then Set up.");
});

it("counts Team's phones once, and its button helps whoever isn't ready", async () => {
  const phone = (name: string, state: string, more: object = {}) => ({
    person_id: name,
    name,
    role: "member",
    state,
    at: null,
    phone: null,
    ...more,
  });
  routes["/v1/sales-xray/call-ai/capture-setup/team"] = {
    schema: "sales-xray-capture-setup-team/1",
    people: [
      phone("Asha", "set_up", { person_id: ownerId }),
      phone("Dipak", "not_started"),
      phone("Rohan", "phone_pending"),
      // Set up once, and its calls are not logged now.
      phone("Meera", "set_up", {
        person_id: memberId,
        call_log_off: "Redmi 13",
      }),
    ],
    missing_today: 0,
  };
  await render();
  await click("Members");
  await vi.waitFor(() =>
    expect(host.textContent).toContain("3 phones need you"),
  );
  expect(
    host.querySelector('[aria-label="1 of 4 phones ready"]')?.textContent,
  ).toBe("1of 4");
  // The ring and the title say how many; the button only says what it does.
  expect(button("Help them set up")).toBeTruthy();
  // Each row agrees: Meera's phone is not "Phone ready" while calls aren't logged.
  expect(host.textContent?.split("Phone ready")).toHaveLength(2);
  expect(host.textContent).toContain("Call logging off");
  expect(host.textContent).not.toContain("Set up 2 more phones");
});

it("keeps the phone card's place on Team while the phones are read", async () => {
  // An hour after the last reading: Team has none to open with.
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 3_600_000);
  onTestFinished(() => clock.mockRestore());
  const path = "/v1/sales-xray/call-ai/capture-setup/team";
  const answer = fetchMock.getMockImplementation() as (
    asked: string,
    init?: RequestInit,
  ) => Promise<Response>;
  let phones!: (response: Response) => void;
  fetchMock.mockImplementation((asked: string, init?: RequestInit) =>
    asked === path
      ? new Promise<Response>((done) => (phones = done))
      : answer(asked, init),
  );
  await render();
  await click("Members");
  await vi.waitFor(() => expect(host.textContent).toContain("Dipak"));
  expect(host.textContent).toContain("Checking phones…");
  // Its button is only room until there is someone to help.
  expect(button("Help them set up")).toBeUndefined();
  await act(async () =>
    phones(
      json({
        schema: "sales-xray-capture-setup-team/1",
        people: [
          {
            person_id: ownerId,
            name: "Admin",
            role: "owner",
            state: "not_started",
            at: null,
            phone: null,
          },
        ],
        missing_today: 0,
      }),
    ),
  );
  await vi.waitFor(() =>
    expect(host.textContent).not.toContain("Checking phones…"),
  );
  // Only my own phone is left: the button sets that one up.
  expect(button("Set up my phone")).toBeTruthy();
});

it("shows no promised Create/Join buttons on Personal and reads only your invitations", async () => {
  (
    routes["/v1/me/sales-xray-workspaces"] as { selected_tenant_id: string }
  ).selected_tenant_id = "personal";
  await render();
  expect(host.textContent).toContain("You are on your personal account");
  expect(host.textContent).toContain("To open Directory name");
  // B23: phones have no sidebar; the switcher is under More there.
  expect(host.textContent).toContain(
    "at the top of the sidebar, or under More on a phone",
  );
  expect(host.textContent).not.toMatch(/soon/i);
  // This server has no invitations yet (404): nothing is offered.
  expect(host.querySelectorAll("button, a")).toHaveLength(0);
  expect(
    fetchMock.mock.calls
      .map(([path]) => String(path))
      .filter((path) => path.startsWith("/v1/organisation")),
  ).toEqual(["/v1/organisation/invites"]);
});
it("offers Personal one action the server can keep: an invitation first, else Create", async () => {
  const workspaces = routes["/v1/me/sales-xray-workspaces"] as {
    selected_tenant_id: string;
    workspaces: { kind: string }[];
  };
  workspaces.selected_tenant_id = "personal";
  workspaces.workspaces = workspaces.workspaces.filter(
    (item) => item.kind === "personal",
  );
  routes["/v1/organisation/invites"] = { invites: [] };
  const create = vi.fn();
  window.addEventListener(CREATE_ORGANISATION_EVENT, create);
  await render();
  await act(async () => button("Create an organisation").click());
  expect(create).toHaveBeenCalledTimes(1);
  window.removeEventListener(CREATE_ORGANISATION_EVENT, create);

  await act(async () => root.unmount());
  root = createRoot(host);
  resetInvitesForTests();
  routes["/v1/organisation/invites"] = {
    invites: [
      {
        invite_id: inviteId,
        tenant_id: tenantId,
        organisation_name: "Brightline Coaching",
        role: "member",
        invited_at: "2026-10-10T09:00:00Z",
        expires_at: "2026-10-17T09:00:00Z",
      },
    ],
  };
  await render();
  const link = host.querySelector<HTMLAnchorElement>(
    'a[href="/organisation/invites"]',
  );
  expect(link?.textContent).toBe(
    "See your invitation from Brightline Coaching",
  );
  expect(button("Create an organisation")).toBeUndefined();
});
it("rejects expanded directory responses without the old workspace list", async () => {
  routes["/v1/me/sales-xray-workspaces"] = {
    ...(routes["/v1/me/sales-xray-workspaces"] as object),
    unexpected: true,
  };
  await render();
  expect(host.textContent).toContain("The organisation could not be loaded");
  expect(
    fetchMock.mock.calls.some(([path]) => path === "/v1/me/workspaces"),
  ).toBe(false);
});

const day = (daysAgo: number) =>
  new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10);
const deskId = "00000000-0000-4000-8000-000000000005";
const testId = "00000000-0000-4000-8000-000000000006";
function activityRoutes(activeDays = [0]) {
  const person = (
    id: string,
    name: string,
    email: string,
    role = "member",
  ) => ({
    ...active,
    person_id: id,
    name,
    email,
    role,
  });
  routes["/v1/organisation/members"] = {
    members: [
      person(ownerId, "Admin", "admin@fictional-studio.in", "owner"),
      person(deskId, "Admin", "desk@fictional-mail.in"),
      person(memberId, "Dipak", "dipak@fictional-studio.in"),
      person(testId, "Quinn Fixture", "qa-quinn@example.test"),
    ],
  };
  (routes["/v1/organisation"] as { member_count: number }).member_count = 4;
  routes["/v1/organisation/activity?days=30"] = {
    // Usage-ledger totals deliberately disagree; Overview must not use them.
    members: [
      {
        person_id: ownerId,
        calls: 2,
        minutes: 9,
        reports_ready: 0,
        last_call_at: null,
      },
    ],
    calls: activeDays.map((ago, index) => ({
      id: `00000000-0000-4000-8000-0000000001${String(index).padStart(2, "0")}`,
      owner_person_id: ownerId,
      owner_name: "Admin",
      label: index === 0 ? null : "Fictional follow-up",
      created_at: `${day(ago)}T09:30:00Z`,
      duration_seconds: 252,
      state: index === 0 ? "report_ready" : "processing",
      has_report: index === 0,
    })),
    per_day: activeDays.map((ago, index) => ({
      date: day(ago),
      calls: 1,
      recorded_minutes: 4.2,
      reports_ready: index === 0 ? 1 : 0,
    })),
    per_rep: [
      {
        person_id: ownerId,
        name: "Admin",
        calls: activeDays.length,
        recorded_minutes: 4.2 * activeDays.length,
        reports_ready: 1,
      },
    ],
  };
}
const kpi = (label: string) =>
  [...host.querySelectorAll("dt")].find((node) => node.textContent === label)
    ?.parentElement?.textContent;

it("reconciles every Overview figure with the calls it lists", async () => {
  activityRoutes();
  await render();
  expect(kpi("Calls")).toBe("Calls1call saved");
  expect(kpi("Minutes recorded")).toBe(
    "Minutes recorded4length of those calls",
  );
  expect(kpi("Reports ready")).toBe("Reports ready1of 1 call");
  expect(kpi("People with calls")).toBe("People with calls1of 4 members");
  expect(host.textContent).not.toContain("2 calls");
  const rows = host.querySelectorAll('[aria-label="Team calls"] a[role="row"]');
  expect(rows).toHaveLength(1);
  expect(rows[0].querySelector("[data-unnamed]")?.textContent).toMatch(
    /^Sales call · \S/,
  );
  expect(rows[0].textContent).toContain("Report ready");
  // One sparse day is not a trend in the figure strip (share bars stay).
  expect(host.querySelector('dl [aria-label^="Calls per day"]')).toBeNull();
  expect(
    host.querySelector('dl [aria-label="100% of calls have a ready report"]'),
  ).not.toBeNull();
});

it("lists active people first and folds quiet and test accounts away", async () => {
  activityRoutes();
  await render();
  const people = () =>
    [...host.querySelectorAll('[aria-labelledby="org-people"] li')].map(
      (item) => item.textContent,
    );
  expect(people()).toHaveLength(1);
  expect(people()[0]).toContain("1 call");
  // The whole row opens the person's profile.
  expect(
    host
      .querySelector('[aria-labelledby="org-people"] li a')
      ?.getAttribute("href"),
  ).toMatch(/^\/organisation\/people\/[0-9a-f-]{36}$/);
  // Two people share a name, so each shows the email that tells them apart.
  expect(people()[0]).toContain("admin@fictional-studio.in");
  expect(host.textContent).not.toContain("Dipak");
  await click("3 more people with no calls or test accounts");
  expect(people()).toHaveLength(4);
  expect(people()[1]).toContain("desk@fictional-mail.in");
  expect(people().at(-1)).toContain("Quinn FixtureTest");
  expect(host.textContent).toContain("No calls");
});

const peopleSection = () =>
  host.querySelector<HTMLElement>('[aria-labelledby="org-people"]')!;
const peopleRows = () => [...peopleSection().querySelectorAll("li")];
const peopleSearch = () =>
  peopleSection().querySelector<HTMLInputElement>("input")!;
async function searchPeople(value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(peopleSearch(), value);
    peopleSearch().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("finds both same-name people in source order without changing calls, figures or reads", async () => {
  activityRoutes([0, 3, 9]);
  await render();
  const figures = host.querySelector("dl")!.textContent;
  const calls = host.querySelector('[aria-label="Team calls"]')!.textContent;
  const reads = fetchMock.mock.calls.length;
  expect(peopleSearch().closest("label")?.textContent).toBe("Search people");
  await searchPeople("  aDmIn  ");
  expect(peopleSection().querySelector('[role="status"]')?.textContent).toBe(
    "Matches: 2 of 4 people",
  );
  expect(
    peopleRows().map((row) => row.querySelector("a")?.getAttribute("href")),
  ).toEqual([
    `/organisation/people/${ownerId}`,
    `/organisation/people/${deskId}`,
  ]);
  expect(peopleRows()[0].textContent).toContain("admin@fictional-studio.in");
  expect(peopleRows()[0].textContent).toContain("3 calls13 min · 1 report");
  expect(peopleRows()[1].textContent).toContain("desk@fictional-mail.in");
  expect(peopleRows()[1].hasAttribute("data-quiet")).toBe(true);
  expect(peopleRows()[1].textContent).toContain("0 callsNo calls");
  expect(host.querySelector("dl")!.textContent).toBe(figures);
  expect(host.querySelector('[aria-label="Team calls"]')!.textContent).toBe(
    calls,
  );
  expect(fetchMock.mock.calls).toHaveLength(reads);
  expect(writes()).toHaveLength(0);
});

it("searches names only and clears an honest empty result back to the folded list with focus", async () => {
  activityRoutes();
  await render();
  await searchPeople("fictional-studio.in");
  expect(peopleRows()).toHaveLength(0);
  expect(peopleSection().textContent).toContain("No people match this name.");
  expect(peopleSection().textContent).toContain("Matches: 0 of 4 people");
  expect(peopleSection().textContent).not.toContain("Nobody has saved a call");
  await click("Clear search");
  expect(peopleSearch().value).toBe("");
  expect(document.activeElement).toBe(peopleSearch());
  expect(peopleRows()).toHaveLength(1);
  expect(
    button("3 more people with no calls or test accounts").getAttribute(
      "aria-expanded",
    ),
  ).toBe("false");
  expect(peopleSection().textContent).not.toContain("No people match");
  expect(peopleSection().textContent).toContain("Showing 1 of 4 people");
});

it("makes a folded test person searchable without inventing calls or hiding their test label", async () => {
  activityRoutes();
  await render();
  await searchPeople("Quinn");
  expect(peopleRows()).toHaveLength(1);
  expect(peopleRows()[0].querySelector("a")?.getAttribute("href")).toBe(
    `/organisation/people/${testId}`,
  );
  expect(peopleRows()[0].textContent).toContain("Quinn FixtureTest");
  expect(peopleRows()[0].textContent).toContain("0 callsNo calls");
  expect(peopleRows()[0].hasAttribute("data-quiet")).toBe(true);
  expect(peopleSection().textContent).toContain("Matches: 1 of 4 people");
  expect(peopleSection().querySelector("[aria-expanded]")).toBeNull();
  expect(writes()).toHaveLength(0);
});

it("does not search an unnamed person's email used as their display fallback", async () => {
  activityRoutes();
  const directory = routes["/v1/organisation/members"] as {
    members: { name: string | null }[];
  };
  directory.members[2].name = null;
  await render();
  await click("3 more people with no calls or test accounts");
  expect(peopleSection().textContent).toContain("dipak@fictional-studio.in");
  await searchPeople("dipak");
  expect(peopleRows()).toHaveLength(0);
  expect(peopleSection().textContent).toContain("No people match this name.");
});

it("keeps the expanded disclosure and every row's identity and content when clearing a search", async () => {
  activityRoutes();
  await render();
  await click("3 more people with no calls or test accounts");
  const rows = peopleRows().map((row) => row.innerHTML);
  await searchPeople("Dipak");
  expect(peopleRows()).toHaveLength(1);
  expect(peopleRows()[0].querySelector("a")?.getAttribute("href")).toBe(
    `/organisation/people/${memberId}`,
  );
  await click("Clear search");
  expect(document.activeElement).toBe(peopleSearch());
  expect(peopleRows().map((row) => row.innerHTML)).toEqual(rows);
  expect(
    button("Show only people with calls").getAttribute("aria-expanded"),
  ).toBe("true");
  expect(writes()).toHaveLength(0);
});

it("treats whitespace as no name filter while keeping clear available", async () => {
  activityRoutes();
  await render();
  await searchPeople("   ");
  expect(peopleRows()).toHaveLength(1);
  expect(peopleSection().textContent).toContain("Showing 1 of 4 people");
  expect(button("Clear search").disabled).toBe(false);
  await click("Clear search");
  expect(button("Clear search").disabled).toBe(true);
  expect(document.activeElement).toBe(peopleSearch());
});

it("draws a 14-day sparkline only with at least three active days", async () => {
  activityRoutes([0, 3, 9]);
  await render();
  const spark = host.querySelector(
    'dl [aria-label^="Calls per day, last 14 days"]',
  );
  expect(spark?.children).toHaveLength(14);
  // Today is the lit column, as on the Dashboard.
  expect(spark?.lastElementChild?.hasAttribute("data-on")).toBe(true);
  expect(kpi("Reports ready")).toBe("Reports ready1of 3 calls");
  expect(host.textContent).toContain("Analysis in progress");
});

it("shows each person's calls in each of the last four weeks, oldest first", async () => {
  activityRoutes([0, 3, 9]);
  await render();
  const bars = host.querySelector(
    '[aria-labelledby="org-people"] [role="img"]',
  );
  expect(bars?.getAttribute("aria-label")).toBe(
    "Admin: 0, 0, 1, 2 calls per week, oldest first; this week 2",
  );
  expect(bars?.querySelectorAll("i")).toHaveLength(4);
  expect(bars?.querySelectorAll("i[data-zero]")).toHaveLength(2);
  expect(host.textContent).toContain("Bars: each of the last 4 weeks");
});

it("keeps the share bar when the server lists fewer calls than it counts", async () => {
  activityRoutes([0, 3, 9]);
  const activity = routes["/v1/organisation/activity?days=30"] as {
    calls: unknown[];
  };
  activity.calls = activity.calls.slice(0, 2);
  await render();
  expect(
    host.querySelector('[aria-labelledby="org-people"] [role="img"]'),
  ).toBeNull();
  expect(host.textContent).not.toContain("Bars: each of the last 4 weeks");
});

it("scopes Overview to the member's own calls without team figures", async () => {
  activityRoutes();
  org().role = "member";
  await render();
  expect(host.textContent).toContain("Your calls");
  expect(kpi("People with calls")).toBeUndefined();
  expect(host.querySelector('[aria-labelledby="org-people"]')).toBeNull();
});

it("keeps the Overview's shape while activity loads", async () => {
  activityRoutes();
  const serve = fetchMock.getMockImplementation() as (
    path: string,
    init?: RequestInit,
  ) => Promise<Response>;
  fetchMock.mockImplementation((path: string, init?: RequestInit) =>
    path === "/v1/organisation/activity?days=30"
      ? new Promise<Response>(() => {})
      : serve(path, init),
  );
  await render();
  const loading = host.querySelector('[aria-label="Loading activity"]')!;
  // Four figure tiles, eight call rows and four people, as when loaded.
  expect(loading.querySelectorAll('[class*="kpi"]')).toHaveLength(4);
  expect(loading.querySelectorAll('[class*="boneRow"]')).toHaveLength(12);
});

it("explains an activity route that this server does not have", async () => {
  await render();
  expect(host.textContent).toContain(
    "Activity is not available on this server yet",
  );
  expect(host.textContent).not.toMatch(/coming soon/i);
});

const RECEIPTS = "/v1/conversation/acquisition/organisation/activity";
const alexId = "024f088d-0a56-4a14-9b20-8030bca6df9a";
const zoeId = "017e41d8-11bc-4e5e-8fb0-9f054b6faded";
function receiptRoutes() {
  activityRoutes();
  const directory = routes["/v1/organisation/members"] as {
    members: Array<Record<string, unknown>>;
  };
  directory.members.push(
    {
      ...active,
      person_id: alexId,
      name: "Alex",
      email: "alex@fictional-studio.in",
      role: "member",
    },
    {
      ...active,
      person_id: zoeId,
      name: "Zoe",
      email: "zoe@fictional-studio.in",
      role: "member",
    },
  );
  routes[RECEIPTS] = receiptFixture();
}
const receiptRows = () =>
  [
    ...host.querySelectorAll(
      '[aria-label="Calls analysed by person"] [role="row"]',
    ),
  ]
    .slice(1)
    .map((row) =>
      [...row.querySelectorAll('[role="cell"]')].map((cell) =>
        cell.textContent?.trim(),
      ),
    );
const analysed = () => host.querySelector('[aria-labelledby="org-analysed"]');

it("shows owners the organisation's calls analysed with each person in API order", async () => {
  receiptRoutes();
  await render();
  expect(analysed()?.querySelector("h2")?.textContent).toBe("Calls analysed6");
  expect(analysed()?.textContent).toContain("+2 on the previous 30 days (4)");
  expect(analysed()?.querySelector("figcaption")?.textContent).toBe(
    "6 calls5 min of calls analysed",
  );
  expect(analysed()?.querySelectorAll('button[aria-label*=": "]')).toHaveLength(
    30,
  );
  // Same-name people are told apart: a current member by email, a former
  // member by that label. Minutes come only from the response's seconds.
  expect(receiptRows()).toEqual([
    ["ALAlexalex@fictional-studio.in", "1", "<1 min", "0"],
    ["ALAlexFormer member", "0", "0 min", "1"],
    ["ZOZoe", "5", "5 min", "2"],
    ["M*m***@example.test", "0", "0 min", "1"],
  ]);
  expect(analysed()?.textContent).toContain("including people who have left");
  // The saved-call figures above keep their own definition.
  expect(kpi("Calls")).toBe("Calls1call saved");
});

it("shows zero analyses and no people for a quiet organisation", async () => {
  receiptRoutes();
  const empty = receiptFixture();
  empty.days = empty.days.map((day) => ({
    ...day,
    analysed: 0,
    analysed_seconds: 0,
  }));
  empty.analysed_last_30_days = 0;
  empty.analysed_previous_30_days = 0;
  empty.people = [];
  routes[RECEIPTS] = empty;
  await render();
  expect(analysed()?.querySelector("h2")?.textContent).toBe("Calls analysed0");
  expect(analysed()?.textContent).toContain(
    "No calls analysed in the last 30 days.",
  );
  expect(analysed()?.textContent).toContain(
    "Nobody in the organisation has a finished analysis in the last 60 days.",
  );
  expect(analysed()?.querySelector("figure")).toBeNull();
});

it("never reads organisation receipts for a member", async () => {
  receiptRoutes();
  org().role = "member";
  await render();
  expect(fetchMock.mock.calls.some(([path]) => path === RECEIPTS)).toBe(false);
  expect(analysed()).toBeNull();
  expect(host.textContent).not.toContain("Calls analysed");
});

it("gives a server without the receipt read one quiet line", async () => {
  activityRoutes();
  await render();
  expect(analysed()).toBeNull();
  expect(host.textContent).toContain(
    "Calls analysed across the organisation show here once this server has the latest update.",
  );
  expect(host.textContent).not.toMatch(/coming soon/i);
});

it("rejects inconsistent receipts and recovers with Try again", async () => {
  receiptRoutes();
  routes[RECEIPTS] = { ...receiptFixture(), analysed_last_30_days: 7 };
  await render();
  expect(analysed()?.textContent).toContain(
    "Calls analysed could not be loaded",
  );
  expect(receiptRows()).toEqual([]);
  routes[RECEIPTS] = receiptFixture();
  await act(async () =>
    analysed()!.querySelector<HTMLButtonElement>("button")!.click(),
  );
  expect(receiptRows()).toHaveLength(4);
});

it("hides receipts and refreshes access when the role is gone", async () => {
  receiptRoutes();
  const serve = fetchMock.getMockImplementation() as (
    path: string,
    init?: RequestInit,
  ) => Promise<Response>;
  fetchMock.mockImplementation(async (path: string, init?: RequestInit) =>
    path === RECEIPTS
      ? json(
          { detail: "An active organisation owner or admin is required." },
          403,
        )
      : serve(path, init),
  );
  await render();
  expect(analysed()).toBeNull();
  expect(accessRetry).toHaveBeenCalledTimes(1);
  expect(
    fetchMock.mock.calls.filter(([path]) => path === RECEIPTS),
  ).toHaveLength(1);
});

it("drops the old organisation's late receipts after a workspace switch", async () => {
  receiptRoutes();
  const serve = fetchMock.getMockImplementation() as (
    path: string,
    init?: RequestInit,
  ) => Promise<Response>;
  let resolveOld: ((response: Response) => void) | null = null;
  fetchMock.mockImplementation((path: string, init?: RequestInit) =>
    path === RECEIPTS && resolveOld === null
      ? new Promise<Response>((done) => {
          resolveOld = done;
        })
      : serve(path, init),
  );
  await render();
  const signal = fetchMock.mock.calls.find(([path]) => path === RECEIPTS)![1]
    .signal as AbortSignal;
  const directory = routes["/v1/me/sales-xray-workspaces"] as {
    selected_tenant_id: string;
    workspaces: Array<{ tenant_id: string; name: string }>;
  };
  directory.selected_tenant_id = inviteId;
  directory.workspaces[1].tenant_id = inviteId;
  routes["/v1/organisation"] = {
    ...(routes["/v1/organisation"] as object),
    tenant_id: inviteId,
    name: "Other Fictional Studio",
  };
  const other = receiptFixture();
  other.people = other.people.map((person) => ({
    ...person,
    name: person.name === "Zoe" ? "Other Rep" : person.name,
  }));
  routes[RECEIPTS] = other;
  await render(inviteId);
  expect(signal.aborted).toBe(true);
  await act(async () => resolveOld!(json(receiptFixture())));
  expect(host.querySelector("h1")?.textContent).toBe("Other Fictional Studio");
  expect(analysed()?.textContent).toContain("Other Rep");
  expect(analysed()?.textContent).not.toContain("Zoe");
});

it("keeps the selected section in the address for reloads and links", async () => {
  await render();
  await click("Company");
  expect(window.location.search).toBe("?tab=company");
  await click("Overview");
  expect(window.location.search).toBe("");
});

const settingsCalls = () =>
  fetchMock.mock.calls.filter(([path]) => path === "/v1/organisation/settings");
const detailsForm = () =>
  host.querySelector<HTMLFormElement>('form[aria-label="Company details"]');
async function editCompanyName(name: string) {
  // A row opens its one field in a sheet (sx-redesign board, pick 06 C).
  if (!detailsForm())
    await act(async () =>
      [...host.querySelectorAll<HTMLButtonElement>("button")]
        .find((item) =>
          item.getAttribute("aria-label")?.startsWith("Company name:"),
        )!
        .click(),
    );
  await act(async () => {
    const field =
      detailsForm()!.querySelector<HTMLInputElement>('input[name="name"]')!;
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(field, name);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const saveDetails = () =>
  act(async () =>
    detailsForm()!.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    ),
  );

it.each(["owner", "admin"])(
  "wires %s details saves, fresh-entry persistence and canonical header refresh while preserving domain rights",
  async (role) => {
    org().role = role;
    await render();
    expect(settingsCalls()).toHaveLength(0);
    await click("Company");
    await vi.waitFor(() => expect(host.textContent).toContain("details added"));
    const domainInput = host.querySelector('input[aria-label="Domain to add"]');
    if (role === "owner") {
      // One filled button at a time: Save domains waits for a change.
      expect(button("Save domains")).toBeUndefined();
      expect(domainInput).not.toBeNull();
      const join = Array.from(host.querySelectorAll("label"))
        .find((label) => label.textContent?.includes("Join automatically"))!
        .querySelector("input")!;
      await act(async () => join.click());
      expect(button("Save domains").disabled).toBe(false);
      await act(async () => join.click());
      expect(button("Save domains")).toBeUndefined();
    } else {
      expect(button("Save domains")).toBeUndefined();
      expect(domainInput).toBeNull();
      expect(host.textContent).toContain("Only an owner can change domains.");
    }
    await editCompanyName("  Fictional Renamed Studio  ");
    await saveDetails();
    expect(host.querySelector("h1")?.textContent).toBe(
      "Fictional Renamed Studio",
    );
    expect(host.textContent).toContain("Saved.");
    const body = JSON.parse(String(writes()[0][1].body));
    expect(body.team_size).toBe("3-10");
    expect(body.legal_name).toBe("Fictional Limited");
    expect(body.city).toBe("Example City");
    await click("Overview");
    await click("Company");
    expect(host.textContent).toContain("Fictional Renamed Studio");
    expect(settingsCalls().filter(([, init]) => !init?.method)).toHaveLength(2);
  },
);
it("gives members a permission explanation without a private GET, draft, Save or directory-role authority", async () => {
  org().role = "member";
  await render();
  await click("Company");
  expect(host.textContent).toContain("Only owners and admins");
  expect(detailsForm()).toBeNull();
  expect(button("Save details")).toBeUndefined();
  expect(settingsCalls()).toHaveLength(0);
  expect(button("Save domains")).toBeUndefined();
});
it.each([401, 403])(
  "clears the form and refreshes existing access after a %i save without changing the header",
  async (status) => {
    await render();
    await click("Company");
    await editCompanyName("Unsaved Fictional Draft");
    writeStatus = status;
    writeDetail = "Access changed";
    await saveDetails();
    expect(detailsForm()).toBeNull();
    expect(host.textContent).not.toContain("Unsaved Fictional Draft");
    expect(host.querySelector("h1")?.textContent).toBe("Authority Closers");
    expect(accessRetry).toHaveBeenCalledOnce();
    expect(settingsCalls()).toHaveLength(2);
  },
);
it("keeps a rejected save's draft and does not rename the header", async () => {
  await render();
  await click("Company");
  await editCompanyName("Unsaved Fictional Draft");
  writeStatus = 422;
  writeDetail = "Invalid details";
  await saveDetails();
  expect(
    detailsForm()?.querySelector<HTMLInputElement>('input[name="name"]')?.value,
  ).toBe("Unsaved Fictional Draft");
  expect(host.querySelector("h1")?.textContent).toBe("Authority Closers");
  expect(detailsForm()?.textContent).not.toContain("Saved.");
});
it.each(["read", "write"])(
  "uses Personal fallback only for the exact settings %s 404",
  async (operation) => {
    await render();
    if (operation === "read") {
      fetchMock.mockResolvedValueOnce(
        json({ detail: "No organisation selected." }, 404),
      );
      await click("Company");
    } else {
      await click("Company");
      await editCompanyName("Changed Fictional Studio");
      writeStatus = 404;
      writeDetail = "No organisation selected.";
      await saveDetails();
    }
    expect(host.textContent).toContain("You are on your personal account");
    expect(detailsForm()).toBeNull();
  },
);
it("shows an unavailable settings route as a retry error instead of Personal or Coming soon", async () => {
  delete routes["/v1/organisation/settings"];
  await render();
  await click("Company");
  expect(host.textContent).toContain("Company details could not be loaded");
  expect(button("Try again")).toBeDefined();
  expect(host.textContent).not.toContain("You are on your personal account");
  expect(detailsForm()).toBeNull();
});
it.each(["session", "organisation"])(
  "does not load settings for a %s tenant mismatch",
  async (mismatch) => {
    if (mismatch === "organisation")
      routes["/v1/organisation"] = {
        ...(routes["/v1/organisation"] as object),
        tenant_id: inviteId,
      };
    await render(mismatch === "session" ? inviteId : tenantId);
    await click("Company");
    expect(detailsForm()).toBeNull();
    expect(settingsCalls()).toHaveLength(0);
  },
);
it("aborts an old details write on session tenant change so it cannot rename the new header", async () => {
  await render();
  await click("Company");
  await editCompanyName("Old Unsaved Fictional Draft");
  const oldSettings = {
    ...(routes["/v1/organisation/settings"] as object),
    name: "Old Saved Fictional Draft",
  };
  let resolve!: (response: Response) => void;
  fetchMock.mockImplementationOnce(
    () =>
      new Promise<Response>((done) => {
        resolve = done;
      }),
  );
  await saveDetails();
  const signal = writes()[0][1].signal as AbortSignal;
  const directory = routes["/v1/me/sales-xray-workspaces"] as {
    selected_tenant_id: string;
    workspaces: Array<{ tenant_id: string; name: string }>;
  };
  directory.selected_tenant_id = inviteId;
  directory.workspaces[1].tenant_id = inviteId;
  directory.workspaces[1].name = "Other Fictional Studio";
  routes["/v1/organisation"] = {
    ...(routes["/v1/organisation"] as object),
    tenant_id: inviteId,
    name: "Other Fictional Studio",
  };
  routes["/v1/organisation/settings"] = {
    ...(routes["/v1/organisation/settings"] as object),
    tenant_id: inviteId,
    name: "Other Fictional Studio",
  };
  await render(inviteId);
  expect(signal.aborted).toBe(true);
  await act(async () => resolve(json(oldSettings)));
  expect(host.querySelector("h1")?.textContent).toBe("Other Fictional Studio");
  expect(detailsForm()).toBeNull();
  expect(host.textContent).not.toContain("Saved.");
});

it("shows a rename made elsewhere in Team calls at once", async () => {
  activityRoutes();
  await render();
  await act(async () => {
    window.dispatchEvent(
      new CustomEvent("sales-xray:call-label", {
        detail: {
          submissionId: "00000000-0000-4000-8000-000000000100",
          label: { displayName: "Renamed in the sidebar", revision: 3 },
        },
      }),
    );
  });
  const rows = host.querySelectorAll('[aria-label="Team calls"] a[role="row"]');
  expect(rows[0].textContent).toContain("Renamed in the sidebar");
  expect(rows[0].querySelector("[data-unnamed]")).toBeNull();
});

it("tells a signed-out visitor how to get in, instead of loading forever", async () => {
  await render(tenantId, false);
  expect(host.querySelector("h1")?.textContent).toBe(
    "Sign in to see your organisation",
  );
  expect(host.querySelector('a[href="/login"]')?.textContent).toBe("Sign in");
  expect(host.querySelector('[aria-busy="true"]')).toBeNull();
  expect(fetchMock).not.toHaveBeenCalled();
});

it("makes someone the owner only after the organisation's name is typed", async () => {
  await render();
  await click("Members");
  await pick("Dipak", "Make owner");
  const dialog = host.querySelector('dialog[open], [role="dialog"]')!;
  expect(dialog.textContent).toContain("You become an admin.");
  expect(dialog.textContent).toContain("You both get an email.");
  const makeOwner = () =>
    [...dialog.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent === "Make owner",
    )!;
  expect(makeOwner().disabled).toBe(true);
  await typeOrganisationName("Authority");
  expect(makeOwner().disabled).toBe(true);
  await typeOrganisationName("  authority   closers ");
  expect(makeOwner().disabled).toBe(false);
});

it("opens the owner's own screen where a company can have several", async () => {
  routes["/v1/organisation/owners"] = {
    owners: [{ person_id: ownerId, name: "Owner", you: true, since: null }],
    can_add: true,
    can_step_down: false,
    why_not: "only_owner",
  };
  const assign = vi
    .spyOn(window.location, "assign")
    .mockImplementation(() => undefined);
  await render();
  await click("Members");
  await pick("Dipak", "Make owner");
  await vi.waitFor(() =>
    expect(assign).toHaveBeenCalledWith(
      `/organisation/team?do=owner&who=${memberId}`,
    ),
  );
  expect(host.querySelector("dialog[open]")).toBeNull();
  assign.mockRestore();
});

it("uses the shared measured display name in People rows without rewriting identity", async () => {
  const name = "Alexandria Fictional Longfamilyname";
  routes["/v1/organisation/members"] = {
    members: [{ ...active, name, email: "alexandria@example.test" }],
  };
  await render();
  await click("Members");
  const link = host.querySelector<HTMLAnchorElement>(
    `[aria-label="People"] a[href="/organisation/people/${ownerId}"]`,
  )!;
  // The name itself is what a screen reader hears; no aria-label on a plain
  // span (axe aria-prohibited-attr; the test robot, 31 Oct 2026).
  const shown = link.querySelector(
    '[title="Alexandria Fictional Longfamilyname"]',
  );
  expect(shown?.textContent).toContain("Alexandria Fictional Longfamilyname");
  expect(shown?.hasAttribute("aria-label")).toBe(false);
  expect(link.querySelectorAll("span")).toHaveLength(3);
  // Nobody is invited: the switch says so with no count.
  expect(button("Invites")).toBeDefined();
  expect(host.textContent).not.toContain("Invites (0)");
  expect(writes()).toHaveLength(0);
});

it("reads seats for Invite on Team, shows them only with billing, and reads them again after a removal frees one", async () => {
  routes["/v1/organisation/seats"] = {
    paid_seats: 0,
    complimentary_seats: 4,
    total_seats: 4,
    active_members: 2,
    pending_invites: 1,
    seats_available: 1,
    can_buy: true,
  };
  await render();
  await click("Members");
  const seatReads = () =>
    fetchMock.mock.calls.filter(([url]) => url === "/v1/organisation/seats")
      .length;
  await vi.waitFor(() => expect(seatReads()).toBeGreaterThan(0));
  // The card itself is in Settings › Plan & usage now (owner's bug 185).
  expect(host.textContent).not.toContain("seats taken");
  const before = seatReads();
  await pick("Dipak", "Remove");
  expect(
    host.querySelector('dialog[open], [role="dialog"]')?.textContent,
  ).toContain(
    "Their API keys stop working and their seat becomes free; their leads stay as they are.",
  );
  await confirm();
  await vi.waitFor(() => expect(seatReads()).toBeGreaterThan(before));
});

it("keeps seats from people who neither invite nor pay", async () => {
  org().role = "member";
  routes["/v1/organisation/seats"] = { detail: "Only owners" };
  await render();
  await click("Members");
  expect(
    fetchMock.mock.calls.some(([url]) => url === "/v1/organisation/seats"),
  ).toBe(false);
});

const noFreeSeat = {
  paid_seats: 0,
  complimentary_seats: 0,
  total_seats: 0,
  active_members: 2,
  pending_invites: 1,
  seats_available: 0,
  can_buy: true,
  exempt: false,
};

it("closes Invite with the reason when no seat is free, and keeps Remove and Revoke open", async () => {
  routes["/v1/organisation/seats"] = noFreeSeat;
  await render();
  await click("Members");
  await openInvite();
  const reason =
    "No seats yet, so invites can't go out. Buy seats to invite your team.";
  await vi.waitFor(() =>
    expect(host.querySelector("#org-add-blocked")?.textContent).toBe(reason),
  );
  const input = host.querySelector<HTMLInputElement>(
    'input[aria-label="Email to invite"]',
  )!;
  expect(input.disabled).toBe(true);
  expect(input.getAttribute("aria-describedby")).toBe("org-add-blocked");
  expect(sendInvite().disabled).toBe(true);
  // Freeing a seat is how Invite opens again.
  await closeInvite();
  expect(button("More actions for Dipak").disabled).toBe(false);
  await click("Invites (1)");
  expect(button("More actions for new@example.com").disabled).toBe(false);
});

it.each([
  [
    "a seat is free",
    {
      ...noFreeSeat,
      total_seats: 4,
      complimentary_seats: 4,
      seats_available: 1,
    },
  ],
  ["there is no seat limit", { ...noFreeSeat, exempt: true }],
])("keeps Invite open when %s", async (_, seats) => {
  routes["/v1/organisation/seats"] = seats;
  await render();
  await click("Members");
  await vi.waitFor(() =>
    expect(
      fetchMock.mock.calls.some(([url]) => url === "/v1/organisation/seats"),
    ).toBe(true),
  );
  await act(async () => undefined);
  await openInvite();
  expect(host.querySelector("#org-add-blocked")).toBeNull();
  expect(sendInvite().disabled).toBe(false);
  expect(
    host.querySelector<HTMLInputElement>('input[aria-label="Email to invite"]')!
      .disabled,
  ).toBe(false);
});

it("changes a role from the person's own row, with what the role may do", async () => {
  await render();
  await click("Members");
  await pick("Dipak", "Change role");
  expect(roleNames("Role for Dipak")).toEqual([
    "Seller",
    "Sales manager",
    "Admin",
    "Viewer",
    "Finance",
  ]);
  const sheet = host.querySelector('[aria-label="Role for Dipak"]')!;
  expect(sheet.textContent).toContain("Sees the whole team's leads");
  expect(
    sheet.querySelector<HTMLButtonElement>('[data-role="member"]')!.disabled,
  ).toBe(true);
  await select("Role for Dipak", "manager");
  expect(writes()).toHaveLength(0);
  await confirm();
  expect(writes()).toHaveLength(1);
  expect(writes()[0][1].method).toBe("PATCH");
  expect(JSON.parse(String(writes()[0][1].body))).toEqual({ role: "manager" });
});

it("asks an owner of three sellers once for a manager, and never where there is one", () => {
  const person = (role: OrgMember["role"], status = "active") =>
    ({ role, status, email: null }) as unknown as OrgMember;
  const sellers = [person("member"), person("member"), person("member")];
  expect(needsManager([person("owner"), ...sellers])).toBe(true);
  expect(needsManager([person("owner"), ...sellers.slice(1)])).toBe(false);
  expect(needsManager([...sellers.slice(1), person("member", "invited")])).toBe(
    false,
  );
  expect(needsManager([...sellers, person("manager")])).toBe(false);
  expect(needsManager([...sellers, person("manager", "invited")])).toBe(false);
});

it.each([
  ["owner", true],
  ["admin", true],
  ["manager", true],
  ["viewer", false],
  ["finance", false],
  ["member", false],
])("has the way to Team today for whoever leads: %s", async (role, there) => {
  routes["/v1/organisation"] = {
    ...(routes["/v1/organisation"] as object),
    role,
  };
  const spaces = routes["/v1/me/sales-xray-workspaces"] as {
    workspaces: { tenant_id: string; role: string | null }[];
  };
  spaces.workspaces[1].role = role;
  await render();
  await click("Members");
  expect(host.querySelectorAll('a[href="/organisation/team"]')).toHaveLength(
    there ? 1 : 0,
  );
});
