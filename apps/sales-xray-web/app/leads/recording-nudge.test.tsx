import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import {
  CallTrack,
  HEALTH_MAX_AGE_MS,
  forgetRecorder,
  knownReason,
  trackFor,
  watchCapture,
} from "./auto-capture-state";
import {
  autoCaptureStates,
  recordingHealth,
  setupStatus,
  type RecordingHealth,
} from "./native-phone";
import { readCaptureGuard, type CaptureCall } from "./capture-guard-client";
import { CallReportProgress, reportSaid } from "./wrap-up";

vi.mock("./native-phone", async (original) => ({
  ...(await original<typeof import("./native-phone")>()),
  autoCaptureStates: vi.fn(async () => []),
  setupStatus: vi.fn(async () => null),
  recordingHealth: vi.fn(async () => null),
}));
vi.mock("./capture-guard-client", () => ({ readCaptureGuard: vi.fn() }));
(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
const now = Date.parse("2026-12-06T12:00:00Z");
const call: CaptureCall = {
  event_id: "synthetic-call",
  lead_id: "synthetic-lead",
  person_id: "synthetic-person",
  at: new Date(now - 10 * 60_000).toISOString(),
  state: "waiting",
  submission_id: null,
  attention: false,
};
const health = (extra: Partial<RecordingHealth> = {}): RecordingHealth => ({
  state: "not_recording",
  cause: "recorder_off",
  fix: "recorder",
  checkedAt: now,
  title: "Unused native title",
  body: "Unused native body",
  consecutiveMisses: 3,
  lastFoundAt: null,
  ...extra,
});
const track = (
  value: RecordingHealth | null,
  extra: Partial<CaptureCall> = {},
) =>
  trackFor(
    null,
    { ...call, ...extra },
    false,
    null,
    { pick: false, health: value },
    now,
  );
afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  forgetRecorder();
});

it("uses only fresh explicit recorder-off evidence for the Auto record action", () => {
  expect(track(health())?.fix?.label).toBe("Turn on Auto record");
  for (const value of [
    null,
    health({ cause: "no_recordings" }),
    health({ cause: "wrong_folder", fix: "folder" }),
    health({ checkedAt: now - HEALTH_MAX_AGE_MS - 1 }),
    health({ checkedAt: now + 1 }),
    health({ checkedAt: 0 }),
    health({ checkedAt: NaN }),
    health({ state: "ready" }),
  ]) {
    expect(track(value)?.fix?.label).not.toContain("Auto record");
  }
  expect(
    track(health({ checkedAt: now - HEALTH_MAX_AGE_MS }))?.fix?.label,
  ).toBe("Turn on Auto record");
  expect(track(null)?.label).toBe("No recording yet");
  expect(track(null)?.fix).toMatchObject({
    label: "Check recording",
    sheet: true,
  });
});

it("gives folder loss, no recorder, unsupported dialer and paused uploads their own action", () => {
  const cases = [
    [
      health({
        state: "permission_lost",
        cause: "folder_access_lost",
        fix: "folder",
      }),
      "Recordings folder access lost",
      "Choose folder",
    ],
    [
      health({
        state: "permission_lost",
        cause: "call_permission_lost",
        fix: "appSettings",
      }),
      "Call history access lost",
      "Check phone access",
    ],
    [
      health({ state: "no_recorder", cause: "no_recorder", fix: "manual" }),
      "This phone has no call recorder",
      "Attach a recording",
    ],
    [
      health({
        state: "third_party_dialer",
        cause: "third_party_dialer",
        fix: "dialer",
      }),
      "This Phone app cannot save call recordings",
      "Switch Phone app",
    ],
    [
      health({ state: "off", cause: "uploads_off", fix: "uploads" }),
      "Automatic uploads are off",
      "Turn uploads on",
    ],
  ] as const;
  for (const [value, label, fix] of cases)
    expect(track(value)).toMatchObject({ label, fix: { label: fix } });
  // A person's explicit no-recorder choice also beats the private-dialer hint.
  expect(
    trackFor(
      null,
      call,
      false,
      { switchTo: null, share: true },
      { pick: false, health: cases[2][0] },
      now,
    )?.noRecorder,
  ).toBe(true);
});

