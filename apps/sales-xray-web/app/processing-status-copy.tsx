"use client";

import { useEffect, useState } from "react";
import type { Progress } from "./acquisition-client";
import styles from "./processing-experience.module.css";
import { projectProcessing } from "./processing-state";
import { AnalysisRetryAction } from "./analysis-retry-status";

// Foreground observation only, never a provider timeout or predicted finish.
const UPDATE_WAIT_MS = 60_000;

/** Stops that only need the person's OK again: one tap, never a price. */
const NEEDS_OK = new Set(["needs_new_acceptance", "processing_budget_expired"]);

/** Why a call has no report, in plain words, from the server's own code; null
 *  when it gave none. Every stop keeps the recording. */
export function failureReason(
  progress: Pick<Progress, "failure_code" | "local_state" | "stages"> | null,
): string | null {
  const code = progress?.failure_code ?? "";
  // Only when nothing was read: a call with a finished step did open.
  if (
    progress?.local_state === "failed" &&
    !progress.stages.some((stage) => stage.state === "completed")
  )
    return "We couldn't open this recording.";
  if (/timeout|deadline/.test(code)) return "It took too long this time.";
  if (
    code.startsWith("conversation_call_map_") ||
    code.startsWith("conversation_report_") ||
    code.startsWith("conversation_ethics_")
  )
    return "The report didn't pass our checks, so it isn't shown.";
  if (code === "processing_authorization_or_input_unavailable")
    return "We couldn't reach the recording just then.";
  if (code === "stage_cancelled") return "The analysis was stopped.";
  if (code === "stage_uncertain") return "It stopped part-way.";
  if (code.endsWith("_transcript_incomplete"))
    return "We could only hear part of this call.";
  if (code.startsWith("conversation_"))
    return "The AI service didn't finish this call.";
  return code ? "Something went wrong on our side." : null;
}

/**
 * The one way on that a stopped call offers, or null: the full report for a
 * call saved without one, a retry or the person's OK for one that stopped.
 */
export function StatusAction({
  submissionId,
  progress,
}: {
  submissionId: string;
  progress: Progress | null;
}) {
  if (!hasStatusAction(progress)) return null;
  const skip = progress.ai_skip;
  return (
    <AnalysisRetryAction
      key={submissionId}
      submissionId={submissionId}
      recordingId={progress.recording_id}
      {...(skip
        ? { label: "Get full report", fullReport: true, level: skip.level }
        : {
            label: NEEDS_OK.has(progress.failure_code ?? "")
              ? "Continue analysis"
              : undefined,
          })}
    />
  );
}

export function hasStatusAction(
  progress: Progress | null,
): progress is Progress & { recording_id: string } {
  if (progress?.run_state !== "failed" || !progress.recording_id) return false;
  // No conversation (a voicemail, a network message, dead air): nothing to
  // coach, so no full report to get (owner, 11 Dec 2026).
  return progress.ai_skip
    ? progress.ai_skip.can_upgrade &&
        progress.ai_skip.reason !== "no_conversation"
    : progress.retry_available === true;
}

