// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../dashboard/dashboard-data", () => ({
  readCallSummary: async () => ({ total: 4 }),
}));

// The profile a member signs in with: a role (job title) or not.
let profile: Record<string, unknown> = { title: "Telecaller" };
vi.mock("../account-profile-client", () => ({
  readAccountProfile: async () => ({
    name: "Asha Example",
    email: "asha@example.com",
    phone_number_e164: null,
    phone_verified: false,
    profile_complete: false,
    revision: 1,
    ...profile,
  }),
}));

import { WorkspaceAccessContext } from "../workspace-access";
import { FirstRunGate } from "./first-run-gate";
import {
  ABOUT_PATH,
  FIRST_RUN_ATTRIBUTE,
  noteFreshSignIn,
  PICK_PATH,
  readSetupMark,
} from "./setup-state";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const PERSON = "00000000-0000-4000-8000-000000000001";
const workspace = (tenant: string, kind: "personal" | "organisation") => ({
  tenant_id: tenant,
  kind,
  name: kind === "personal" ? "Personal" : "Fictional Homes",
  role: kind === "personal" ? null : ("member" as const),
  sales_xray_enabled: true,
});

let root: Root;
let host: HTMLDivElement;
let replace: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  profile = { title: "Telecaller" };
  window.localStorage.clear();
  window.sessionStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  replace = vi
    .spyOn(window.location, "replace")
    .mockImplementation(() => undefined);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.documentElement.removeAttribute(FIRST_RUN_ATTRIBUTE);
  vi.restoreAllMocks();
});

async function mount(
  workspaces: ReturnType<typeof workspace>[],
  gate = <FirstRunGate />,
) {
  await act(async () =>
    root.render(
      <WorkspaceAccessContext.Provider
        value={{
          status: "ready",
          authenticated: true,
          context: { personId: PERSON, sessionId: "s", tenantId: "t" },
          workspaces,
          retry: () => {},
        }}
      >
        {gate}
      </WorkspaceAccessContext.Provider>,
    ),
  );
  await act(async () => {
    for (let index = 0; index < 6; index += 1) await Promise.resolve();
  });
}

// Owner, 25 Oct 2026: where to work is asked right after a sign-in, and the
// phone setup waits meanwhile (one flow, one screen at a time).
it("asks where to work after a sign-in with two workspaces", async () => {
  noteFreshSignIn();
  await mount([workspace("a", "personal"), workspace("b", "organisation")]);
  expect(replace).toHaveBeenCalledWith(PICK_PATH);
  expect(document.documentElement.hasAttribute(FIRST_RUN_ATTRIBUTE)).toBe(true);
});

it("lets the phone setup go on when there is nothing to ask", async () => {
  noteFreshSignIn();
  await mount([workspace("b", "organisation")]);
  expect(replace).not.toHaveBeenCalled();
  expect(document.documentElement.hasAttribute(FIRST_RUN_ATTRIBUTE)).toBe(
    false,
  );
});

it("asks nothing on a later visit", async () => {
  await mount([workspace("a", "personal"), workspace("b", "organisation")]);
  expect(replace).not.toHaveBeenCalled();
});

// Owner, 10 Dec 2026: a member who has never added a role or a photo is asked
// for those two once, right after their first sign-in.
it("asks a member with no role and no photo about themselves", async () => {
  profile = {};
  noteFreshSignIn();
  await mount([workspace("b", "organisation")]);
  expect(replace).toHaveBeenCalledWith(ABOUT_PATH);
  expect(readSetupMark(PERSON)).toBeNull();
});

it("asks nothing of a member who has a photo", async () => {
  profile = {
    avatar_url: `/v1/people/${PERSON}/photo?v=1a2b3c4d`,
  };
  noteFreshSignIn();
  await mount([workspace("b", "organisation")]);
  expect(replace).not.toHaveBeenCalled();
  expect(readSetupMark(PERSON)).toBe("not-needed");
});

it("asks on the website's Home too, where a sign-in lands, not in the phone apps", async () => {
  const two = [
    workspace("00000000-0000-4000-8000-000000000002", "personal"),
    workspace("00000000-0000-4000-8000-000000000003", "organisation"),
  ];
  noteFreshSignIn();
  const agent = vi
    .spyOn(window.navigator, "userAgent", "get")
    .mockReturnValue("Mozilla/5.0 (Linux; Android 15) SalesXrayApp/1.0.190");
  await mount(two, <FirstRunGate website />);
  expect(replace).not.toHaveBeenCalled();
  expect(document.documentElement.hasAttribute(FIRST_RUN_ATTRIBUTE)).toBe(
    false,
  );
  await act(async () => root.unmount());
  agent.mockRestore();
  root = createRoot(host);
  await mount(two, <FirstRunGate website />);
  expect(replace).toHaveBeenCalledWith(PICK_PATH);
});
