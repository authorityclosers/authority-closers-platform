import { CALLS_PAGE_NAME } from "./calls-page-name";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Link from "next/link";

import type { Progress } from "./acquisition-client";
import { AcquisitionProcessingPanel } from "./acquisition-processing-panel";
import { VOICES_MS, WORDS_MS } from "./voice-stage/voices-beat";
import { WorkspaceAccessProvider } from "./workspace-access";

// The measured waveform has its own tests (analysis-wave.test.tsx); here it
// stays out of the fetch sequence the plan polls use.
const wave = vi.hoisted(() => ({ measured: null as unknown }));
vi.mock("./analysis-wave", async (original) => ({
  ...(await original<typeof import("./analysis-wave")>()),
  useMeasuredWave: () => wave.measured,
}));
// The call's own words too (early-words.test.tsx).
const early = vi.hoisted(() => ({ words: null as unknown }));
vi.mock("./early-words", async (original) => ({
  ...(await original<typeof import("./early-words")>()),
  useEarlyWords: () => early.words,
}));

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const callId = "0b6e7c52-3f0e-4a8e-9a55-2d4f1c9e8b10";
const running: Progress = {
  state: "active",
  local_state: "completed",
  failure_code: null,
  has_report: false,
  automatic_progression: true,
  stages: [{ stage: "C2", state: "running" }],
};
let root: Root;
let host: HTMLDivElement;
let stages: string[];
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  stages = ["C1"];
  fetchMock = vi.fn(async () => {
    const stage = stages.length > 1 ? stages.shift()! : stages[0];
    return Response.json(
      stage === "done"
        ? { state: "completed", current_stage: "C6", report_ready: true }
        : { state: "active", current_stage: stage, report_ready: false },
    );
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function mount(
  props: Partial<Parameters<typeof AcquisitionProcessingPanel>[0]> = {},
  authenticated = true,
) {
  await act(async () =>
    root.render(
      <WorkspaceAccessProvider
        value={{
          status: authenticated ? "ready" : "unauthenticated",
          authenticated,
          context: null,
          retry: () => {},
        }}
      >
        <AcquisitionProcessingPanel
          stageRows={[{ stage: "C2", state: "running" }]}
          statusText="Transcribing your call"
          submissionId={callId}
          progress={running}
          accepted
          fileName="My call.m4a"
          fileMeta="12.4 MB"
          {...props}
        >
          {props.children ?? (
            <>
              <button type="button">Delete this call…</button>
              <Link href={`/analysis/calls/${callId}`}>This call’s link</Link>
            </>
          )}
        </AcquisitionProcessingPanel>
      </WorkspaceAccessProvider>,
    ),
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

const stepState = (id: string) =>
  host.querySelector(`[data-stage="${id}"]`)?.getAttribute("data-state");
const stepStatus = (id: string) =>
  host.querySelector(`[data-stage="${id}"] small`)?.textContent;
const voice = () =>
  host.querySelector('[role="img"]')?.getAttribute("data-phase");
const poll = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(3_000);
  });

it("says one true thing and moves the steps with the plan's live stage", async () => {
  await mount();
  expect(fetchMock.mock.calls[0][0]).toBe(
    `/v1/conversation/acquisition/submissions/${callId}/plan`,
  );
  expect(host.querySelector("h2")?.textContent).toBe("Listening to your call");
  expect(voice()).toBe("listening");
  expect(host.textContent).toContain("Usually 2–3 minutes");
  expect([stepState("C2"), stepState("C4"), stepState("C5")]).toEqual([
    "active",
    "waiting",
    "waiting",
  ]);
  expect(stepStatus("C2")).toBe("In progress");
  expect(stepStatus("C5")).toBe("");
  // None of the old clutter.
  expect(host.textContent).not.toContain("LAST CONFIRMED STATUS");
  expect(host.textContent).not.toContain("Not started");
  expect(host.textContent).not.toContain(
    "confirming that analysis has started",
  );
  expect(host.textContent).not.toMatch(/\b\d+%/);
});

it("says the server's own time left once it knows the call's length", async () => {
  await mount({
    progress: {
      ...running,
      report: { id: callId, state: "reading", etaSeconds: 250 },
    },
  });
  expect(host.textContent).toContain("Ready in about 5 min");
  expect(host.textContent).not.toContain("Usually 2–3 minutes");
});

it("says a report is almost ready, and later that it takes longer than usual", async () => {
  vi.setSystemTime(new Date("2026-10-10T12:03:00Z"));
  // The server's time left stops at its last 15 seconds.
  await mount({
    startedAt: "2026-10-10T12:00:00Z",
    progress: {
      ...running,
      report: { id: callId, state: "reading", etaSeconds: 15 },
    },
  });
  const pass = (seconds: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(seconds * 1_000);
    });
  await pass(1);
  expect(host.textContent).toContain("Almost ready");
  await pass(90);
  expect(host.textContent).toContain("Taking longer than usual");
  expect(host.textContent).not.toContain("Almost ready");
});

it("starts from the usual time when a report is asked for long after the call", async () => {
  vi.setSystemTime(new Date("2026-10-10T12:00:10Z"));
  await mount({
    startedAt: "2026-10-10T12:00:00Z",
    progress: {
      ...running,
      report: { id: callId, state: "reading", etaSeconds: 15 },
    },
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1_000);
  });
  expect(host.textContent).toContain("Usually 2–3 minutes");
  expect(host.textContent).not.toContain("Almost ready");
});