function ObservedStatus({
  title,
  description,
  suspended,
}: {
  title: string;
  description: string;
  suspended: boolean;
}) {
  const [delayed, setDelayed] = useState(false);
  useEffect(() => {
    let remaining = UPDATE_WAIT_MS;
    let started: number | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const sync = () => {
      clearTimeout(timer);
      if (started !== null)
        remaining = Math.max(0, remaining - (performance.now() - started));
      started = null;
      if (!suspended && document.visibilityState !== "hidden") {
        started = performance.now();
        timer = setTimeout(() => setDelayed(true), remaining);
      }
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [suspended]);
  return (
    <div className={styles.copy} data-update-delayed={delayed}>
      <h3>{title}</h3>
      <p>{description}</p>
      {delayed && !suspended && (
        <p className={styles.waitNotice}>
          Still working. Longer calls take a few minutes more.
        </p>
      )}
    </div>
  );
}

export function ProcessingStatusCopy({
  submissionId,
  progress,
  title,
  paused,
  needsAttention,
  refreshProblem = false,
  waitingForApproval = false,
  action = true,
}: {
  submissionId: string;
  progress: Progress | null;
  title: string;
  paused: boolean;
  needsAttention: boolean;
  refreshProblem?: boolean;
  waitingForApproval?: boolean;
  /** False where the page puts StatusAction somewhere else (in thumb's reach). */
  action?: boolean;
}) {
  if (progress?.run_state === "failed" && progress.ai_skip) {
    // AI on calls (owner, 21 Oct 2026): the seller's level or a short call, not a failure.
    const { reason } = progress.ai_skip;
    const off = reason === "level" && progress.ai_skip.level === "off";
    const short = reason !== "level";
    return (
      <div
        className={styles.copy}
        data-ai-skip={short ? reason : (progress.ai_skip.level ?? "")}
      >
        <h3>
          {reason === "short_call"
            ? "Short call, no report"
            : reason === "no_conversation"
              ? "Almost no conversation, no report"
              : off
                ? "AI is off for these calls"
                : "No report for these calls"}
        </h3>
        <p>
          {short
            ? reason === "short_call"
              ? "It's under a minute. Its transcript and lead details are saved."
              : "Its transcript and lead details are saved."
            : off
              ? "Saved and logged on its lead. No AI has read it."
              : "Its transcript and lead facts are saved."}
        </p>
        {progress.ai_skip.can_upgrade && progress.recording_id ? (
          action ? (
            <StatusAction submissionId={submissionId} progress={progress} />
          ) : null
        ) : (
          <p>An owner or admin can get the full report for this call.</p>
        )}
      </div>
    );
  }
  if (progress?.run_state === "failed") {
    // The accepted plan's 24 hours ran out, or a new release needs the person's OK
    // (orchestrator, 19 Oct 2026): no price, no time limit, only one tap.
    const needsOk = NEEDS_OK.has(progress.failure_code ?? "");
    return (
      <div className={styles.copy}>
        <h3>
          {needsOk
            ? "Tap to continue your analysis"
            : "This call wasn't analysed"}
        </h3>
        <p>
          {needsOk
            ? "Your recording is saved."
            : [
                failureReason(progress),
                progress.minute_state === "released"
                  ? "Your recording is saved and your minutes are back."
                  : "Your recording is saved.",
              ]
                .filter(Boolean)
                .join(" ")}
        </p>
        {action ? (
          <StatusAction submissionId={submissionId} progress={progress} />
        ) : null}
      </div>
    );
  }
  const projection = projectProcessing(progress, waitingForApproval);
  const current =
    projection.current?.state === "running" ? projection.current.stage : null;
  const description = progress?.has_report
    ? "Your report is ready. Opening it now."
    : progress?.failure_code === "budget_cap_reached"
      ? "Waiting for AI budget. Your call continues by itself as soon as it’s topped up."
      : progress?.run_state === "retrying"
        ? "Your recording is saved. The analysis is running again."
        : progress?.run_state === "queued"
          ? "Your recording is saved. It starts in a moment."
          : needsAttention && !progress?.run_state
            ? `${failureReason(progress) ?? "It stopped part-way."} Your recording is saved.`
            : waitingForApproval
              ? "Your recording is saved. Start analysis to get your report."
              : projection.unknown
                ? "Checking where this call is."
                : progress?.local_state !== "completed"
                  ? "Checking the recording."
                  : current === "C2"
                    ? "Listening to the call."
                    : current === "C4"
                      ? "Finding what was said and when."
                      : current === "C5"
                        ? "Writing your report."
                        : "Working on this call.";
  if (needsAttention && !progress?.run_state)
    return (
      <div className={styles.copy}>
        <h3>{paused ? "Analysis paused" : "Your call needs attention"}</h3>
        <p>{description}</p>
      </div>
    );
  return (
    <ObservedStatus
      key={JSON.stringify([submissionId, progress])}
      title={
        progress?.run_state
          ? {
              queued: "Starting soon",
              working: "Analysing your call",
              retrying: "Trying again",
              failed: "This call wasn't analysed",
              done: "Your report is ready",
            }[progress.run_state]
          : title
      }
      description={description}
      suspended={
        refreshProblem || waitingForApproval || Boolean(progress?.has_report)
      }
    />
  );
}
