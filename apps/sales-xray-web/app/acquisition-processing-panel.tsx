"use client";

import { CALLS_PAGE_NAME } from "./calls-page-name";
import { trackOnce, waitBand } from "./telemetry";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  Check,
  FileAudio2,
  MoreHorizontal,
  ShieldCheck,
} from "lucide-react";
import {
  acquisition,
  AcquisitionError,
  submissionPath,
  type Progress,
} from "./acquisition-client";
import { readyInWords } from "./calls/ready-state";
import { ProcessingStatusCopy } from "./processing-status-copy";
import { projectProcessing, type ProcessingStage } from "./processing-state";
import {
  formatElapsed,
  livePlanFromProgress,
  PROCESSING_STEPS,
  projectSteps,
  readLivePlan,
  serverStartedAt,
  serverStepDuration,
  stepIndexForStage,
  type LivePlan,
  type StepState,
} from "./processing-steps";
import { useWorkspaceAccess } from "./workspace-access";
import {
  AnalysisWave,
  CALL_WAVE_TRANSITION,
  useMeasuredWave,
} from "./analysis-wave";
import type { WaveformEnvelope } from "./source-waveform";
import { formatClock } from "./lightbox/time";
import { SlideText } from "./report-library/call-parts";
import styles from "./acquisition-processing-panel.module.css";

export type AcquisitionProcessingStageRow = {
  stage: ProcessingStage;
  state: string | null;
  label?: string;
};

type Props = {
  /** Pass projectProcessing(progress, waitingForApproval).rows; never advance these from a timer. */
  stageRows: readonly AcquisitionProcessingStageRow[];
  /** A server-backed status title, such as projectProcessing(...).title. */
  statusText: string;
  fileName?: string;
  fileMeta?: string;
  allowanceLabel?: string;
  paused?: boolean;
  submissionId?: string;
  progress?: Progress | null;
  waitingForApproval?: boolean;
  accepted?: boolean;
  refreshProblem?: boolean;
  /** When the call was saved (ISO), for the elapsed time; omitted when unknown. */
  startedAt?: string;
  /** Shown after "Delete this call…" in the menu: the one confirm step. */
  deleteConfirm?: {
    disabled: boolean;
    onDelete: () => void;
    onKeep: () => void;
  };
  /** Local review only: render static synthetic stages without live-call claims. */
  staticPreview?: boolean;
  /**
   * While the file is still being sent (before the call exists): how much
   * has arrived (0-1). The same panel then carries on into the analysis, so
   * the journey is one screen from the first byte to the report.
   */
  upload?: { fraction: number | null } | null;
  /**
   * The file's own wave, measured in this browser before it was sent: drawn
   * until the server's measurement arrives, so the call's shape carries on
   * from the chosen file through sending and the steps.
   */
  localEnvelope?: WaveformEnvelope | null;
  /** Recordings chosen with this one and still to analyse: the next is one
   *  tap away, while this call's report is made. */
  next?: { waiting: number; onNext: () => void } | null;
  children?: ReactNode;
};

const POLL_MS = 3_000;
const HIDDEN_POLL_MS = 15_000;
// A ready report the page hasn't opened after this long gets a button.
const OPEN_FALLBACK_MS = 8_000;
// Past this, a call without the server's own estimate says it is a long one.
const LONG_WAIT_MS = 4 * 60_000;
// The server's time left never goes under this: from here it only says "almost".
const LAST_SECONDS = 15;
// This long past that time, the wait says it is a long one.
const LATE_MS = 60_000;
const DONE = PROCESSING_STEPS.length;

type Times = { start: (number | null)[]; end: (number | null)[] };
const noTimes = (): Times => ({
  start: PROCESSING_STEPS.map(() => null),
  end: PROCESSING_STEPS.map(() => null),
});

/**
 * The plan's live stage, read every few seconds while the call is analysed
 * (slower in a background tab). Step durations are kept only for steps this
 * screen saw start and finish, so nothing is guessed.
 */