it("uses the server's own stage and clock when the progress read has them", async () => {
  vi.setSystemTime(new Date("2026-10-10T12:03:00Z"));
  await mount({
    progress: {
      ...running,
      current_stage: "C4",
      terminal_state: null,
      stage_progress: [
        {
          stage: "C2",
          state: "completed",
          started_at: "2026-10-10T12:00:10Z",
          finished_at: "2026-10-10T12:01:15Z",
        },
        {
          stage: "C4",
          state: "running",
          started_at: "2026-10-10T12:01:20Z",
          finished_at: null,
        },
      ],
    },
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1_000);
  });
  // No second poll of the plan: the page's own progress read carries it.
  expect(fetchMock).not.toHaveBeenCalled();
  expect([stepState("C2"), stepState("C4"), stepState("C5")]).toEqual([
    "done",
    "active",
    "waiting",
  ]);
  expect(stepStatus("C2")).toBe("Done · 1:05");
  expect(stepStatus("C4")).toBe("In progress");
  // The headline and the voice are the server's step too.
  expect(host.querySelector("h2")?.textContent).toBe("Finding what matters");
  expect(voice()).toBe("finding");
});

it("says it is trying again while the server reruns the analysis", async () => {
  await mount({
    progress: {
      ...running,
      run_state: "retrying",
      minute_state: "reserved",
      retry_available: false,
    },
  });
  expect(host.querySelector("h2")?.textContent).toBe("Trying again");
  expect(host.textContent).toContain("Your recording is saved");
  expect(host.textContent).toContain("The analysis is running again.");
  expect(host.textContent).not.toContain("Usually 2–3 minutes");
});

it("ticks what was done for a call that is saved without a report on purpose", async () => {
  await mount({
    stageRows: [{ stage: "C2", state: "completed" }],
    progress: {
      ...running,
      current_stage: "C2",
      run_state: "failed",
      minute_state: "released",
      retry_available: false,
      ai_skip: {
        reason: "short_call",
        level: "auto",
        stopped_before: "C4",
        can_upgrade: true,
      },
      stages: [{ stage: "C2", state: "completed" }],
    },
  });
  expect(stepState("C2")).toBe("done");
  expect(host.textContent).not.toContain("Didn’t finish");
  expect(voice()).toBe("rest");
});

it("goes on while the server tries again, whatever an earlier attempt left behind", async () => {
  await mount({
    paused: true,
    stageRows: [
      { stage: "C2", state: "completed" },
      { stage: "C4", state: "failed" },
    ],
    progress: {
      ...running,
      current_stage: "C4",
      run_state: "retrying",
      minute_state: "reserved",
      retry_available: false,
      stages: [
        { stage: "C2", state: "completed" },
        { stage: "C4", state: "failed" },
      ],
    },
  });
  expect(host.querySelector("h2")?.textContent).toBe("Trying again");
  expect(voice()).toBe("finding");
  expect(stepState("C4")).toBe("active");
  expect(host.textContent).toContain("You can leave.");
});

