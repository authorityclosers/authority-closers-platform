import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Progress } from "./acquisition-client";
import { ProcessingStatusCopy } from "./processing-status-copy";
import { recordingId, submissionId } from "../tests/acquisition-fixture";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;
const running: Progress = {
  state: "active",
  local_state: "completed",
  has_report: false,
  failure_code: null,
  automatic_progression: true,
  stages: [
    { stage: "C2", state: "completed" },
    { stage: "C4", state: "running" },
  ],
};
const defaults = {
  submissionId: "call-a",
  progress: running,
  title: "Checking the conversation",
  paused: false,
  needsAttention: false,
  refreshProblem: false,
  waitingForApproval: false,
  quiet: false,
};
async function render(props: Partial<typeof defaults> = {}) {
  await act(async () =>
    root.render(<ProcessingStatusCopy {...defaults} {...props} />),
  );
}
async function advance(ms: number) {
  await act(async () => vi.advanceTimersByTimeAsync(ms));
}
const delayed = () =>
  container
    .querySelector("[data-update-delayed]")
    ?.getAttribute("data-update-delayed");

beforeEach(() => {
  vi.useFakeTimers();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
});

it.each([
  "call_map_invalid",
  "call_map_evidence_unresolved",
  "call_map_time_out_of_range",
  "call_map_phase_order_invalid",
  "call_map_reference_unknown",
  "call_map_role_mismatch",
  "call_map_qualification_invalid",
  "call_map_word_cap_exceeded",
  "call_map_signal_kind_unknown",
  "call_map_money_invalid",
  "report_speaker_label_leak",
  "ethics_unverifiable_claim_missing",
  "report_dimension_evidence_required",
])("shows safe report guidance for %s", async (code) => {
  await render({
    needsAttention: true,
    progress: { ...running, failure_code: `conversation_${code}` },
  });
  expect(container.textContent).toContain(
    "The report didn't pass our checks, so it isn't shown. Your recording is saved.",
  );
  expect(container.textContent).not.toContain(code);
});

it("shows a terminal failure and safe retry after the server releases minutes", async () => {
  await render({
    submissionId,
    needsAttention: true,
    paused: true,
    progress: {
      ...running,
      recording_id: recordingId,
      run_state: "failed",
      minute_state: "released",
      retry_available: true,
    },
  });
  expect(container.querySelector("h3")?.textContent).toBe(
    "This call wasn't analysed",
  );
  expect(container.textContent).toContain("your minutes are back");
  expect(container.querySelector("button")?.textContent).toBe("Try again");
  expect(container.textContent).not.toContain("Analysis paused");
});

it.each([
  [
    { local_state: "failed", stages: [] as Progress["stages"] },
    "We couldn't open this recording.",
  ],
  [
    { failure_code: "processing_coordinator_timeout" },
    "It took too long this time.",
  ],
  [
    { failure_code: "conversation_provider_execution_unresolved" },
    "The AI service didn't finish this call.",
  ],
  [{ failure_code: "stage_uncertain" }, "It stopped part-way."],
  [
    { failure_code: "conversation_gemini_audio_transcript_incomplete" },
    "We could only hear part of this call.",
  ],
  [{ failure_code: "stage_failed" }, "Something went wrong on our side."],
] as const)("says why a call has no report: %j", async (failed, reason) => {
  await render({
    submissionId,
    needsAttention: true,
    progress: {
      ...running,
      recording_id: recordingId,
      run_state: "failed",
      minute_state: "released",
      retry_available: true,
      ...failed,
    },
  });
  expect(container.textContent).toContain(reason);
  expect(container.querySelector("button")?.textContent).toBe("Try again");
});

it("never says a recording didn't open once a step of it is done", async () => {
  await render({
    submissionId,
    needsAttention: true,
    progress: { ...running, recording_id: recordingId, local_state: "failed" },
  });
  expect(container.textContent).toContain(
    "It stopped part-way. Your recording is saved.",
  );
  expect(container.textContent).not.toContain("couldn't open");
});

