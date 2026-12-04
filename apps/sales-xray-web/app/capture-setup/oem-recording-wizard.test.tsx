import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceAccessContext } from "../workspace-access";
import { OemRecordingWizard } from "./oem-recording-wizard";
import { permissionItems } from "./permissions-rules";
import { oemFamily, oemGuide, OEM_BRANDS } from "./oem-recording-guide";
import {
  parseSetup,
  type RecordingVerification,
  type RecorderProfile,
} from "../leads/native-phone";

const mocks = vi.hoisted(() => ({
  health: vi.fn(),
  test: vi.fn(),
  recorder: vi.fn(),
  status: vi.fn(),
  open: vi.fn(),
  folder: vi.fn(),
  callAccess: vi.fn(),
  callLog: vi.fn(),
  signal: null as null | ((event: string) => void),
}));
vi.mock("../leads/native-phone", async (original) => ({
  ...(await original<object>()),
  recordingHealth: mocks.health,
  setupTest: mocks.test,
  recorderStatus: mocks.recorder,
  setupStatus: mocks.status,
  recorderOpen: mocks.open,
  pickRecordingsFolder: mocks.folder,
  askCallAccess: mocks.callAccess,
  callLogSetup: mocks.callLog,
  onPhoneSignal: (cb: (event: string) => void) => {
    mocks.signal = cb;
    return () => {
      mocks.signal = null;
    };
  },
}));
(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
const profile: RecorderProfile = {
  kind: "folder",
  maker: "oneplus",
  dialerLabel: "ODialer",
  classification: "odialer",
  recording: "unknown",
  folders: [],
  switchTo: null,
};
const status = () =>
  parseSetup({
    checks: {},
    family: "oneplus",
    device: "fictional-install",
    folderPickSupported: true,
    folderPicked: true,
    recorderProfile: profile,
  })!;
const verification = (
  extra: Partial<RecordingVerification> = {},
): RecordingVerification => ({
  available: true,
  passed: false,
  state: "waiting",
  requestedAt: 1000,
  provedAt: null,
  callSeconds: null,
  recordingsFound: 3,
  countLimited: false,
  latestFile: "local-only.m4a",
  latestAt: 900,
  hoursSinceLatest: 2,
  ...extra,
});
const health = (state = "waiting_first") => ({ state });
let node: HTMLDivElement, root: Root;
let account = "person-a";
const done = vi.fn(),
  later = vi.fn();
async function render(extra = {}) {
  await act(async () =>
    root.render(
      <WorkspaceAccessContext.Provider
        value={{
          status: "ready",
          authenticated: true,
          context: {
            tenantId: "tenant-a",
            personId: account,
            sessionId: "session-a",
          },
          retry: () => {},
        }}
      >
        <OemRecordingWizard
          status={status()}
          onDone={done}
          onLater={later}
          {...extra}
        />
      </WorkspaceAccessContext.Provider>,
    ),
  );
}
const buttons = () => [...node.querySelectorAll("button")];
async function click(label: string) {
  const button = buttons().find((b) => b.textContent === label);
  expect(button, label).toBeTruthy();
  expect(button!.disabled).toBe(false);
  await act(async () => button!.click());
}
beforeEach(() => {
  vi.clearAllMocks();
  account = "person-a";
  done.mockReset();
  later.mockReset();
  mocks.health.mockResolvedValue(health());
  mocks.test.mockResolvedValue(verification());
  mocks.recorder.mockResolvedValue(profile);
  mocks.status.mockResolvedValue(status());
  mocks.open.mockResolvedValue(true);
  node = document.createElement("div");
  document.body.append(node);
  root = createRoot(node);
});
afterEach(async () => {
  await act(async () => root.unmount());
  node.remove();
});

describe("OEM recording setup", () => {
  it("covers every native brand key and aliases with recording, battery and auto-start paths", () => {
    expect(OEM_BRANDS).toHaveLength(17);
    for (const brand of OEM_BRANDS) {
      const guide = oemGuide(brand);
      expect(guide.family).toBe(brand);
      expect(guide.steps.length).toBeGreaterThan(1);
      expect(guide.battery).toContain("Sales X-Ray");
      expect(guide.autostart).toMatch(/Sales X-Ray|Battery/);
    }
    expect(oemFamily("POCO")).toBe("xiaomi");
    expect(oemFamily("iqoo")).toBe("vivo");
    expect(oemFamily("HMD")).toBe("nokia");
    expect(oemFamily("CMF")).toBe("nothing");
    expect(oemGuide("samsung").steps.join(" ")).toContain(
      "Numbers not in your contacts",
    );
  });
  it("explains ODialer and rechecks the actual default; a settings tap is not success", async () => {
    await render();
    expect(node.textContent).toContain("Android 12");
    await click("Choose default Phone app");
    expect(mocks.open).toHaveBeenCalledWith("defaultDialer");
    expect(mocks.recorder).not.toHaveBeenCalled();
    mocks.recorder.mockResolvedValue({
      ...profile,
      kind: "unsupported",
      dialerLabel: "Truecaller",
    });
    await click("I've switched → Check again");
    expect(node.textContent).toContain("Truecaller cannot provide");
    expect(
      buttons().find((b) => b.textContent === "Continue to Folder")!.disabled,
    ).toBe(true);
    mocks.recorder.mockResolvedValue(profile);
    await click("I've switched → Check again");
    expect(
      buttons().find((b) => b.textContent === "Continue to Folder")!.disabled,
    ).toBe(false);
  });
  it("notices a switch back on resume and removes a previous verified result", async () => {
    mocks.test.mockResolvedValue(
      verification({
        passed: true,
        state: "verified",
        provedAt: 2000,
        callSeconds: 12,
      }),
    );
    await render();
    await click("3. Verify");
    expect(node.textContent).toContain("Recording verified");
    mocks.recorder.mockResolvedValue({
      ...profile,
      kind: "unsupported",
      dialerLabel: "Truecaller",
    });
    mocks.test.mockResolvedValue(
      verification({ passed: false, state: "setup_changed" }),
    );
    await act(async () => mocks.signal?.("resume"));
    expect(node.textContent).toContain("Truecaller");
    expect(node.textContent).not.toContain("Recording verified");
    expect(
      buttons().find((b) => b.textContent === "Finish recording setup")!
        .disabled,
    ).toBe(true);
  });
  it("shows optional Xiaomi hidden-dialer and Google Share/manual fallback", async () => {
    await render({
      status: {
        ...status(),
        family: "xiaomi",
        recorder: { ...profile, kind: "private", dialerLabel: "Google Phone" },
      },
    });
    expect(node.textContent).toContain("*#*#556688#*#*");
    expect(node.textContent).toContain("*#*#4838#*#*");
    expect(node.textContent).toContain("Share → Sales X-Ray");
    expect(node.querySelector("a[href]")?.textContent).toContain("Attach");
  });
  it("starts an explicit local attempt and waits for a real lead call, not an old file", async () => {
    await render();
    await click("Continue to Folder");
    await click("Continue to Verify");
    expect(node.textContent).toContain("Waiting for your first recorded call");
    expect(node.textContent).toContain("local-only.m4a");
    expect(done).not.toHaveBeenCalled();
    await click("Start a new test");
    expect(mocks.test).toHaveBeenCalledWith(
      "tenant-a:person-a",
      "setupTestBegin",
    );
    await click("Test detection");
    expect(mocks.test).toHaveBeenCalledWith(
      "tenant-a:person-a",
      "setupTestDetection",
    );
    expect(done).not.toHaveBeenCalled();
    expect(node.textContent).toContain("at least 10 seconds");
    expect(node.textContent).toContain("wait 15 seconds");
  });
  it("only finishes after re-reading a passed proof, without sending display metadata", async () => {
    await render();
    await click("3. Verify");
    mocks.test.mockResolvedValue(
      verification({
        passed: true,
        state: "verified",
        provedAt: 3000,
        callSeconds: 12,
      }),
    );
    await click("Test detection");
    await click("Finish recording setup");
    expect(done).toHaveBeenCalledOnce();
    for (const args of mocks.test.mock.calls) expect(args).toHaveLength(2);
    expect(JSON.stringify(mocks.health.mock.calls)).not.toContain("local-only");
  });
  it("keeps a revoked or stale finish unverified", async () => {
    mocks.test.mockResolvedValue(
      verification({
        passed: true,
        state: "verified",
        provedAt: 3000,
        callSeconds: 12,
      }),
    );
    await render();
    await click("3. Verify");
    mocks.test.mockResolvedValue(verification({ state: "setup_changed" }));
    await click("Finish recording setup");
    expect(done).not.toHaveBeenCalled();
    expect(node.textContent).toContain("Recording is not verified");
  });
  it("does not turn a network or old-app failure into success and allows retry", async () => {
    await render();
    await click("3. Verify");
    mocks.test.mockResolvedValue(null);
    await click("Test detection");
    expect(node.textContent).toContain("Recording is not verified");
    expect(done).not.toHaveBeenCalled();
    mocks.test.mockResolvedValue(verification());
    await click("Start a new test");
    expect(node.textContent).not.toContain("Test detection is unavailable");
  });
  it("saves no-recorder through the existing scoped health reporter and retains manual attach", async () => {
    await render();
    mocks.health.mockResolvedValue(health("no_recorder"));
    await click("My phone has no recorder");
    expect(mocks.health).toHaveBeenCalledWith(
      "tenant-a:person-a",
      "captureHealthNoRecorder",
      true,
    );
    expect(node.textContent).toContain("Recording reminders are off");
    expect(node.textContent).toContain("Attach a recording");
    expect(node.textContent).not.toContain("Start a new test");
    await click("Continue with manual attach");
    expect(later).toHaveBeenCalledOnce();
    expect(done).not.toHaveBeenCalled();
  });
  it("never claims no-recorder was saved when native did not confirm", async () => {
    await render();
    mocks.health.mockResolvedValue(null);
    await click("My phone has no recorder");
    expect(node.textContent).toContain("could not save");
    expect(node.textContent).not.toContain("Recording reminders are off");
  });
  it("ignores late proof after an account switch", async () => {
    await render();
    await click("3. Verify");
    let finish!: (v: RecordingVerification) => void;
    mocks.test.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const button = buttons().find((b) => b.textContent === "Test detection")!;
    await act(async () => {
      button.click();
    });
    account = "person-b";
    mocks.test.mockResolvedValue(verification());
    await render();
    await act(async () =>
      finish(
        verification({
          passed: true,
          state: "verified",
          provedAt: 3000,
          callSeconds: 12,
        }),
      ),
    );
    expect(node.textContent).not.toContain("Recording verified");
    expect(done).not.toHaveBeenCalled();
  });
});

it("keeps no-recorder phones out of the recordings permission prompt", () => {
  const manual = {
    ...status(),
    captureHealth: {
      state: "no_recorder",
      cause: "no_recorder",
      title: "No recorder",
      body: "Manual attach",
      fix: "manual",
      consecutiveMisses: 0,
      lastFoundAt: null,
      checkedAt: 1000,
    },
  } as ReturnType<typeof status>;
  expect(
    permissionItems(manual, { organisation: true }).find(
      (row) => row.key === "recordings",
    )?.state,
  ).toBe("elsewhere");
});