it("says only 'Done' for a step the server finished in under a second", async () => {
  vi.setSystemTime(new Date("2026-10-10T12:03:00Z"));
  await mount({
    progress: {
      ...running,
      current_stage: "C5",
      terminal_state: null,
      stage_progress: [
        {
          stage: "C2",
          state: "completed",
          started_at: "2026-10-10T12:00:10Z",
          finished_at: "2026-10-10T12:01:15Z",
        },
        {
          stage: "C4",
          state: "completed",
          started_at: "2026-10-10T12:01:20Z",
          finished_at: "2026-10-10T12:01:20.400Z",
        },
        {
          stage: "C5",
          state: "running",
          started_at: "2026-10-10T12:01:21Z",
          finished_at: null,
        },
      ],
    },
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1_000);
  });
  expect(stepStatus("C2")).toBe("Done · 1:05");
  expect(stepStatus("C4")).toBe("Done");
});

it("marks each step done with the time it took once it is seen to finish", async () => {
  stages = ["C1", "C3", "C3", "C5", "done"];
  await mount();
  await poll();
  expect(stepState("C2")).toBe("done");
  // Listening was already running when the screen opened: no guessed time.
  expect(stepStatus("C2")).toBe("Done");
  expect(stepState("C4")).toBe("active");
  await poll();
  await poll();
  expect(stepStatus("C4")).toBe("Done · 0:06");
  expect(stepState("C5")).toBe("active");
  await poll();
  expect(host.querySelector("h2")?.textContent).toBe("Your report is ready");
  expect(stepStatus("C5")).toBe("Done · 0:03");
  const calls = fetchMock.mock.calls.length;
  await poll();
  expect(fetchMock.mock.calls.length).toBe(calls);
  // If the page hasn't opened the report by itself, offer it.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(8_000);
  });
  expect(
    [...host.querySelectorAll("button")].some(
      (button) => button.textContent === "Open report",
    ),
  ).toBe(true);
});

it("keeps the call's link and other actions in a ⋯ menu while it works", async () => {
  await mount();
  const menu = host.querySelector("details")!;
  expect(menu.querySelector("summary")?.getAttribute("aria-label")).toBe(
    "More actions",
  );
  expect(menu.textContent).toContain("This call’s link");
  expect(menu.textContent).toContain("Delete this call…");
  expect(host.textContent).toContain("My call.m4a");
  expect(host.textContent).toContain("12.4 MB");
  expect(host.textContent).toContain(
    `You can leave. Your report will be in ${CALLS_PAGE_NAME}.`,
  );
});

it("offers the next chosen recording while this report is made", async () => {
  const onNext = vi.fn();
  await mount({ next: { waiting: 2, onNext } });
  const next = [...host.querySelectorAll("button")].find((button) =>
    button.textContent?.startsWith("Analyse next"),
  );
  expect(next?.textContent).toBe("Analyse next · 2 left");
  await act(async () => next?.click());
  expect(onNext).toHaveBeenCalledOnce();
  await mount({ next: { waiting: 0, onNext } });
  expect(host.textContent).not.toContain("Analyse next");
});

it("closes the ⋯ menu when an item is chosen", async () => {
  await mount();
  const menu = host.querySelector("details")!;
  menu.open = true;
  const item = [...menu.querySelectorAll("button")].find(
    (button) => button.textContent === "Delete this call…",
  )!;
  await act(async () => item.click());
  expect(menu.open).toBe(false);
});

it("asks once before deleting, in the panel, and runs the chosen answer", async () => {
  const onDelete = vi.fn();
  const onKeep = vi.fn();
  await mount({ deleteConfirm: { disabled: false, onDelete, onKeep } });
  const confirm = host.querySelector('[role="alert"]')!;
  expect(confirm.textContent).toContain(
    "Remove this recording and its report? This cannot be undone.",
  );
  const [keep, remove] = [...confirm.querySelectorAll("button")];
  expect(remove.textContent).toBe("Delete call");
  expect(keep.textContent).toBe("Keep call");
  await act(async () => keep.click());
  expect(onKeep).toHaveBeenCalledTimes(1);
  await act(async () => remove.click());
  expect(onDelete).toHaveBeenCalledTimes(1);
});