it("asks for one tap, with no price or time limit, when a plan needs the person's OK again", async () => {
  for (const code of ["needs_new_acceptance", "processing_budget_expired"]) {
    await render({
      submissionId,
      needsAttention: true,
      progress: {
        ...running,
        recording_id: recordingId,
        run_state: "failed",
        minute_state: "released",
        failure_code: code,
        retry_available: true,
      },
    });
    expect(container.querySelector("h3")?.textContent).toBe(
      "Tap to continue your analysis",
    );
    expect(container.querySelector("button")?.textContent).toBe(
      "Continue analysis",
    );
    expect(container.textContent).not.toMatch(
      /₹|paise|cost|price|expire|valid|minutes/i,
    );
  }
});

it("says the status in plain words, with no caps label over it", async () => {
  for (const progress of [
    {
      ...running,
      recording_id: recordingId,
      run_state: "failed" as const,
      minute_state: "released" as const,
      retry_available: true,
    },
    { ...running, run_state: "working" as const },
    running,
  ]) {
    await render({ submissionId, needsAttention: true, progress });
    expect(container.textContent).not.toMatch(
      /LAST CONFIRMED STATUS|STATUS NEEDS ATTENTION|SAVED WORK/,
    );
    expect(container.querySelector("h3")?.textContent).toBeTruthy();
  }
});

it.each(["queued", "working", "retrying", "done"] as const)(
  "shows the confirmed %s state even with superseded failed stage rows",
  async (state) => {
    await render({
      needsAttention: true,
      paused: true,
      progress: {
        ...running,
        run_state: state,
        has_report: state === "done",
      },
    });
    expect(container.querySelector("h3")?.textContent).toBe(
      {
        queued: "Starting soon",
        working: "Analysing your call",
        retrying: "Trying again",
        done: "Your report is ready",
      }[state],
    );
    expect(container.querySelector("button")).toBeNull();
  },
);

it("waits one minute, preserving the real stage title without a failure or percentage", async () => {
  await render();
  await advance(59_999);
  expect(delayed()).toBe("false");
  await advance(1);
  expect(delayed()).toBe("true");
  expect(container.querySelector("h3")?.textContent).toBe(defaults.title);
  expect(container.textContent).toContain("Still working");
  expect(container.textContent).not.toMatch(/failed|paused|\d+%/i);
  expect(container.textContent).toContain(
    "Longer calls take a few minutes more",
  );
});

it("does not reset the wait when an identical poll returns a new object", async () => {
  await render();
  await advance(30_000);
  await render({ progress: structuredClone(running) });
  await advance(30_000);
  expect(delayed()).toBe("true");
});

it("resets on a stage change and counts a fresh minute", async () => {
  await render();
  await advance(60_000);
  await render({
    progress: {
      ...running,
      stages: [...running.stages, { stage: "C5", state: "running" }],
    },
  });
  expect(delayed()).toBe("false");
  await advance(59_999);
  expect(delayed()).toBe("false");
  await advance(1);
  expect(delayed()).toBe("true");
});

it("resets on additional work within the same stage, not only the visible heading", async () => {
  await render();
  await advance(60_000);
  await render({
    progress: {
      ...running,
      stages: [
        ...running.stages,
        { stage: "C4", state: "completed" },
        { stage: "C4", state: "running" },
      ],
    },
  });
  expect(delayed()).toBe("false");
  expect(container.querySelector("h3")?.textContent).toBe(defaults.title);
});

it("resets on a different submission or automatic-progression state", async () => {
  await render();
  await advance(60_000);
  await render({ submissionId: "call-b" });
  expect(delayed()).toBe("false");
  await advance(60_000);
  await render({
    submissionId: "call-b",
    progress: { ...running, automatic_progression: false },
  });
  expect(delayed()).toBe("false");
});

it("gives paused and error guidance priority and restarts the timer only on return to active", async () => {
  await render();
  await advance(60_000);
  await render({ needsAttention: true, paused: true });
  expect(delayed()).toBeUndefined();
  expect(container.textContent).toContain("Analysis paused");
  await advance(120_000);
  expect(container.textContent).not.toContain("WAITING FOR AN UPDATE");
  await render({ needsAttention: true });
  expect(container.textContent).toContain("Your call needs attention");
  await render();
  expect(delayed()).toBe("false");
});

it("cleans up the timer when removed for a completed report or navigation", async () => {
  await render();
  expect(vi.getTimerCount()).toBe(1);
  await act(async () => root.render(null));
  expect(vi.getTimerCount()).toBe(0);
});

