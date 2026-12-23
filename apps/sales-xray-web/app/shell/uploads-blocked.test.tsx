import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AutoCaptureStatus, CallLogStatus } from "../leads/native-phone";
import {
  WorkspaceAccessContext,
  type WorkspaceAccessValue,
} from "../workspace-access";
import { UploadsBlockedBanner, UPLOADS_BLOCKED_ID } from "./uploads-blocked";
import {
  bannerPage,
  blockedWords,
  uploadsBlocked,
} from "./uploads-blocked-rules";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const phone = vi.hoisted(() => ({
  inApp: true,
  log: null as CallLogStatus | null,
  capture: null as AutoCaptureStatus | null,
  notices: [] as {
    id: string;
    title: string;
    action?: { label: string; href?: string };
  }[],
  dismissed: [] as string[],
}));

vi.mock("../leads/native-phone", () => ({
  inPhoneApp: () => phone.inApp,
  callLogStatus: async () => phone.log,
  autoCaptureStatus: async () => phone.capture,
  callLogSyncNow: async () => phone.log,
  autoCaptureRetry: async () => phone.capture,
  onPhoneSignal: () => () => undefined,
}));
vi.mock("../notice-center", () => ({
  notify: (notice: { id: string; title: string; action?: { label: string } }) =>
    phone.notices.push(notice),
  dismissNotice: (id: string) => phone.dismissed.push(id),
}));
vi.mock("../app-compatibility-provider", () => ({
  PLAY_LISTING: "https://play.google.com/store/apps/details?id=x",
}));

const log = (extra: Partial<CallLogStatus>): CallLogStatus => ({
  on: true,
  access: true,
  sims: [],
  sim: "",
  lastSyncMs: null,
  lastLogged: 0,
  state: "ok",
  ...extra,
});

describe("which calls are held back, and why", () => {
  it("says nothing while calls flow", () => {
    expect(uploadsBlocked(null, null)).toBeNull();
    expect(uploadsBlocked(log({}), null)).toBeNull();
    expect(uploadsBlocked(log({ state: "offline" }), null)).toBeNull();
    // Logging off by the seller's choice is not a fault.
    expect(
      uploadsBlocked(log({ on: false, state: "refused" }), null),
    ).toBeNull();
  });

  it("asks for an update when the server refuses this app", () => {
    expect(uploadsBlocked(log({ state: "refused" }), null)).toEqual({
      kind: "update",
      calls: 0,
    });
    const words = blockedWords({ kind: "update", calls: 0 });
    expect(words.action).toBe("Update the app");
    expect(words.message).toContain("wait on this phone");
  });

  it("never asks for an update in Personal, where no app logs calls", () => {
    const refused = log({ state: "refused" });
    expect(uploadsBlocked(refused, null, false)).toBeNull();
    expect(uploadsBlocked(refused, null, true)?.kind).toBe("update");
    // A phone that is signed out still says so.
    const capture = {
      supported: true,
      on: true,
      wifiOnly: false,
      held: { signed_out: 2 },
    } as AutoCaptureStatus;
    expect(uploadsBlocked(refused, capture, false)).toEqual({
      kind: "sign_in",
      calls: 2,
    });
  });

  it("asks to sign in again for a signed-out phone, counting waiting calls", () => {
    expect(uploadsBlocked(log({ state: "signed_out" }), null)).toEqual({
      kind: "sign_in",
      calls: 0,
    });
    const capture = {
      supported: true,
      on: true,
      wifiOnly: false,
      held: { signed_out: 3 },
    } as AutoCaptureStatus;
    expect(uploadsBlocked(null, capture)).toEqual({
      kind: "sign_in",
      calls: 3,
    });
    expect(blockedWords({ kind: "sign_in", calls: 3 }).message).toContain(
      "3 lead calls wait on this phone.",
    );
    expect(blockedWords({ kind: "sign_in", calls: 1 }).message).toContain(
      "1 lead call waits",
    );
  });

  it("uploads that a sign-out switched off are turned on, not tried again", () => {
    const capture = {
      supported: true,
      on: false,
      wifiOnly: false,
      health: "signed_out",
      healthCalls: 2,
    } as AutoCaptureStatus;
    const blocked = uploadsBlocked(log({ state: "signed_out" }), capture);
    expect(blocked).toEqual({ kind: "turn_on", calls: 2 });
    const words = blockedWords(blocked!);
    expect(words.title).toContain("signed out");
    expect(words.message).toContain("2 lead calls wait on this phone.");
    expect(words.action).toBe("Turn uploads on");
  });

  it("shows only where sellers work, never on a call report", () => {
    expect(bannerPage("/")).toBe(true);
    expect(bannerPage("/dashboard")).toBe(true);
    expect(bannerPage("/leads/")).toBe(true);
    expect(bannerPage("/settings/privacy")).toBe(true);
    expect(bannerPage("/calls")).toBe(false);
    expect(bannerPage("/reports")).toBe(false);
    expect(bannerPage("/xray-report")).toBe(false);
  });
});