it("tells a guest to keep the call's link instead of promising Calls", async () => {
  await mount({}, false);
  expect(host.textContent).toContain(
    "Keep this call’s link to come back while your session and call remain available.",
  );
  expect(host.textContent).not.toContain(`will be in ${CALLS_PAGE_NAME}`);
});

it("pauses calmly: the voice at rest, the reason, what is saved, and the rest in the menu", async () => {
  stages = ["C3"];
  await mount({
    paused: true,
    stageRows: [
      { stage: "C2", state: "completed" },
      { stage: "C4", state: "uncertain" },
    ],
    progress: {
      ...running,
      state: "held",
      stages: [
        { stage: "C2", state: "completed" },
        { stage: "C4", state: "uncertain" },
      ],
    },
  });
  expect(host.querySelector('[role="status"] h3')?.textContent).toBe(
    "Analysis paused",
  );
  expect(host.textContent).toContain(
    "It stopped part-way. Your recording is saved.",
  );
  expect(stepState("C4")).toBe("attention");
  expect(stepStatus("C4")).toBe("Paused");
  expect(voice()).toBe("rest");
  expect(host.textContent).toContain("The transcript is saved with this call");
  expect(
    host.querySelector('details [role="group"][aria-label="Call actions"]')
      ?.textContent,
  ).toContain("Delete this call…");
  expect(host.textContent).not.toContain("You can leave");
});

it("names a failed run as failed: the step didn't finish, only saved work is listed", async () => {
  await mount({
    stageRows: [{ stage: "C2", state: "not_started" }],
    progress: {
      ...running,
      local_state: "failed",
      run_state: "failed",
      minute_state: "released",
      retry_available: false,
      stages: [{ stage: "C2", state: "not_started" }],
    },
  });
  expect(host.textContent).toContain("This call wasn't analysed");
  expect(stepStatus("C2")).toBe("Didn’t finish");
  expect(host.textContent).not.toContain("Paused");
  // No transcript was saved, so none is promised.
  expect(host.querySelector('[aria-label="Saved work"]')).toBeNull();
});

it("falls back to the task rows on a server without a plan for the call", async () => {
  fetchMock.mockImplementation(async () =>
    Response.json({ detail: "Not found" }, { status: 404 }),
  );
  await mount({
    stageRows: [
      { stage: "C2", state: "completed" },
      { stage: "C4", state: "running" },
    ],
  });
  expect([stepState("C2"), stepState("C4"), stepState("C5")]).toEqual([
    "done",
    "active",
    "waiting",
  ]);
  const calls = fetchMock.mock.calls.length;
  await poll();
  expect(fetchMock.mock.calls.length).toBe(calls);
});

it("renders a static example with no live claim, read or action", () => {
  const markup = renderToStaticMarkup(
    <AcquisitionProcessingPanel
      staticPreview
      stageRows={[{ stage: "C2", state: "completed" }]}
      statusText="Example"
      fileName="Example call.wav"
    >
      <button type="button">Delete this call…</button>
    </AcquisitionProcessingPanel>,
  );
  expect(markup).toContain("Example processing state");
  expect(markup).toContain("No call was uploaded or analysed");
  expect(markup).not.toContain("Delete this call");
  expect(markup).not.toContain("You can leave");
  expect(fetchMock).not.toHaveBeenCalled();
});

it("adds the call's measured length to its file line once the server has it", async () => {
  wave.measured = {
    schema: "ac.sales-xray.waveform/1",
    kind: "rms_envelope",
    duration_ms: 1_520_000,
    points: [{ start_ms: 0, level: 0.5 }],
  };
  await mount();
  expect(host.textContent).toContain("25:20");
  expect(host.textContent).not.toContain("12.4 MB");
  wave.measured = null;
});

it("draws the chosen file's own wave while it is sent, until the server measures it", async () => {
  const local = {
    schema: "ac.sales-xray.waveform/1" as const,
    kind: "rms_envelope" as const,
    duration_ms: 185_000,
    points: [{ start_ms: 0, level: 0.3 }],
  };
  await mount({ upload: { fraction: null }, localEnvelope: local });
  const picture = host.querySelector('[role="img"]');
  expect(voice()).toBe("sending");
  expect(host.textContent).toContain("3:05");
  // The server's measurement wins once it exists, in the same picture.
  wave.measured = { ...local, duration_ms: 186_000 };
  await mount({ localEnvelope: local });
  expect(host.textContent).toContain("3:06");
  expect(host.querySelector('[role="img"]')).toBe(picture);
  wave.measured = null;
});