it("names what the phone knows is wrong right after the call, with its one button", async () => {
  const fresh = { ...call, at: new Date(now - 10_000).toISOString() };
  const known = (value: RecordingHealth | null) =>
    knownReason({ pick: false, health: value }, fresh, now);
  // Nothing certain, or an old reading: the recording may still come.
  for (const value of [
    null,
    health({ cause: "no_recordings", fix: "check" as never }),
    health({ checkedAt: now - HEALTH_MAX_AGE_MS - 1 }),
    health({ state: "ready", cause: null as never, fix: null as never }),
  ])
    expect(known(value)).toBeNull();
  const off = known(health())!;
  expect(off.label).toContain("Auto record is off");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(<CallReportProgress track={off} first="Taylor" />),
    );
    expect(host.querySelector("strong")?.textContent).toBe(off.label);
    expect(
      [...host.querySelectorAll("a,button")].map((item) => item.textContent),
    ).toEqual(["Turn on Auto record"]);
    // Ready: the report itself is one tap away, and no fix stays beside it.
    await act(async () =>
      root.render(
        <CallReportProgress
          track={{ done: 6, label: "Report ready", stuck: false }}
          first="Taylor"
          submission="00000000-0000-4000-8000-000000000001"
        />,
      ),
    );
    const links = [...host.querySelectorAll("a,button")];
    expect(links.map((item) => item.textContent)).toEqual(["Open report"]);
    expect(links[0].getAttribute("href")).toMatch(
      /\/calls\/00000000-0000-4000-8000-000000000001\/story$/,
    );
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("keeps no-recorder wrap-up guidance separate from ambiguous file matches", async () => {
  const noRecorder = track(
    health({ state: "no_recorder", cause: "no_recorder", fix: "manual" }),
  )!;
  expect(noRecorder.manualPick).not.toBe(true);
  expect(reportSaid(noRecorder, "Taylor")).toMatchObject({
    title: "This phone has no call recorder",
    voice: "rest",
    line: "Attach a recording to get a report for this call.",
  });
  const ambiguous = trackFor(
    { eventId: call.event_id, state: "ambiguous" },
    call,
  );
  expect(reportSaid(ambiguous, "Taylor").line).toContain(
    "More than one file matched",
  );
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(<CallReportProgress track={noRecorder} first="Taylor" />),
    );
    expect(host.textContent).not.toContain("More than one file");
    expect(host.textContent).not.toContain("on its way");
    const repair = host.querySelector("button");
    expect(repair?.textContent).toBe("Attach a recording");
    expect(noRecorder.fix?.attach).toEqual({
      leadId: call.lead_id,
      eventId: call.event_id,
    });
    expect(host.querySelector("a")).toBeNull();
    expect(host.querySelectorAll("a,button")).toHaveLength(1);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("keeps found/uploaded evidence over health and the server missing deadline", () => {
  for (const state of [
    "waiting",
    "uploading",
    "analysing",
    "report_ready",
    "held",
    "cancelled",
  ])
    expect(
      trackFor(
        { eventId: call.event_id, state },
        { ...call, state: "missing" },
        false,
        null,
        { pick: false, health: health() },
        now,
      )?.recording,
    ).toBe("arrived");
  for (const state of [
    "uploaded",
    "analysing",
    "report_ready",
    "short_call",
  ] as const)
    expect(track(health(), { state })?.recording).toBe("arrived");
  expect(track(health(), { recording_expected: false })).toBeNull();
  expect(track(null, { recording_expected: null })?.label).toBe(
    "No recording yet",
  );
  expect(
    track(health(), { recording_expected: false, state: "uploaded" })
      ?.recording,
  ).toBe("arrived");
});

it("shows the cause as visible text and only one repair", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <CallTrack
          track={track(health({ state: "permission_lost", fix: "folder" }))!}
        />,
      ),
    );
    expect(host.textContent).toContain("Recordings folder access lost");
    expect(host.querySelectorAll("button,a")).toHaveLength(1);
    expect(host.textContent).not.toContain("Auto record");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("refreshes setup and health on recording signals without changing the queue", async () => {
  vi.mocked(readCaptureGuard).mockResolvedValue({
    calls: [call],
    rates: [],
    generated_at: call.at,
  });
  vi.mocked(recordingHealth).mockResolvedValue(health());
  const seen = vi.fn();
  const stop = watchCapture(call.event_id, seen, "synthetic:one");
  try {
    await vi.waitFor(() => expect(seen).toHaveBeenCalled());
    expect(recordingHealth).toHaveBeenCalledWith("synthetic:one");
    vi.mocked(recordingHealth).mockResolvedValue(
      health({ state: "ready", cause: "recording_found" }),
    );
    window.dispatchEvent(
      new CustomEvent("sx-phone", { detail: { event: "recordings" } }),
    );
    await vi.waitFor(() => expect(seen).toHaveBeenCalledTimes(2));
    expect(setupStatus).toHaveBeenCalledTimes(2);
    expect(seen.mock.lastCall?.[0].folder.health.state).toBe("ready");
    expect(autoCaptureStates).toHaveBeenCalledTimes(2);
  } finally {
    stop();
  }
});

it("drops delayed reads after an account changes away and back", async () => {
  vi.mocked(readCaptureGuard).mockResolvedValue({
    calls: [call],
    rates: [],
    generated_at: call.at,
  });
  let finish!: (value: RecordingHealth) => void;
  vi.mocked(recordingHealth).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const old = vi.fn(),
    other = vi.fn(),
    current = vi.fn();
  const stopOld = watchCapture(call.event_id, old, "synthetic:one");
  await vi.waitFor(() => expect(finish).toBeDefined());
  stopOld();
  const stopOther = watchCapture(call.event_id, other, "synthetic:two");
  stopOther();
  const stopCurrent = watchCapture(call.event_id, current, "synthetic:one");
  try {
    finish(health());
    await vi.waitFor(() => expect(current).toHaveBeenCalled());
    expect(old).not.toHaveBeenCalled();
    expect(other).not.toHaveBeenCalled();
    expect(current.mock.lastCall?.[0].folder?.health?.cause).not.toBe(
      "recorder_off",
    );
  } finally {
    stopCurrent();
  }
});
