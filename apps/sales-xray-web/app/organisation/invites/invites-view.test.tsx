// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { SELECT_WORKSPACE_EVENT } from "../../call-ownership";
import { resetInvitesForTests } from "../../shell/invites-store";
import { WorkspaceAccessContext } from "../../workspace-access";
import { joinedWith } from "../../welcome/joined";
import { ABOUT_PATH } from "../../welcome/setup-state";
import { InvitesView } from "./invites-view";

vi.mock("../../acquisition-shell", () => ({
  AcquisitionShell: ({ children }: { children: ReactNode }) => (
    <main>{children}</main>
  ),
}));
// The sign-in has its own tests; here only that it is what a visitor meets.
vi.mock("../../account-auth", () => ({
  AccountAuth: ({ title, line }: { title?: ReactNode; line?: ReactNode }) => (
    <section data-testid="sign-in">
      <h1>{title}</h1>
      <p>{line}</p>
    </section>
  ),
}));
(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const personId = "00000000-0000-4000-8000-000000000001";
const inviteId = "00000000-0000-4000-8000-000000000002";
const otherInvite = "00000000-0000-4000-8000-000000000005";
const tenantId = "00000000-0000-4000-8000-000000000003";
const row = {
  invite_id: inviteId,
  tenant_id: tenantId,
  organisation_name: "Brightline Coaching",
  role: "member",
  invited_at: "2026-10-10T09:00:00Z",
  expires_at: "2026-10-17T09:00:00Z",
};
let root: Root;
let host: HTMLDivElement;
let invites: { status: number; body: unknown };
let accept: { status: number; body: unknown };
let membership: { status: number; body: unknown };
let profile: { status: number; body: unknown };
let fetchMock: ReturnType<typeof vi.fn>;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

beforeEach(() => {
  resetInvitesForTests();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  invites = { status: 200, body: { invites: [row] } };
  accept = {
    status: 200,
    body: {
      invite_id: inviteId,
      tenant_id: tenantId,
      person_id: personId,
      role: "member",
      status: "accepted",
    },
  };
  membership = { status: 200, body: { member: false } };
  profile = { status: 404, body: { detail: "Not Found" } };
  fetchMock = vi.fn(async (path: string, init?: RequestInit) => {
    if (path.endsWith("/membership"))
      return json(membership.body, membership.status);
    if (path === "/v1/organisation/invites") {
      return json(invites.body, invites.status);
    }
    if (path.endsWith("/accept") && init?.method === "POST")
      return json(accept.body, accept.status);
    if (path === "/v1/me/sales-xray-profile")
      return json(profile.body, profile.status);
    return json({ detail: "Not Found" }, 404);
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function render(id: string | null, authenticated = true) {
  await act(async () =>
    root.render(
      <WorkspaceAccessContext.Provider
        value={{
          status: authenticated ? "ready" : "unauthenticated",
          authenticated,
          context: authenticated
            ? { personId, sessionId: "s-1", tenantId: "personal" }
            : null,
          retry: () => {},
          requestAccountSignIn: () => {},
        }}
      >
        <InvitesView inviteId={id} />
      </WorkspaceAccessContext.Provider>,
    ),
  );
  await act(async () => {});
}
/** A key by its words, or by the name a reader hears. */
const key = (text: string) =>
  [...host.querySelectorAll<HTMLElement>("button, a")].find(
    (item) =>
      item.textContent === text || item.getAttribute("aria-label") === text,
  );

it("joins the invitation from the email link and opens the organisation", async () => {
  invites.body = {
    invites: [
      { ...row, invite_id: otherInvite, organisation_name: "Other" },
      row,
    ],
  };
  const moved = vi.fn();
  window.addEventListener(SELECT_WORKSPACE_EVENT, moved);
  await render(inviteId);
  // The linked invitation is the page and alone has the main button.
  expect(host.querySelector("h1")?.textContent).toContain(
    "Brightline Coaching",
  );
  expect(host.textContent).toContain("You join as a seller.");
  const join = key("Join Brightline Coaching")!;
  expect(join.textContent).toBe("Join");
  expect(key("Join Other")!.className).not.toBe(join.className);
  await act(async () => join.click());
  await act(async () => {});
  const [url, init] = fetchMock.mock.calls.find(([path]) =>
    String(path).endsWith("/accept"),
  ) as [string, RequestInit];
  expect(url).toBe(`/v1/organisation/invites/${inviteId}/accept`);
  expect(new Headers(init.headers).get("Idempotency-Key")).toMatch(
    /^[\da-f]{8}-[\da-f]{4}-4/,
  );
  expect(moved).toHaveBeenCalledTimes(1);
  expect((moved.mock.calls[0][0] as CustomEvent).detail).toEqual({
    tenantId,
    next: "/leads",
  });
  // While the shell moves (or if its move fails), the page says so and
  // offers their work there again; nothing is left spinning.
  expect(host.textContent).toContain("You are in Brightline Coaching");
  await act(async () => key(joinedWith("member").label)!.click());
  expect(moved).toHaveBeenCalledTimes(2);
  window.removeEventListener(SELECT_WORKSPACE_EVENT, moved);
});

it("says plainly when the linked invitation isn't open for this account", async () => {
  invites.body = { invites: [] };
  await render(inviteId);
  expect(host.querySelector("h1")?.textContent).toBe(
    "This invitation won’t open",
  );
  expect(key("Use another account")).toBeDefined();
  // The way on names the page as every menu does.
  expect(key("Go to Home")?.getAttribute("href")).toBe("/dashboard");
});

it("says you're already in the organisation when its invitation is closed", async () => {
  invites.body = { invites: [] };
  membership = {
    status: 200,
    body: {
      member: true,
      tenant_id: tenantId,
      organisation_name: "Estate Autopilots",
    },
  };
  const moved = vi.fn();
  window.addEventListener(SELECT_WORKSPACE_EVENT, moved);
  await render(inviteId);
  expect(host.textContent).toContain("You are in Estate Autopilots");
  expect(host.textContent).not.toContain("won’t open");
  expect(
    fetchMock.mock.calls.some(
      ([path]) => path === `/v1/organisation/invites/${inviteId}/membership`,
    ),
  ).toBe(true);
  await act(async () => key("Open Estate Autopilots")!.click());
  expect((moved.mock.calls[0][0] as CustomEvent).detail).toEqual({
    tenantId,
    next: "/dashboard",
  });
  window.removeEventListener(SELECT_WORKSPACE_EVENT, moved);
});

it("keeps the invitation and offers a retry when joining fails", async () => {
  accept = { status: 503, body: { detail: "Try again in a moment." } };
  await render(inviteId);
  await act(async () => key("Join Brightline Coaching")!.click());
  await act(async () => {});
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "That did not work. Try again.",
  );
  const join = key("Join Brightline Coaching") as HTMLButtonElement;
  expect(join.disabled).toBe(false);
  // The same press again is the same request, never a second one.
  await act(async () => join.click());
  await act(async () => {});
  const sent = fetchMock.mock.calls
    .filter(([path]) => String(path).endsWith("/accept"))
    .map(([, init]) =>
      new Headers((init as RequestInit).headers).get("Idempotency-Key"),
    );
  expect(sent).toHaveLength(2);
  expect(sent[1]).toBe(sent[0]);
});

it("asks a joiner who never said their role about it before their work", async () => {
  profile = {
    status: 200,
    body: {
      name: "Asha Rao",
      email: "asha@example.test",
      phone_number_e164: null,
      phone_verified: false,
      profile_complete: false,
      revision: 1,
    },
  };
  const moved = vi.fn();
  window.addEventListener(SELECT_WORKSPACE_EVENT, moved);
  await render(inviteId);
  await act(async () => key("Join Brightline Coaching")!.click());
  await act(async () => {});
  expect((moved.mock.calls[0][0] as CustomEvent).detail).toEqual({
    tenantId,
    next: ABOUT_PATH,
  });
  window.removeEventListener(SELECT_WORKSPACE_EVENT, moved);
});

it("asks a signed-out visitor to sign in with the invited email", async () => {
  await render(inviteId, false);
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(host.textContent).toContain("Your team is waiting");
  });
  expect(host.textContent).toContain("Use the email that got the invitation.");
  expect(fetchMock).not.toHaveBeenCalled();
});

it("offers nothing it can't keep where the server has no invitations", async () => {
  invites = { status: 404, body: { detail: "Not Found" } };
  await render(inviteId);
  expect(host.textContent).toContain("Invitations aren’t available here yet");
  expect(key("Join Brightline Coaching")).toBeUndefined();
});