it("says how much of the file has arrived, and nothing about it when unknown", async () => {
  await mount({ upload: { fraction: 0.42 } });
  expect(host.querySelector("h2")?.textContent).toBe("Sending your call");
  expect(host.textContent).toContain("42% sent");
  expect(host.querySelector('[role="img"]')?.getAttribute("aria-label")).toBe(
    "Sending your call, 42% sent",
  );
  await mount({ upload: { fraction: null } });
  expect(host.textContent).not.toMatch(/\d+%/);
  expect(host.textContent).toContain("Stay here until it’s sent");
});

it("opens the voice only when the report is in hand to rise in its place", async () => {
  const done: Progress = {
    ...running,
    state: "report_ready",
    has_report: true,
    current_stage: "C6",
    terminal_state: "done",
  };
  await mount({ progress: done });
  expect(host.querySelector("h2")?.textContent).toBe("Your report is ready");
  // Still the page it was writing: the answer with the report is on its way.
  expect(voice()).toBe("writing");
  await mount({ progress: done, opening: true });
  expect(voice()).toBe("ready");
});

it("shows real lines of the call under its voice once the server has them", async () => {
  early.words = {
    turns: [],
    voices: 2,
    durationMs: 60_000,
    lines: [
      { id: "1:0", voice: 0, startMs: 0, text: "Shall we look at the price?" },
    ],
  };
  await mount({ progress: { ...running, current_stage: "C4" } });
  expect(host.textContent).toContain("Shall we look at the price?");
  // Not while the screen has something to say about the connection.
  await mount({
    progress: { ...running, current_stage: "C4" },
    refreshProblem: true,
  });
  expect(host.textContent).not.toContain("Shall we look at the price?");
  expect(host.textContent).toContain("We can't check on it right now");
  early.words = null;
});

const twoVoices = {
  voices: 2,
  durationMs: 60_000,
  turns: [
    { voice: 0, from: 0, to: 0.4 },
    { voice: 1, from: 0.4, to: 1 },
  ],
  lines: [
    { id: "1:0", voice: 0, startMs: 0, text: "Shall we look at the price?" },
  ],
};
const headline = () => host.querySelector("h2")?.textContent;
const pass = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

it("tells the call as it is understood: its voices, its words, its moments", async () => {
  const on = (stage: string, id: string) =>
    mount({
      submissionId: id,
      progress: { ...running, current_stage: stage },
    });
  await on("C2", "film-1");
  expect(voice()).toBe("listening");
  // Nothing before the words are really here.
  await on("C3", "film-1");
  expect([voice(), headline()]).toEqual(["finding", "Finding what matters"]);
  early.words = twoVoices;
  await on("C3", "film-1");
  await pass(0);
  expect([voice(), headline()]).toEqual(["voices", "Two voices on this call"]);
  expect(host.textContent).not.toContain("Shall we look at the price?");
  await pass(VOICES_MS);
  expect([voice(), headline()]).toEqual(["voices", "Here is what was said"]);
  expect(host.textContent).toContain("Shall we look at the price?");
  await pass(WORDS_MS);
  expect([voice(), headline()]).toEqual(["finding", "Finding what matters"]);

  // The server is further already: the picture goes on with it at once.
  early.words = null;
  await on("C2", "film-2");
  early.words = twoVoices;
  await on("C4", "film-2");
  await pass(0);
  expect(voice()).toBe("voices");
  await on("C5", "film-2");
  expect([voice(), headline()]).toEqual(["writing", "Writing your report"]);

  // Whoever comes back, or has one voice only, is at the true step at once.
  await on("C4", "film-3");
  await pass(0);
  expect(voice()).toBe("finding");
  early.words = { ...twoVoices, voices: 1 };
  await on("C2", "film-4");
  await on("C4", "film-4");
  await pass(0);
  expect(voice()).toBe("finding");
  early.words = null;
});

