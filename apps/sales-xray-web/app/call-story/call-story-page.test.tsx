import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const reads = vi.hoisted(() => ({
  preload: vi.fn(),
  look: vi.fn(),
  replace: vi.fn(),
  workspace: vi.fn(),
  opened: vi.fn(),
  rename: vi.fn(),
}));
vi.mock("../call-workspace", () => ({ openInCallWorkspace: reads.workspace }));
vi.mock("../shell/updates-store", () => ({ reportOpened: reads.opened }));
vi.mock("../call-label-client", () => ({ renameCall: reads.rename }));
vi.mock("../early-reads", () => ({
  earlyFetch: async (path: string) =>
    new Response("{}", { status: path.endsWith("/report") ? 409 : 404 }),
}));
vi.mock("../speaker-server-profiles", () => ({
  SpeakerServerProfiles: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../report-outcome-context", () => ({
  CallOutcomeProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: reads.replace }),
}));
vi.mock("../acquisition-shell", () => ({
  AcquisitionShell: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../report-preload", () => ({ preloadSavedReport: reads.preload }));
vi.mock("../acquisition-client", async (original) => ({
  ...(await original<typeof import("../acquisition-client")>()),
  acquisition: reads.look,
  parseProgress: (value: unknown) => value,
}));
vi.mock("../xray-report/apply-updates", () => ({
  useCallLead: () => [null, vi.fn()],
}));
vi.mock("./report-story", () => ({
  ReportStory: () => null,
  useWaysOn: () => ({}),
}));
vi.mock("../early-words", () => ({ useEarlyWords: () => null }));
vi.mock("./voice-stage", () => ({ VoiceStage: () => null }));

import {
  WorkspaceAccessContext,
  type WorkspaceAccessValue,
} from "../workspace-access";
import { ACQUISITION } from "../acquisition-client";
import { readPickUp } from "../pick-up";
import { CallStoryPage } from "./call-story-page";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const ID = "00000000-0000-4000-8000-000000000078";
const signedIn: WorkspaceAccessValue = {
  status: "ready",
  authenticated: true,
  context: { personId: "p", sessionId: "s", tenantId: "t" },
  retry: vi.fn(),
};
let root: Root;
const open = async (access: WorkspaceAccessValue = signedIn) => {
  const box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  await act(async () =>
    root.render(
      <WorkspaceAccessContext.Provider value={access}>
        <CallStoryPage callId={ID} />
      </WorkspaceAccessContext.Provider>,
    ),
  );
};
const heading = () => document.querySelector("h1")?.textContent;

beforeEach(() => {
  vi.useFakeTimers();
  for (const read of Object.values(reads)) read.mockReset();
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
});

it("says so when a call does not open, and asks again on a tap", async () => {
  reads.preload.mockResolvedValue({ state: "unavailable" });
  await open();
  expect(heading()).toBe("This call did not open");
  const again = [...document.querySelectorAll("button")].find(
    (item) => item.textContent === "Try again",
  )!;
  await act(async () => again.click());
  expect(reads.preload).toHaveBeenCalledTimes(2);
});

it("looks again while the report is made, and opens it when it is there", async () => {
  const progress = {
    state: "processing",
    run_state: "working",
    current_stage: "C2",
    has_report: false,
    stages: [],
  };
  reads.preload.mockResolvedValue({
    state: "processing",
    submission: { id: ID, sha: "0" },
    progress,
  });
  reads.look.mockResolvedValueOnce({ ...progress, current_stage: "C5" });
  await open();
  expect(heading()).toBe("Listening to your call");
  await act(() => vi.advanceTimersByTimeAsync(4_100));
  expect(heading()).toBe("Writing your report");
  expect(reads.preload).toHaveBeenCalledTimes(1);
  reads.look.mockResolvedValueOnce({ ...progress, has_report: true });
  await act(() => vi.advanceTimersByTimeAsync(4_100));
  expect(reads.preload).toHaveBeenCalledTimes(2);
});

it("keeps what it knows when the connection drops for a moment", async () => {
  reads.preload.mockResolvedValue({
    state: "processing",
    submission: { id: ID, sha: "0" },
    progress: {
      state: "processing",
      run_state: "working",
      current_stage: "C4",
      has_report: false,
      stages: [],
    },
  });
  reads.look.mockRejectedValue(new Error("offline"));
  await open();
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(heading()).toBe("Finding what matters");
  expect(reads.look.mock.calls.length).toBeGreaterThan(1);
});

const call = `${ACQUISITION}/submissions/${ID}`;
type Read = (path: string, signal: AbortSignal) => Promise<unknown>;
const refusedAt =
  (path: string) => async (_: string, read: Read, signal: AbortSignal) => {
    await read(path, signal).catch(() => undefined);
    return { state: "unavailable" };
  };

it("opens a call of another of the person's workspaces there", async () => {
  reads.preload.mockImplementation(refusedAt(call));
  reads.workspace.mockResolvedValue(true);
  await open();
  expect(reads.workspace.mock.calls[0][0]).toBe(ID);
  // The app switches; nothing says that the call did not open.
  expect(heading()).toBeUndefined();
});

it("says so when no workspace of theirs holds the call", async () => {
  reads.preload.mockImplementation(refusedAt(call));
  reads.workspace.mockResolvedValue(false);
  await open();
  expect(heading()).toBe("This call did not open");
});

it("waits for a report that is being made again", async () => {
  reads.preload.mockImplementation(refusedAt(`${call}/report`));
  await open();
  expect(heading()).toBe("The report is being made again");
  expect(reads.workspace).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTimeAsync(8_100));
  expect(reads.preload).toHaveBeenCalledTimes(2);
});

it("counts as opening the report: the bell, Home and a missing name", async () => {
  reads.rename.mockResolvedValue({});
  // The workspace's report settings: nothing special.
  reads.look.mockResolvedValue({});
  reads.preload.mockResolvedValue({
    state: "ready",
    submission: { id: ID, sha: "0" },
    progress: { stages: [] },
    result: {
      report: { summary: "", overview: { outcome: { kind: "follow_up" } } },
      transcript: { revision: 1, duration_ms: 60_000, segments: [] },
      claimed: true,
      label: { displayName: null, revision: 0 },
    },
  });
  await open();
  expect(reads.opened).toHaveBeenCalledWith(ID);
  expect(JSON.parse(readPickUp()!)).toMatchObject({
    kind: "call",
    id: ID,
    name: "Follow-up agreed",
    person: "p",
    tenant: "t",
  });
  expect(reads.rename).toHaveBeenCalledExactlyOnceWith(
    ID,
    "Follow-up agreed",
    0,
  );
});

it("sends someone who is not signed in to the call's own page", async () => {
  await open({
    ...signedIn,
    status: "unauthenticated",
    authenticated: false,
    context: null,
  });
  expect(reads.preload).not.toHaveBeenCalled();
  expect(reads.replace).toHaveBeenCalledWith(`/analysis/calls/${ID}`);
});
