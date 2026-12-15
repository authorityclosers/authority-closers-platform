import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import {
  RecordingHealthCard,
  RecordingHealthView,
} from "./recording-health-card";
import { CaptureCoverageView } from "./capture-coverage";
import {
  WorkspaceAccessContext,
  type WorkspaceAccessValue,
} from "../workspace-access";
import {
  recordingHealth,
  CAPTURE_HEALTH_STATES,
  type RecordingHealth,
} from "../leads/native-phone";

vi.mock("../leads/native-phone", async (original) => ({
  ...(await original<typeof import("../leads/native-phone")>()),
  inPhoneApp: () => true,
  recordingHealth: vi.fn(),
  onPhoneSignal: () => () => {},
}));
vi.mock("../capture-setup/capture-setup-gate", () => ({
  openCaptureSetup: vi.fn(),
}));
(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
let host: HTMLDivElement;
const health: RecordingHealth = {
  state: "permission_lost",
  cause: "folder_access_lost",
  title: "Folder access lost",
  body: "Choose the folder again.",
  fix: "folder",
  consecutiveMisses: 3,
  lastFoundAt: null,
  checkedAt: 1234,
};
async function render(view: React.ReactNode) {
  if (!root) {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  }
  await act(async () => {
    root?.render(view);
  });
}
const access = (personId: string): WorkspaceAccessValue => ({
  status: "ready",
  authenticated: true,
  context: { personId, tenantId: "org", sessionId: "session" },
  retry: () => {},
});
const card = (personId: string) => (
  <WorkspaceAccessContext.Provider value={access(personId)}>
    <RecordingHealthCard />
  </WorkspaceAccessContext.Provider>
);
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  host?.remove();
  vi.clearAllMocks();
});