it("says what was said only over a line that is there", async () => {
  const on = (stage: string) =>
    mount({
      submissionId: "film-6",
      progress: { ...running, current_stage: stage },
    });
  await on("C2");
  // Every sentence too short to read in passing.
  early.words = { ...twoVoices, lines: [] };
  await on("C3");
  await pass(0);
  expect(headline()).toBe("Two voices on this call");
  await pass(VOICES_MS);
  expect([voice(), headline()]).toEqual(["finding", "Finding what matters"]);
  early.words = null;
});

it("stays at the report's page when every step is done and the report is on its way", async () => {
  await mount({
    submissionId: "film-7",
    progress: { ...running, state: "completed", current_stage: "C6" },
  });
  expect(voice()).toBe("writing");
});

it("never plays for a call that has stopped", async () => {
  await mount({
    submissionId: "film-5",
    progress: { ...running, current_stage: "C2" },
  });
  early.words = twoVoices;
  await mount({
    submissionId: "film-5",
    paused: true,
    progress: {
      ...running,
      state: "held",
      run_state: "failed",
      current_stage: "C4",
    },
  });
  await pass(0);
  expect(voice()).toBe("rest");
  expect(host.textContent).not.toContain("voices");
  early.words = null;
});

it("puts the one way on in the foot and the rest in the menu", async () => {
  const children = [
    <button
      key="another"
      data-sx-feature="analysis_studio_analyse_another_call"
    >
      Analyse another call
    </button>,
    <button key="delete" data-sx-feature="analysis_studio_delete_confirm">
      Delete this call…
    </button>,
  ];
  const stopped = (retry: boolean): Progress => ({
    ...running,
    state: "failed",
    recording_id: "7d2f6c1e-5a4b-4c3d-9e8f-0a1b2c3d4e5f",
    run_state: "failed",
    minute_state: "released",
    retry_available: retry,
    failure_code: "stage_failed",
  });
  const inMenu = () => host.querySelector("details")?.textContent ?? "";
  // The server offers a retry: that is the one button.
  await mount({ progress: stopped(true), children });
  expect(inMenu()).toContain("Analyse another call");
  expect(inMenu()).not.toContain("Try again");
  expect(host.textContent).toContain("Try again");
  // It does not: another call is the way on.
  await mount({ progress: stopped(false), children });
  expect(inMenu()).toBe("Delete this call…");
  expect(host.textContent).toContain("Analyse another call");
});

it("says itself what did not go through, with one way on in the foot", async () => {
  await mount({
    submissionId: callId,
    progress: { ...running, state: "ready", stages: [] },
    waitingForApproval: true,
    trouble: {
      title: "Not enough analysis minutes",
      message: <p>Your recording stays private.</p>,
      main: <Link href="/settings/plan">Get more minutes</Link>,
      more: [<button key="again">Check again</button>],
    },
  });
  const alert = host.querySelector('[role="alert"]')!;
  expect(alert.querySelector("h2")?.textContent).toBe(
    "Not enough analysis minutes",
  );
  expect(alert.textContent).toContain("Your recording stays private.");
  // The steps make way for it, and nothing says twice that it can start.
  expect(host.querySelector('[data-stage="C2"]')).toBeNull();
  expect(host.textContent).not.toContain("Ready to start");
  expect(host.querySelector('a[href="/settings/plan"]')).not.toBeNull();
  expect(host.textContent).toContain("Check again");
  // The voice rests: nothing on this screen looks as if it were working.
  expect(host.querySelector('[data-phase="trouble"]')).not.toBeNull();
});

it("keeps its own words while the call only can't be read, and adds the way on", async () => {
  await mount({
    submissionId: callId,
    progress: running,
    accepted: true,
    refreshProblem: true,
    trouble: {
      soft: true,
      title: "Can’t refresh this call’s status",
      message: <p>Not shown here.</p>,
      main: <button>Try again</button>,
    },
  });
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.textContent).toContain("We can't check on it right now");
  expect(host.textContent).not.toContain("Not shown here.");
  expect(host.textContent).not.toContain("Can’t refresh this call’s status");
  expect(host.querySelector('[data-stage="C2"]')).not.toBeNull();
  expect(host.textContent).toContain("Try again");
});
