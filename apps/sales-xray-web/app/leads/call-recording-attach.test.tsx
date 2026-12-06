import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resetBackCloseForTests } from "../ui/back-close";
import { CallRecordingAttach } from "./call-recording-attach";
import { CallTrack, type Track } from "./auto-capture-state";
import { CallReportProgress } from "./wrap-up";
import type { LeadDetail } from "./leads-client";

const mocks = vi.hoisted(() => ({
  context: {
    tenantId: "tenant-one",
    personId: "person-one",
    sessionId: "session-one",
  },
  read: vi.fn(),
  policy: vi.fn(),
  upload: vi.fn(),
  notify: vi.fn(),
  attempt: vi.fn(async (_key: string) => "own-attempt-submission"),
}));
vi.mock("../workspace-access", () => ({
  useWorkspaceAccess: () => ({
    status: "ready",
    authenticated: true,
    context: mocks.context,
  }),
}));
vi.mock("./leads-client", () => ({ readLead: mocks.read }));
vi.mock("./simulated-call", () => ({
  attemptId: mocks.attempt,
  readUploadPolicy: mocks.policy,
  runRecordingUpload: mocks.upload,
}));
vi.mock("../notice-center", () => ({ notify: mocks.notify }));
(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
const lead = {
  lead: { lead_id: "lead-target" },
  can_edit: true,
  events: [{ kind: "call", event_id: "call-target", recording: false }],
} as unknown as LeadDetail;
const policy = {
  title: "Recording terms",
  description: "Synthetic terms",
  policy_sha256: "synthetic",
  maximum_file_bytes: 100,
  maximum_call_seconds: 100,
  retention_days: 1,
};
let host: HTMLDivElement, root: Root;
const trigger = () =>
  [...document.querySelectorAll("button")].find(
    (b) => b.textContent === "Attach a recording",
  )!;
const send = () =>
  [...document.querySelectorAll("button")].find(
    (b) => b.textContent === "Attach and analyse",
  )!;
const fileInput = () =>
  document.querySelector<HTMLInputElement>('input[type="file"]')!;
const consent = () =>
  document.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
async function show() {
  await act(async () =>
    root.render(
      <CallRecordingAttach leadId="lead-target" eventId="call-target" />,
    ),
  );
}
async function open() {
  await show();
  await act(async () => trigger().click());
}
async function choose(size = 10) {
  const file = new File(["x".repeat(size)], "synthetic-call.mp3", {
    type: "audio/mpeg",
  });
  Object.defineProperty(fileInput(), "files", {
    value: [file],
    configurable: true,
  });
  await act(async () =>
    fileInput().dispatchEvent(new Event("change", { bubbles: true })),
  );
  return file;
}
beforeEach(() => {
  resetBackCloseForTests();
  window.history.replaceState({}, "", "/leads");
  vi.clearAllMocks();
  mocks.context = {
    tenantId: "tenant-one",
    personId: "person-one",
    sessionId: "session-one",
  };
  mocks.read.mockReset().mockResolvedValue(lead);
  mocks.policy.mockReset().mockResolvedValue(policy);
  mocks.upload.mockReset().mockResolvedValue(lead);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  resetBackCloseForTests();
});

it("waits for a file and consent, then attaches once to the exact call", async () => {
  await open();
  expect(mocks.upload).not.toHaveBeenCalled();
  expect(send().disabled).toBe(true);
  const file = await choose();
  expect(send().disabled).toBe(true);
  await act(async () => consent().click());
  expect(mocks.upload).not.toHaveBeenCalled();
  await act(async () => {
    send().click();
    send().click();
  });
  expect(mocks.upload).toHaveBeenCalledTimes(1);
  expect(mocks.upload.mock.calls[0][0]).toMatchObject({
    lead,
    file,
    callEventId: "call-target",
    consent: "accepted",
  });
  expect(mocks.read).toHaveBeenLastCalledWith(
    "lead-target",
    expect.any(AbortSignal),
    true,
  );
  await vi.waitFor(() =>
    expect(document.querySelector("dialog[open]")).toBeNull(),
  );
});

it("reuses the same attempt after a failed upload and keeps call identity", async () => {
  mocks.upload.mockRejectedValueOnce(new Error("Synthetic failure"));
  await open();
  await choose();
  await act(async () => consent().click());
  await act(async () => send().click());
  const first = mocks.upload.mock.calls[0][0];
  await act(async () => send().click());
  expect(mocks.upload.mock.calls[1][0]).toMatchObject({
    attempt: first.attempt,
    callEventId: "call-target",
  });
});

it.each([true, false])(
  "resumes only its own attachment after analysis fails (own: %s)",
  async (own) => {
    mocks.upload.mockImplementationOnce(async () => {
      mocks.read.mockResolvedValue({
        ...lead,
        events: [
          {
            kind: "call",
            event_id: "call-target",
            recording: true,
            submission_id: own
              ? "own-attempt-submission"
              : "unrelated-submission",
          },
        ],
      });
      throw new Error("Synthetic failure after attachment");
    });
    await open();
    await choose();
    await act(async () => consent().click());
    await act(async () => send().click());
    const first = mocks.upload.mock.calls[0][0];
    expect(mocks.attempt).toHaveBeenLastCalledWith(
      `lead-recording:lead-target:${first.attempt}`,
    );
    await act(async () => send().click());
    expect(mocks.upload).toHaveBeenCalledTimes(own ? 2 : 1);
    if (own)
      expect(mocks.upload.mock.calls[1][0]).toMatchObject({
        attempt: first.attempt,
        callEventId: "call-target",
      });
  },
);

it.each([
  { ...lead, can_edit: false },
  { ...lead, lead: { lead_id: "other-lead" } },
  { ...lead, events: [{ kind: "call", event_id: "other-call" }] },
])(
  "rejects an unavailable or mismatched call without uploading",
  async (bad) => {
    mocks.read.mockResolvedValue(bad);
    await open();
    expect(fileInput()).toBeNull();
    expect(mocks.upload).not.toHaveBeenCalled();
    expect(mocks.notify).toHaveBeenCalledWith(
      expect.objectContaining({ tone: "error" }),
    );
  },
);

it("clears a previously valid file and consent when a large file is picked", async () => {
  await open();
  await choose();
  await act(async () => consent().click());
  await choose(101);
  expect(send().disabled).toBe(true);
  expect(consent().checked).toBe(false);
  expect(mocks.upload).not.toHaveBeenCalled();
});

it("does not restore delayed reads after switching away and back", async () => {
  let finish!: (value: LeadDetail) => void;
  mocks.read.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await open();
  const signal = mocks.read.mock.calls[0][1] as AbortSignal;
  mocks.context = { ...mocks.context, tenantId: "tenant-two" };
  await show();
  mocks.context = { ...mocks.context, tenantId: "tenant-one" };
  await show();
  await act(async () => finish(lead));
  expect(signal.aborted).toBe(true);
  expect(fileInput()).toBeNull();
  expect(mocks.upload).not.toHaveBeenCalled();
});

it("aborts an upload on account change and suppresses its late success", async () => {
  let finish!: (value: LeadDetail) => void;
  mocks.upload.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await open();
  await choose();
  await act(async () => consent().click());
  await act(async () => send().click());
  const signal = mocks.upload.mock.calls[0][0].signal as AbortSignal;
  mocks.context = { ...mocks.context, sessionId: "session-two" };
  await show();
  await act(async () => finish(lead));
  expect(signal.aborted).toBe(true);
  expect(fileInput()).toBeNull();
  expect(mocks.notify).not.toHaveBeenCalledWith(
    expect.objectContaining({ tone: "success" }),
  );
});

it.each(["row", "saved"])(
  "keeps an active attachment through a received-file refresh in the %s presenter",
  async (presenter) => {
    let finish!: (value: LeadDetail) => void;
    mocks.upload.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const target = { leadId: "lead-target", eventId: "call-target" };
    const draw = async (arrived: boolean) => {
      const track: Track = {
        target,
        done: arrived ? 4 : 0,
        label: arrived ? "Uploaded" : "This phone has no call recorder",
        stuck: false,
        noRecorder: !arrived,
        ...(arrived
          ? { recording: "arrived" as const }
          : { fix: { label: "Attach a recording", attach: target } }),
      };
      await act(async () =>
        root.render(
          presenter === "row" ? (
            <CallTrack track={track} />
          ) : (
            <CallReportProgress track={track} first="Taylor" />
          ),
        ),
      );
    };
    await draw(false);
    await act(async () => trigger().click());
    await choose();
    await act(async () => consent().click());
    await act(async () => send().click());
    const signal = mocks.upload.mock.calls[0][0].signal as AbortSignal;
    await draw(true);
    expect(trigger()).toBeUndefined();
    expect(document.querySelector("dialog[open]")).not.toBeNull();
    expect(signal.aborted).toBe(false);
    await act(async () => finish(lead));
    expect(mocks.notify).toHaveBeenCalledWith(
      expect.objectContaining({ tone: "success" }),
    );
  },
);

it("closes on a browser dialog cancel without sending", async () => {
  await open();
  expect(document.querySelector("dialog[open]")).not.toBeNull();
  await act(async () =>
    document
      .querySelector("dialog[open]")!
      .dispatchEvent(new Event("cancel", { cancelable: true })),
  );
  await vi.waitFor(() =>
    expect(document.querySelector("dialog[open]")).toBeNull(),
  );
  expect(mocks.upload).not.toHaveBeenCalled();
});