function useLivePlan(submissionId: string | undefined, enabled: boolean) {
  const [plan, setPlan] = useState<LivePlan | null>(null);
  const [times, setTimes] = useState<Times>(noTimes);
  const lastIndex = useRef<number | null>(null);
  useEffect(() => {
    if (!submissionId || !enabled) return;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const tick = async () => {
      try {
        const next = readLivePlan(
          await acquisition(`${submissionPath(submissionId)}/plan`, {
            signal: abort.signal,
          }),
        );
        if (abort.signal.aborted) return;
        if (next) {
          const finished =
            next.reportReady ||
            next.state === "completed" ||
            next.state === "cancelled";
          const index = finished ? DONE : stepIndexForStage(next.stage);
          const before = lastIndex.current;
          if (index !== null && before !== null && index > before) {
            const now = Date.now();
            setTimes((current) => ({
              start: current.start.map((value, step) =>
                step === index ? now : value,
              ),
              end: current.end.map((value, step) =>
                step >= before && step < index ? now : value,
              ),
            }));
          }
          if (index !== null) lastIndex.current = index;
          setPlan(next);
          stopped = finished;
        }
      } catch (error) {
        if (abort.signal.aborted) return;
        // A call without a plan (older servers) keeps the task rows as truth.
        if (
          error instanceof AcquisitionError &&
          [401, 403, 404].includes(error.status)
        )
          stopped = true;
      }
      if (!stopped && !abort.signal.aborted)
        timer = setTimeout(
          () => void tick(),
          document.visibilityState === "hidden" ? HIDDEN_POLL_MS : POLL_MS,
        );
    };
    void tick();
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [submissionId, enabled]);
  return { plan, times };
}

/** The browser's own offline signal, for one honest line. */
function useOffline() {
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    const sync = () => setOffline(!navigator.onLine);
    const first = setTimeout(sync, 0);
    window.addEventListener("online", sync);
    window.addEventListener("offline", sync);
    return () => {
      clearTimeout(first);
      window.removeEventListener("online", sync);
      window.removeEventListener("offline", sync);
    };
  }, []);
  return offline;
}

/** A clock for the elapsed time, ticking only while it is shown. */
function useNow(running: boolean) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    if (!running) return;
    const tick = () => setNow(Date.now());
    const first = setTimeout(tick, 0);
    const timer = setInterval(tick, 1_000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [running]);
  return now;
}

/** When the server expects this report, kept from the first time it said so:
 *  its number stops at the last seconds and never says a report is late. */
function useExpectedAt(seconds: number | null) {
  const [at, setAt] = useState<number | null>(null);
  const waiting = seconds !== null && at === null;
  useEffect(() => {
    if (!waiting) return;
    const first = setTimeout(() => setAt(Date.now() + seconds * 1_000), 0);
    return () => clearTimeout(first);
  }, [waiting, seconds]);
  return at;
}

/**
 * How long the wait still is: the server's own time left for this call (from
 * its length and how long calls like it take), else what a call usually takes.
 * The server counts from the call's arrival, so a report asked for later
 * starts from the usual time; one well past its time says so.
 */
function waitLine(
  told: number | null,
  waited: number | null,
  past: number | null,
) {
  const last = told !== null && told <= LAST_SECONDS;
  const long = waited !== null && waited > LONG_WAIT_MS;
  if (last && long && past !== null && past > LATE_MS)
    return "Taking longer than usual";
  if (told !== null && !(last && waited !== null && waited < LATE_MS))
    return readyInWords(told);
  return long
    ? "A longer call takes a few minutes more"
    : "Usually 2–3 minutes";
}

/** A step's status: measured time when seen, else the server's own label. */
function stepStatus(
  state: StepState,
  duration: number | null,
  row: AcquisitionProcessingStageRow | undefined,
  failed = false,
) {
  if (state === "done") {
    // Under a second (work already saved, a cached step) is just "Done", never "0:00".
    if (duration !== null && duration >= 1_000)
      return `Done · ${formatElapsed(duration)}`;
    // Part of the work is saved, not the whole step: say exactly that.
    return row?.state === "saved" ? "Work saved" : "Done";
  }
  if (state === "active") return "In progress";
  if (state === "attention")
    // A run the server reports failed stopped here; it is not paused.
    return failed
      ? "Didn’t finish"
      : row?.state === "uncertain"
        ? "Paused · needs attention"
        : ["failed", "held"].includes(row?.state ?? "")
          ? "Needs attention"
          : "Paused";
  return row?.state === "queued" || row?.state === "pending" ? "Queued" : "";
}

