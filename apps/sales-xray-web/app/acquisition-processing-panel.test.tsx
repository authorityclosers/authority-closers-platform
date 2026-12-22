import { CALLS_PAGE_NAME } from "./calls-page-name";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Link from "next/link";

import type { Progress } from "./acquisition-client";
import { AcquisitionProcessingPanel } from "./acquisition-processing-panel";
import { WorkspaceAccessProvider } from "./workspace-access";

// The measured waveform has its own tests (analysis-wave.test.tsx); here it
// stays out of the fetch sequence the plan polls use.
const wave = vi.hoisted(() => ({ measured: null as unknown }));
vi.mock("./analysis-wave", async (original) => ({
  ...(await original<typeof import("./analysis-wave")>()),
  useMeasuredWave: () => wave.measured,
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
          <button type="button">Delete this call…</button>
          <Link href={`/analysis/calls/${callId}`}>This call’s link</Link>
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
const poll = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(3_000);
  });

it("says one true thing and moves the steps with the plan's live stage", async () => {
  await mount();
  expect(fetchMock.mock.calls[0][0]).toBe(
    `/v1/conversation/acquisition/submissions/${callId}/plan`,
  );
  expect(host.querySelector("h2")?.textContent).toBe("Analysing your call");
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
  expect(host.textContent).toContain("Almost ready · 3:01 so far");
  await pass(90);
  expect(host.textContent).toContain("Taking longer than usual · 4:31 so far");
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
  expect(host.textContent).toContain("Usually 2–3 minutes · 0:11 so far");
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
  // Elapsed from the server's first recorded start, not from this page.
  expect(host.textContent).toContain("2:51 so far");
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
  expect(host.textContent).toContain(
    "Your recording is saved. The analysis is running again.",
  );
  expect(host.textContent).not.toContain("Usually 2–3 minutes");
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
    `You can leave this page. Your report will appear in ${CALLS_PAGE_NAME} when it’s ready.`,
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
  const [remove, keep] = [...confirm.querySelectorAll("button")];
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
  expect(host.textContent).not.toContain(`appear in ${CALLS_PAGE_NAME}`);
});

it("pauses calmly: saved work, the reason and the recovery actions in view", async () => {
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
  expect(stepStatus("C4")).toBe("Paused · needs attention");
  expect(host.textContent).toContain("The transcript is saved with this call");
  expect(host.querySelector("details")).toBeNull();
  expect(
    host.querySelector('[role="group"][aria-label="Call actions"]')
      ?.textContent,
  ).toContain("Delete this call…");
  expect(host.textContent).not.toContain("You can leave this page");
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
  expect(
    host.querySelector('[aria-label="Saved work"]')?.textContent,
  ).not.toContain("isn’t confirmed yet");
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
  expect(markup).not.toContain("You can leave this page");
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
  expect(host.textContent).toContain("12.4 MB · 25:20");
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
  const strip = () => host.querySelector('[role="img"]')!;
  expect(strip().hasAttribute("data-measured")).toBe(true);
  expect(host.textContent).toContain("12.4 MB · 3:05");
  // The server's measurement wins once it exists.
  wave.measured = { ...local, duration_ms: 186_000 };
  await mount({ localEnvelope: local });
  expect(host.textContent).toContain("12.4 MB · 3:06");
  wave.measured = null;
});