it.each(CAPTURE_HEALTH_STATES)(
  "keeps %s visible and offers its repair",
  async (state) => {
    const fix = vi.fn();
    await render(
      <RecordingHealthView
        health={{ ...health, state, title: `State: ${state}` }}
        onFix={fix}
        onNoRecorder={() => {}}
      />,
    );
    expect(
      host.querySelector(`[data-state="${state}"]`)?.textContent,
    ).toContain(`State: ${state}`);
    expect(host.textContent).toContain("3 consecutive calls");
    // Marked as having no recorder, looking again is the step offered.
    const repair =
      state === "no_recorder" ? "Check recorder again" : "Choose folder";
    await act(async () =>
      [...host.querySelectorAll("button")]
        .find((b) => b.textContent === repair)
        ?.click(),
    );
    if (state !== "no_recorder") expect(fix).toHaveBeenCalledOnce();
  },
);
it("never offers 'no recorder' once the phone shows one, and asks before marking", async () => {
  const mark = vi.fn();
  // Dipak's Xiaomi: recordings are found, so the choice is not offered.
  await render(
    <RecordingHealthView
      health={{ ...health, lastFoundAt: 1200 }}
      onFix={() => {}}
      onNoRecorder={mark}
    />,
  );
  expect(host.textContent).not.toContain("This phone has no recorder");
  await render(
    <RecordingHealthView
      health={{ ...health, state: "ready", fix: "setup" }}
      onFix={() => {}}
      onNoRecorder={mark}
    />,
  );
  expect(host.textContent).not.toContain("This phone has no recorder");
  // Nothing seen yet: offered, but one tap only asks.
  await render(
    <RecordingHealthView
      health={health}
      onFix={() => {}}
      onNoRecorder={mark}
    />,
  );
  const tap = (label: string) =>
    act(async () =>
      [...host.querySelectorAll("button")]
        .find((b) => b.textContent === label)
        ?.click(),
    );
  await tap("This phone has no recorder");
  expect(mark).not.toHaveBeenCalled();
  expect(host.textContent).toContain("Stop waiting for recordings");
  await tap("Keep waiting");
  expect(mark).not.toHaveBeenCalled();
  expect(host.textContent).toContain("This phone has no recorder");
  await tap("This phone has no recorder");
  await tap("Yes, no recorder");
  expect(mark).toHaveBeenCalledExactlyOnceWith(true);
});
it("makes checking again the main step once marked", async () => {
  const mark = vi.fn();
  await render(
    <RecordingHealthView
      health={{ ...health, state: "no_recorder", fix: "manual" }}
      onFix={() => {}}
      onNoRecorder={mark}
    />,
  );
  const again = [...host.querySelectorAll("button")].find(
    (b) => b.textContent === "Check recorder again",
  );
  expect(again?.className).toContain("recPrimary");
  expect(host.querySelector('a[href="/analysis/new"]')).not.toBeNull();
  await act(async () => again?.click());
  expect(mark).toHaveBeenCalledExactlyOnceWith(false);
});
it("does not claim ready when a reading is absent", async () => {
  await render(
    <RecordingHealthView
      health={null}
      onFix={() => {}}
      onNoRecorder={() => {}}
    />,
  );
  expect(host.textContent).toContain("Recording status unavailable");
  expect(host.querySelector('[data-state="ready"]')).toBeNull();
});
it("reads local health offline and repairs with the bound identity", async () => {
  vi.mocked(recordingHealth).mockResolvedValue(health);
  await render(card("one"));
  expect(recordingHealth).toHaveBeenCalledExactlyOnceWith("org:one");
  expect(host.textContent).toContain("Folder access lost");
  await act(async () =>
    [...host.querySelectorAll("button")]
      .find((b) => b.textContent === "Choose folder")
      ?.click(),
  );
  expect(recordingHealth).toHaveBeenLastCalledWith(
    "org:one",
    "captureHealthFix",
    undefined,
  );
});
it("binds an unconfigured account before offering local health", async () => {
  vi.mocked(recordingHealth)
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(health);
  await render(card("one"));
  expect(recordingHealth).toHaveBeenNthCalledWith(
    2,
    "org:one",
    "captureHealthBind",
  );
  expect(host.textContent).toContain("Folder access lost");
});
it("waits for durable no-recorder acknowledgement and offers manual attach", async () => {
  vi.mocked(recordingHealth)
    .mockResolvedValueOnce(health)
    .mockResolvedValueOnce({
      ...health,
      state: "no_recorder",
      fix: "manual",
      title: "This phone has no call recorder",
    });
  await render(card("one"));
  await act(async () =>
    [...host.querySelectorAll("button")]
      .find((b) => b.textContent === "This phone has no recorder")
      ?.click(),
  );
  await act(async () =>
    [...host.querySelectorAll("button")]
      .find((b) => b.textContent === "Yes, no recorder")
      ?.click(),
  );
  expect(recordingHealth).toHaveBeenLastCalledWith(
    "org:one",
    "captureHealthNoRecorder",
    true,
  );
  expect(host.querySelector('a[href="/analysis/new"]')).not.toBeNull();
});
it("rejects an old account's late reading", async () => {
  let resolve!: (value: RecordingHealth) => void;
  vi.mocked(recordingHealth)
    .mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    )
    .mockResolvedValue({ ...health, title: "New phone state" });
  await render(card("one"));
  await render(card("two"));
  await act(async () => resolve(health));
  expect(host.textContent).toContain("New phone state");
  expect(host.textContent).not.toContain("Folder access lost");
});
it("shows found coverage and quality caveats without treating no calls as zero percent", async () => {
  await render(
    <CaptureCoverageView
      value={{
        periods: [
          { days: 7, answered: 2, found: 1, rate: 50 },
          { days: 30, answered: 0, found: 0, rate: null },
        ],
        truncated: true,
        notes: {
          unmatched_calls: 2,
          dials_without_outcome: 3,
          no_sync_24h: true,
        },
      }}
    />,
  );
  for (const words of [
    "7 days: 50% (1/2)",
    "30 days: No answered calls",
    "Don't upload",
    "2 calls the phone could not confirm",
    "3 dials without an outcome",
    "No call-history sync",
    "most recent calls only",
  ])
    expect(host.textContent).toContain(words);
});