describe("the banner", () => {
  let root: Root;
  let host: HTMLDivElement;
  beforeEach(() => {
    phone.inApp = true;
    phone.log = null;
    phone.capture = null;
    phone.notices = [];
    phone.dismissed = [];
    window.history.replaceState(null, "", "/leads");
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("puts up one card with the fix, and nothing in a browser", async () => {
    phone.log = log({ state: "refused" });
    await act(async () => root.render(<UploadsBlockedBanner />));
    expect(phone.notices).toHaveLength(1);
    expect(phone.notices[0].id).toBe(UPLOADS_BLOCKED_ID);
    expect(phone.notices[0].action?.label).toBe("Update the app");
    act(() => root.unmount());
    phone.inApp = false;
    phone.notices = [];
    root = createRoot(host);
    await act(async () => root.render(<UploadsBlockedBanner />));
    expect(phone.notices).toHaveLength(0);
  });

  it("follows the workspace: nothing in Personal, the update in a company", async () => {
    const access = (tenantId: string) =>
      ({
        status: "ready",
        authenticated: true,
        workspaces: [
          { tenant_id: "mine", kind: "personal" },
          { tenant_id: "firm", kind: "organisation" },
        ],
        context: { personId: "p", sessionId: "s", tenantId },
        retry: () => undefined,
      }) as unknown as WorkspaceAccessValue;
    const show = (tenantId: string) =>
      act(async () =>
        root.render(
          <WorkspaceAccessContext.Provider value={access(tenantId)}>
            <UploadsBlockedBanner />
          </WorkspaceAccessContext.Provider>,
        ),
      );
    phone.log = log({ state: "refused" });
    await show("mine");
    expect(phone.notices).toHaveLength(0);
    await show("firm");
    expect(phone.notices.map((notice) => notice.action?.label)).toEqual([
      "Update the app",
    ]);
    // Back in Personal it goes, and in the company it comes again.
    await show("mine");
    expect(phone.dismissed).toContain(UPLOADS_BLOCKED_ID);
    expect(phone.notices).toHaveLength(1);
    await show("firm");
    expect(phone.notices).toHaveLength(2);
  });

  it("opens Call uploads for the switch, and stays off that page itself", async () => {
    phone.capture = {
      supported: true,
      on: false,
      wifiOnly: false,
      health: "signed_out",
    } as AutoCaptureStatus;
    await act(async () => root.render(<UploadsBlockedBanner />));
    expect(phone.notices.map((notice) => notice.action)).toEqual([
      expect.objectContaining({
        label: "Turn uploads on",
        href: "/settings/call-uploads",
      }),
    ]);
    act(() => root.unmount());
    phone.notices = [];
    window.history.replaceState(null, "", "/settings/call-uploads/");
    root = createRoot(host);
    await act(async () => root.render(<UploadsBlockedBanner />));
    expect(phone.notices).toHaveLength(0);
  });

  it("stays off a call report page", async () => {
    window.history.replaceState(null, "", "/calls");
    phone.log = log({ state: "signed_out" });
    await act(async () => root.render(<UploadsBlockedBanner />));
    expect(phone.notices).toHaveLength(0);
  });
});