it("keeps one stable explanation throughout a long wait, without a cycling timer", async () => {
  await render();
  const before = container.querySelector("h3")?.textContent;
  await advance(8_000);
  expect(container.textContent).toContain("Finding what was said");
  await advance(7_200_000);
  expect(container.querySelector("h3")?.textContent).toBe(before);
  expect(container.textContent).toContain("Still working");
  expect(vi.getTimerCount()).toBe(0);
});

it.each([
  ["C2", "Listening to the call"],
  ["C4", "Finding what was said"],
  ["C5", "Writing your report"],
])("explains %s only when its latest row is running", async (stage, copy) => {
  await render({
    progress: { ...running, stages: [{ stage, state: "running" }] },
  });
  expect(container.textContent).toContain(copy);
  await render({
    progress: {
      ...running,
      stages: [
        { stage, state: "running" },
        { stage, state: "completed" },
      ],
    },
  });
  expect(container.textContent).not.toContain(copy);
});

it("excludes time spent in a hidden tab from the unchanged foreground notice", async () => {
  await render();
  await advance(30_000);
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: "hidden",
  });
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  await advance(600_000);
  expect(delayed()).toBe("false");
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: "visible",
  });
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  await advance(29_999);
  expect(delayed()).toBe("false");
  await advance(1);
  expect(delayed()).toBe("true");
});

it.each(["refreshProblem", "waitingForApproval"] as const)(
  "does not call %s a silent provider wait",
  async (reason) => {
    await render({ [reason]: true });
    await advance(7_200_000);
    expect(container.textContent).not.toContain("Still working");
    expect(container.textContent).not.toMatch(
      /failed|remaining seconds|percent/i,
    );
  },
);

it("does not rotate copy or add motion when reduced motion is requested", async () => {
  const original = window.matchMedia;
  window.matchMedia = vi.fn().mockReturnValue({
    matches: true,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  try {
    await render();
    const text = container.textContent;
    await advance(24_000);
    expect(container.textContent).toBe(text);
    expect(vi.getTimerCount()).toBe(1);
  } finally {
    window.matchMedia = original;
  }
});

// Owner, 11 Dec 2026: a voicemail got a full coaching report from this button.
// A call held with no conversation has nothing to coach, so no button; every
// other stopped call keeps it, and the words stay as they are.
const stoppedCall = (
  reason: "level" | "short_call" | "no_conversation",
  canUpgrade: boolean,
): Progress => ({
  ...running,
  state: "held",
  has_report: false,
  failure_code: {
    level: "ai_data_only",
    short_call: "ai_short_call",
    no_conversation: "ai_no_conversation",
  }[reason],
  automatic_progression: false,
  recording_id: recordingId,
  run_state: "failed",
  minute_state: "released",
  retry_available: false,
  ai_skip: {
    level: reason === "level" ? "data_only" : "full",
    reason,
    stopped_before: "C4",
    can_upgrade: canUpgrade,
  },
});
const fullReportButton = () =>
  [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Get full report",
  );

it("shows no Get full report on a call with no conversation (a voicemail)", async () => {
  await render({
    submissionId,
    needsAttention: true,
    progress: stoppedCall("no_conversation", true),
  });
  expect(container.querySelector("h3")?.textContent).toBe(
    "Almost no conversation, no report",
  );
  expect(container.textContent).toContain(
    "Its transcript and lead details are saved.",
  );
  expect(fullReportButton()).toBeUndefined();
  expect(container.querySelector("button")).toBeNull();
  expect(container.textContent).not.toContain("full report");
});

it.each(["level", "short_call"] as const)(
  "keeps Get full report for an owner or admin on a %s stop",
  async (reason) => {
    await render({
      submissionId,
      needsAttention: true,
      progress: stoppedCall(reason, true),
    });
    expect(fullReportButton()).toBeDefined();
  },
);

it("keeps the seller's words on every stopped call, a voicemail too", async () => {
  for (const reason of ["level", "short_call", "no_conversation"] as const) {
    await render({
      submissionId,
      needsAttention: true,
      progress: stoppedCall(reason, false),
    });
    expect(fullReportButton()).toBeUndefined();
    expect(container.textContent).toContain(
      "An owner or admin can get the full report for this call.",
    );
  }
});