export function AcquisitionProcessingPanel({
  stageRows,
  fileName,
  fileMeta,
  paused = false,
  submissionId,
  refreshProblem = false,
  progress,
  waitingForApproval = false,
  accepted = false,
  startedAt,
  deleteConfirm,
  staticPreview = false,
  upload = null,
  localEnvelope = null,
  next = null,
  children,
}: Props) {
  const access = useWorkspaceAccess();
  const offline = useOffline();
  const projection = projectProcessing(progress ?? null, waitingForApproval);
  // Newer servers report the stage and its times in the progress read the
  // page already polls; older ones need this panel's own plan read.
  const serverPlan = livePlanFromProgress(progress);
  const polled = useLivePlan(submissionId, !staticPreview && !serverPlan);
  const live = serverPlan ? { ...polled, plan: serverPlan } : polled;
  const stageTimes = progress?.stage_progress;
  const needsAttention =
    paused ||
    projection.paused ||
    progress?.run_state === "failed" ||
    stageRows.some((row) =>
      ["held", "failed", "cancelled", "uncertain"].includes(row.state ?? ""),
    ) ||
    ["held", "failed"].includes(live.plan?.state ?? "");
  const hasReport = Boolean(progress?.has_report || live.plan?.reportReady);
  const analysed = projectSteps({
    plan: live.plan,
    rows: stageRows,
    attention: needsAttention,
    hasReport,
  });
  // While the file is still being sent, no analysis step has begun.
  const states = upload ? analysed.map((): StepState => "waiting") : analysed;
  const notStarted = waitingForApproval && !accepted && !live.plan?.stage;
  const working =
    !staticPreview && !needsAttention && !hasReport && !notStarted;
  // The server's first recorded start wins over when this page saw it begin.
  const started =
    serverStartedAt(stageTimes) ?? (startedAt ? Date.parse(startedAt) : NaN);
  const now = useNow(working && Number.isFinite(started));
  // A call saved without a report on purpose (short, little talk, or the
  // seller's AI level) is a result, not a problem (owner, 26 Oct 2026).
  const savedShort = Boolean(
    progress?.run_state === "failed" && progress.ai_skip,
  );
  const waited =
    now !== null && Number.isFinite(started) ? now - started : null;
  const elapsed = waited === null ? null : formatElapsed(waited);
  const told =
    progress?.report?.state === "reading" ? progress.report.etaSeconds : null;
  const expectedAt = useExpectedAt(told);
  const expected = waitLine(
    told,
    waited,
    now !== null && expectedAt !== null ? now - expectedAt : null,
  );

  // Analytics only: the person saw the analysis finish here (wait in bands).
  // A call that was already done when the panel opened is not counted.
  const sawWorking = useRef(false);
  useEffect(() => {
    if (!hasReport) {
      sawWorking.current = true;
      return;
    }
    if (staticPreview || !submissionId || !sawWorking.current) return;
    trackOnce(`analysis-done:${submissionId}`, "sx.analysis_seen_done", {
      wait_band: waitBand(Date.now() - started),
    });
  }, [hasReport, staticPreview, submissionId, started]);

  const [openStale, setOpenStale] = useState(false);
  useEffect(() => {
    if (!hasReport || staticPreview) return;
    const timer = setTimeout(() => setOpenStale(true), OPEN_FALLBACK_MS);
    return () => clearTimeout(timer);
  }, [hasReport, staticPreview]);

  const measured = useMeasuredWave(
    staticPreview || upload ? undefined : submissionId,
    progress?.current_stage ?? live.plan?.stage ?? null,
  );
  const envelope = measured ?? (staticPreview ? null : localEnvelope);
  const phase = staticPreview
    ? "example"
    : upload
      ? "sending"
      : needsAttention
        ? "attention"
        : hasReport
          ? "done"
          : notStarted
            ? "ready"
            : "working";
  // The server runs it again (after Try again, or a step waiting to rerun).
  const retrying = phase === "working" && progress?.run_state === "retrying";
  const headline =
    phase === "example"
      ? "Example processing state"
      : phase === "attention"
        ? projection.paused
          ? "Analysis paused"
          : "Your call needs attention"
        : phase === "done"
          ? "Your report is ready"
          : phase === "ready"
            ? "Ready to start"
            : phase === "sending"
              ? "Sending your call"
              : retrying
                ? "Trying again"
                : "Analysing your call";
  const subline =
    phase === "example"
      ? "Paused interface example. No call was uploaded or analysed."
      : phase === "attention"
        ? "It stopped part-way. Your recording is saved."
        : phase === "done"
          ? "Opening it now."
          : phase === "ready"
            ? "Your recording is saved. Start analysis to get your report."
            : phase === "sending"
              ? upload?.fraction != null
                ? `${Math.round(upload.fraction * 100)}% sent · keep this tab open until it's sent`
                : "Keep this tab open until it's sent"
              : refreshProblem || offline
                ? offline
                  ? "You're offline. The analysis goes on; this updates when you're back."
                  : "We can't check on it right now. The analysis goes on."
                : retrying
                  ? "Your recording is saved. The analysis is running again."
                  : `${expected}${elapsed ? ` · ${elapsed} so far` : ""}`;
  const signedIn = access?.authenticated === true;
  // Recovery and start actions stay in view; the rest wait in the ⋯ menu.
  const actionsInline = phase === "attention" || phase === "ready";

  return (
    <section
      className={styles.panel}
      aria-label={
        staticPreview ? "Example analysis progress" : "Analysis progress"
      }
      data-phase={phase}
      data-paused={needsAttention}
      data-fixture={staticPreview}
    >
      <div className={styles.file}>
        <FileAudio2 size={16} strokeWidth={1.9} aria-hidden="true" />
        <strong title={fileName || undefined}>
          <SlideText>
            {fileName || (staticPreview ? "Example audio" : "Your recording")}
          </SlideText>
        </strong>
        {fileMeta || envelope ? (
          <small>
            {[
              fileMeta,
              // The server's measurement, as soon as it has one.
              envelope
                ? formatClock(envelope.duration_ms).replace(/^0(?=\d:)/, "")
                : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </small>
        ) : null}
        {!staticPreview && !actionsInline && children ? (
          <details className={styles.more}>
            <summary
              data-sx-feature="analysis_processing_more_actions"
              aria-label="More actions"
              title="More actions"
            >
              <MoreHorizontal size={16} aria-hidden="true" />
            </summary>
            <div
              data-sx-feature="analysis_processing_call_actions"
              className={styles.menu}
              role="group"
              aria-label="Call actions"
              // Choosing an item closes the menu.
              onClick={(event) => {
                if ((event.target as Element).closest("button, a"))
                  event.currentTarget
                    .closest("details")
                    ?.removeAttribute("open");
              }}
            >
              {children}
            </div>
          </details>
        ) : null}
      </div>

      <div className={styles.head}>
        <span
          className={styles.signal}
          data-phase={savedShort ? "done" : phase}
          aria-hidden="true"
        >
          {savedShort ? (
            <Check size={16} strokeWidth={2.6} />
          ) : phase === "attention" ? (
            <AlertTriangle size={16} strokeWidth={2.2} />
          ) : phase === "done" ? (
            <Check size={16} strokeWidth={2.6} />
          ) : phase === "working" || phase === "sending" ? (
            <span className={styles.eq}>
              <i />
              <i />
              <i />
              <i />
            </span>
          ) : (
            <i />
          )}
        </span>
        <div
          className={styles.headCopy}
          role="status"
          aria-live="polite"
          aria-atomic="true"
        >
          {phase === "attention" && submissionId ? (
            // The reason and any safe retry (Strike C) come from the status copy.
            <ProcessingStatusCopy
              submissionId={submissionId}
              progress={progress ?? null}
              title={headline}
              paused={projection.paused}
              needsAttention
              refreshProblem={refreshProblem || offline}
              waitingForApproval={waitingForApproval}
            />
          ) : (
            <>
              <h2 id="acquisition-processing-title">{headline}</h2>
              <p>{subline}</p>
            </>
          )}
        </div>
      </div>

      {/* The call itself: teal up to the finished steps, the current
          step's stretch listening; no percentage the server doesn't give. */}
      <AnalysisWave
        envelope={envelope}
        // The chosen file's wave moves here from its card on "Analyse".
        transitionName={phase === "sending" ? CALL_WAVE_TRANSITION : undefined}
        arrived={upload?.fraction ?? undefined}
        played={
          phase === "done"
            ? 1
            : states.filter((state) => state === "done").length /
              PROCESSING_STEPS.length
        }
        state={
          phase === "sending"
            ? "arriving"
            : phase === "working"
              ? "working"
              : phase === "attention"
                ? "attention"
                : phase === "done"
                  ? "done"
                  : "still"
        }
      />

      <ol
        className={styles.steps}
        aria-label="Processing stages"
        data-saved-short={savedShort ? "" : undefined}
      >
        {PROCESSING_STEPS.map((step, index) => {
          const state = states[index];
          const start = live.times.start[index];
          const end = live.times.end[index];
          const duration =
            serverStepDuration(stageTimes, index) ??
            (start !== null && end !== null ? Math.max(0, end - start) : null);
          return (
            <li
              key={step.id}
              className={styles.step}
              data-stage={step.id}
              data-state={state}
              aria-current={state === "active" ? "step" : undefined}
            >
              <span className={styles.marker} aria-hidden="true">
                {state === "done" ? (
                  <Check size={13} strokeWidth={3} />
                ) : state === "attention" ? (
                  <AlertTriangle size={12} strokeWidth={2.4} />
                ) : null}
              </span>
              <span className={styles.stepCopy}>
                <strong>{step.title}</strong>
                <span>{step.description}</span>
              </span>
              <small className={styles.stepStatus}>
                {stepStatus(
                  state,
                  duration,
                  stageRows.find((row) => row.stage === step.id),
                  progress?.run_state === "failed",
                )}
              </small>
            </li>
          );
        })}
      </ol>

      {!staticPreview && phase === "attention" && (
        <aside className={styles.savedWork} aria-label="Saved work">
          <ShieldCheck size={16} aria-hidden="true" />
          <div>
            <strong>Your recording is saved</strong>
            <p>There’s no need to upload it again.</p>
            {projection.savedTranscript ? (
              <p>The transcript is saved with this call.</p>
            ) : progress?.run_state !== "failed" ? (
              // Only while it may still continue; a failed run lists what's saved.
              <p>The full transcript isn’t confirmed yet.</p>
            ) : null}
            {projection.savedEvidence && (
              <p>Part of the analysis is saved with this call.</p>
            )}
          </div>
        </aside>
      )}

      {!staticPreview && actionsInline && children ? (
        <div className={styles.actions} role="group" aria-label="Call actions">
          {children}
        </div>
      ) : null}

      {phase === "done" && openStale ? (
        <div className={styles.actions}>
          <button
            data-sx-feature="analysis_processing_open_report"
            type="button"
            className="primary-button"
            onClick={() => window.location.reload()}
          >
            Open report
          </button>
        </div>
      ) : null}

      {deleteConfirm && !staticPreview ? (
        <div className={styles.confirm} role="alert">
          <p>Remove this recording and its report? This cannot be undone.</p>
          <div className={styles.actions}>
            <button
              data-sx-feature="analysis_processing_delete_call"
              type="button"
              className={styles.danger}
              disabled={deleteConfirm.disabled}
              onClick={deleteConfirm.onDelete}
            >
              Delete call
            </button>
            <button
              data-sx-feature="analysis_processing_keep_call"
              type="button"
              className={styles.keep}
              onClick={deleteConfirm.onKeep}
            >
              Keep call
            </button>
          </div>
        </div>
      ) : null}

      {next?.waiting && phase === "working" ? (
        <div className={styles.actions}>
          <button
            data-sx-feature="analysis_processing_next_recording"
            type="button"
            className="primary-button"
            onClick={next.onNext}
          >
            Analyse next · {next.waiting} left
          </button>
        </div>
      ) : null}

      {phase === "working" && (
        <p className={styles.note}>
          {signedIn
            ? `You can leave this page. Your report will appear in ${CALLS_PAGE_NAME} when it’s ready.`
            : "You can leave this page. Keep this call’s link to come back while your session and call remain available."}
        </p>
      )}
    </section>
  );
}
