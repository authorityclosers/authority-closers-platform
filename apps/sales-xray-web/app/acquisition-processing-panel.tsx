"use client";

import { CALLS_PAGE_NAME } from "./calls-page-name";
import { trackOnce, waitBand } from "./telemetry";
import {
  Children,
  isValidElement,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { MoreHorizontal } from "lucide-react";
import {
  acquisition,
  AcquisitionError,
  submissionPath,
  type Progress,
} from "./acquisition-client";
import { readyInWords } from "./calls/ready-state";
import {
  hasStatusAction,
  ProcessingStatusCopy,
  StatusAction,
} from "./processing-status-copy";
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
import { CALL_WAVE_TRANSITION, useMeasuredWave } from "./analysis-wave";
import type { WaveformEnvelope } from "./source-waveform";
import { formatClock } from "./lightbox/time";
import { SlideText } from "./report-library/call-parts";
import { useEarlyWords, type SaidLine } from "./early-words";
import { HeardLines } from "./voice-stage/heard-lines";
import { VoiceStage, type VoicePhase } from "./voice-stage/voice-stage";
import { useVoicesBeat, voicesLine } from "./voice-stage/voices-beat";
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
  /** The report is in hand and rises next: the voice opens outward and goes. */
  opening?: boolean;
  /** What did not go through for this call: this screen says it itself. */
  trouble?: CallTrouble | null;
  children?: ReactNode;
};

/**
 * Something about this call did not go through. Its words stand where the
 * step's own words were, and the way on is the one button in the thumb's
 * reach, so no card lies over the steps. `soft`: this screen's own words say it
 * already (the call can't be read just now, or its run stopped), so they stay
 * and only the way on is added.
 */
export type CallTrouble = {
  soft?: boolean;
  title: string;
  message: ReactNode;
  main: ReactNode;
  more?: ReactNode;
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
  opening = false,
  trouble = null,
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
  // The server says itself whether it still works on the call: a step of an
  // earlier attempt that failed is not a stop while it tries again.
  const goesOn = ["queued", "working", "retrying"].includes(
    progress?.run_state ?? "",
  );
  const needsAttention =
    !goesOn &&
    (paused ||
      projection.paused ||
      progress?.run_state === "failed" ||
      stageRows.some((row) =>
        ["held", "failed", "cancelled", "uncertain"].includes(row.state ?? ""),
      ) ||
      ["held", "failed"].includes(live.plan?.state ?? ""));
  const hasReport = Boolean(progress?.has_report || live.plan?.reportReady);
  const analysed = projectSteps({
    plan: live.plan,
    rows: stageRows,
    attention: needsAttention,
    hasReport,
  });
  // A call saved without a report on purpose (short, little talk, or the
  // seller's AI level) is a result, not a problem (owner, 26 Oct 2026).
  const savedShort = Boolean(
    progress?.run_state === "failed" && progress.ai_skip,
  );
  const states = analysed.map((state, index): StepState => {
    // While the file is still being sent, no analysis step has begun.
    if (upload) return "waiting";
    // Such a call keeps the tick of every step that was finished.
    const row = stageRows.find((r) => r.stage === PROCESSING_STEPS[index].id);
    if (savedShort && row?.state === "completed") return "done";
    // While the server still works on the call, no step says it stopped.
    return goesOn && state === "attention" ? "active" : state;
  });
  const notStarted = waitingForApproval && !accepted && !live.plan?.stage;
  const stopped = trouble && !trouble.soft ? trouble : null;
  const working =
    !staticPreview && !stopped && !needsAttention && !hasReport && !notStarted;
  // The server's first recorded start wins over when this page saw it begin.
  const started =
    serverStartedAt(stageTimes) ?? (startedAt ? Date.parse(startedAt) : NaN);
  const now = useNow(working && Number.isFinite(started));
  const waited =
    now !== null && Number.isFinite(started) ? now - started : null;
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
  // What was said, from the end of the listening step (null until it is here).
  const words = useEarlyWords(submissionId, {
    enabled: working && !upload,
    stage: progress?.current_stage ?? live.plan?.stage ?? null,
  });
  // As they arrive: first who speaks, then what was said, then what mattered.
  const played = useVoicesBeat(
    submissionId,
    working ? (progress?.current_stage ?? live.plan?.stage ?? null) : null,
    words,
  );
  const [line, setLine] = useState<SaidLine | null>(null);
  const said = useMemo(
    () =>
      line && words?.durationMs
        ? { at: line.startMs / words.durationMs, voice: line.voice }
        : null,
    [line, words],
  );
  const phase = staticPreview
    ? "example"
    : upload
      ? "sending"
      : stopped
        ? "trouble"
        : needsAttention
          ? "attention"
          : hasReport
            ? "done"
            : notStarted
              ? "ready"
              : "working";
  const sent = upload?.fraction ?? null;
  // Every byte has gone; the server now checks and keeps the file.
  const allSent = sent !== null && sent >= 1;
  // The server runs it again (after Try again, or a step waiting to rerun).
  const retrying = phase === "working" && progress?.run_state === "retrying";
  const signedIn = access?.authenticated === true;
  const off = !staticPreview && (offline || refreshProblem);
  // "Here is what was said" only over a line that stands there.
  const beat =
    played === "words" && (off || !words?.lines.length) ? null : played;
  // The step it is on; before one has begun, the first still open.
  const at = states.indexOf("active");
  const current = at >= 0 ? at : states.indexOf("waiting");
  const step = PROCESSING_STEPS[current] ?? null;
  const queued = phase === "working" && progress?.run_state === "queued";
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
              ? allSent
                ? "Saving your call"
                : "Sending your call"
              : retrying
                ? "Trying again"
                : queued
                  ? "Starting soon"
                  : beat === "voices"
                    ? voicesLine(words?.voices ?? 2)
                    : beat === "words"
                      ? "Here is what was said"
                      : at >= 0 && step
                        ? step.headline
                        : "Analysing your call";
  // One line under the headline, and one more where the call's words stand.
  const [subline, aside] =
    phase === "example"
      ? ["Paused interface example", "No call was uploaded or analysed."]
      : phase === "attention"
        ? ["It stopped part-way.", "Your recording is saved."]
        : phase === "done"
          ? ["Opening it now", ""]
          : phase === "ready"
            ? ["Your recording is saved", "Start analysis to get your report."]
            : phase === "sending"
              ? sent === null
                ? ["Stay here until it’s sent", ""]
                : allSent
                  ? ["All of it is sent", "Stay here a moment longer."]
                  : [
                      `${Math.min(99, Math.round(sent * 100))}% sent`,
                      "Stay here until it’s sent.",
                    ]
              : off
                ? offline
                  ? [
                      "You’re offline",
                      "It goes on without you. This updates when you’re back.",
                    ]
                  : [
                      "We can't check on it right now",
                      "The analysis goes on, and this page keeps checking.",
                    ]
                : retrying
                  ? [
                      "Your recording is saved",
                      "The analysis is running again.",
                    ]
                  : progress?.failure_code === "budget_cap_reached"
                    ? [
                        "Waiting for AI budget",
                        "It goes on by itself as soon as it’s topped up.",
                      ]
                    : [
                        expected,
                        beat ? "Who speaks when" : (step?.description ?? ""),
                      ];
  const voice: VoicePhase =
    phase === "sending"
      ? "sending"
      : phase === "done"
        ? // The light opens only when the report is in hand to rise under it.
          opening
          ? "ready"
          : "writing"
        : phase === "working"
          ? beat
            ? "voices"
            : (["listening", "finding", "writing"] as const)[
                // Every step done and the report on its way: still its page.
                current < 0 && states.every((state) => state === "done")
                  ? 2
                  : Math.max(0, current)
              ]
          : "rest";
  // The one button in the thumb's reach; whatever else the call offers waits
  // in the ⋯ menu.
  const offers = Children.toArray(children);
  const own = phase === "attention" && hasStatusAction(progress ?? null);
  const main =
    own || trouble || (phase !== "attention" && phase !== "ready")
      ? null
      : (MAIN_OFFERS.map((name) =>
          offers.find((offer) => featureOf(offer) === name),
        ).find(Boolean) ?? null);
  const rest = offers.filter((offer) => offer !== main);

  return (
    <section
      className={styles.panel}
      aria-label={
        staticPreview ? "Example analysis progress" : "Analysis progress"
      }
      data-phase={phase}
      data-paused={needsAttention}
      data-opening={phase === "done" && opening ? "" : undefined}
      data-fixture={staticPreview}
    >
      <div className={styles.file}>
        <strong title={fileName || undefined}>
          <SlideText>
            {fileName || (staticPreview ? "Example audio" : "Your recording")}
          </SlideText>
        </strong>
        {envelope || fileMeta ? (
          <small>
            {envelope
              ? formatClock(envelope.duration_ms).replace(/^0(?=\d:)/, "")
              : fileMeta}
          </small>
        ) : null}
        {!staticPreview && rest.length ? (
          <details className={styles.more}>
            <summary
              data-sx-feature="analysis_processing_more_actions"
              aria-label="More actions"
              title="More actions"
            >
              <MoreHorizontal size={20} aria-hidden="true" />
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
              {rest}
            </div>
          </details>
        ) : null}
      </div>

      {/* The call itself, in one place from the chosen file to the report. */}
      <div
        className={styles.voice}
        style={
          phase === "sending"
            ? { viewTransitionName: CALL_WAVE_TRANSITION }
            : undefined
        }
      >
        <VoiceStage
          envelope={envelope}
          phase={voice}
          arrived={sent ?? undefined}
          turns={words?.turns ?? null}
          said={beat === "words" ? said : null}
          label={
            phase === "sending"
              ? sent === null || allSent
                ? headline
                : `${headline}, ${subline}`
              : "Your call"
          }
        />
      </div>

      <div
        // A new box for a new kind of news: a screen reader hears it at once.
        key={stopped ? "trouble" : "step"}
        className={styles.words}
        role={stopped ? "alert" : "status"}
        aria-live={stopped ? undefined : "polite"}
        aria-atomic="true"
      >
        {stopped ? (
          <>
            <h2 id="acquisition-processing-title">
              <Swap>{stopped.title}</Swap>
            </h2>
            {stopped.message}
          </>
        ) : phase === "attention" && submissionId ? (
          // The reason comes from the status copy; its one button stands below.
          <ProcessingStatusCopy
            submissionId={submissionId}
            progress={progress ?? null}
            title={headline}
            paused={projection.paused}
            needsAttention
            refreshProblem={refreshProblem || offline}
            waitingForApproval={waitingForApproval}
            action={false}
          />
        ) : (
          <>
            <h2 id="acquisition-processing-title">
              <Swap>{headline}</Swap>
            </h2>
            {/* The share counts up all the time: the voice above holds it for
                a screen reader, so it is not read out at every step. */}
            <p aria-hidden={phase === "sending" && sent !== null && !allSent}>
              <Swap>{subline}</Swap>
            </p>
          </>
        )}
      </div>

      {stopped ? null : phase === "attention" ? (
        // A run that failed says what is kept in its reason already.
        projection.savedTranscript && progress?.run_state !== "failed" ? (
          <p className={styles.saved} aria-label="Saved work">
            {projection.savedEvidence
              ? "The transcript and part of the analysis are saved with this call."
              : "The transcript is saved with this call."}
          </p>
        ) : null
      ) : (
        <div className={styles.heard}>
          <HeardLines
            words={
              phase === "working" && !off && beat !== "voices" ? words : null
            }
            onLine={setLine}
          >
            {aside}
          </HeardLines>
        </div>
      )}

      {/* A start that did not go through has no steps yet. */}
      {stopped ? null : (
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
              (start !== null && end !== null
                ? Math.max(0, end - start)
                : null);
            return (
              <li
                key={step.id}
                className={styles.step}
                data-stage={step.id}
                data-state={state}
                aria-current={state === "active" ? "step" : undefined}
              >
                <StepIcon step={step.id} state={state} skipped={savedShort} />
                <strong>{step.short}</strong>
                <StepStatus
                  state={state}
                  duration={duration}
                  row={stageRows.find((row) => row.stage === step.id)}
                  failed={progress?.run_state === "failed"}
                  skipped={savedShort}
                />
              </li>
            );
          })}
        </ol>
      )}

      <div className={styles.foot}>
        {deleteConfirm && !staticPreview ? (
          <div className={styles.confirm} role="alert">
            <p>Remove this recording and its report? This cannot be undone.</p>
            <div>
              <button
                data-sx-feature="analysis_processing_keep_call"
                type="button"
                className={styles.keep}
                onClick={deleteConfirm.onKeep}
              >
                Keep call
              </button>
              <button
                data-sx-feature="analysis_processing_delete_call"
                type="button"
                className={styles.danger}
                disabled={deleteConfirm.disabled}
                onClick={deleteConfirm.onDelete}
              >
                Delete call
              </button>
            </div>
          </div>
        ) : trouble && !(trouble.soft && own) ? (
          <>
            <div className={styles.main}>{trouble.main}</div>
            {trouble.more ? (
              <div className={styles.others}>{trouble.more}</div>
            ) : null}
          </>
        ) : own && submissionId ? (
          <div className={styles.main}>
            <StatusAction
              submissionId={submissionId}
              progress={progress ?? null}
            />
          </div>
        ) : main && !staticPreview ? (
          <div className={styles.main}>{main}</div>
        ) : phase === "done" && openStale ? (
          <div className={styles.main}>
            <button
              data-sx-feature="analysis_processing_open_report"
              type="button"
              className="primary-button"
              onClick={() => window.location.reload()}
            >
              Open report
            </button>
          </div>
        ) : phase === "working" || phase === "done" ? (
          <>
            {phase === "working" && next?.waiting ? (
              <div className={styles.main}>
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
            {/* A narrow screen breaks between the two sentences. */}
            <p
              className={styles.note}
              // The report opens next: the line goes, its room stays, so
              // nothing above it moves.
              data-gone={phase === "done" ? "" : undefined}
            >
              <span>You can leave.</span>{" "}
              <span>
                {signedIn
                  ? `Your report will be in ${CALLS_PAGE_NAME}.`
                  : "Keep this call’s link to come back while your session and call remain available."}
              </span>
            </p>
          </>
        ) : null}
      </div>
    </section>
  );
}

/** The studio's own buttons that move a call on, the first that is there wins. */
const MAIN_OFFERS = [
  "analysis_studio_start_analysis",
  "analysis_studio_fresh_plan",
  "analysis_studio_analyse_another_call",
];

function featureOf(node: ReactNode): string | null {
  if (!isValidElement<{ "data-sx-feature"?: string }>(node)) return null;
  return node.props["data-sx-feature"] ?? null;
}

/**
 * Words that change in place: the new ones rise in while the old ones leave
 * upward from the same spot. The old ones are drawn by the stylesheet only, so
 * a screen reader hears each line once.
 */
function Swap({ children: text }: { children: string }) {
  // A percentage counts up in its place; only other words rise in.
  const words = text.replace(/^\d+(?=%)/, "");
  const [shown, setShown] = useState({ words, text, before: "" });
  if (shown.text !== text)
    setShown({
      words,
      text,
      before: shown.words === words ? shown.before : shown.text,
    });
  return (
    <span key={words} className={styles.swap} data-before={shown.before}>
      <span>{text}</span>
    </span>
  );
}

/** Each step's own drawn sign; a tick once it is done. */
function StepIcon({
  step,
  state,
  skipped,
}: {
  step: (typeof PROCESSING_STEPS)[number]["id"];
  state: StepState;
  skipped: boolean;
}) {
  return (
    <svg
      className={styles.icon}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {state === "done" ? (
        <path
          className={styles.tick}
          pathLength={1}
          d="m5 12.6 4.6 4.6L19 7.4"
        />
      ) : state === "attention" && !skipped ? (
        <>
          <path d="M10.3 4.9 3.2 17.2A2 2 0 0 0 4.9 20.2h14.2a2 2 0 0 0 1.7-3L13.7 4.9a2 2 0 0 0-3.4 0Z" />
          <path d="M12 9.6v4.2M12 16.9v.1" />
        </>
      ) : step === "C2" ? (
        // The voice.
        <g className={styles.bars}>
          <path d="M4 10.4v3.2" />
          <path d="M8 7.4v9.2" />
          <path d="M12 4v16" />
          <path d="M16 8.2v7.6" />
          <path d="M20 10.6v2.8" />
        </g>
      ) : step === "C4" ? (
        // The same voice with the moment that stands out.
        <>
          <path className={styles.gem} d="m12 3 3 3-3 3-3-3Z" />
          <path d="M4 15.4v3.2M8 13v8M12 12.6V21M16 13v8M20 15.4v3.2" />
        </>
      ) : (
        // The page it becomes.
        <>
          <path d="M7.4 3h9.2A2.4 2.4 0 0 1 19 5.4v13.2a2.4 2.4 0 0 1-2.4 2.4H7.4A2.4 2.4 0 0 1 5 18.6V5.4A2.4 2.4 0 0 1 7.4 3Z" />
          <g className={styles.lines}>
            <path pathLength={1} d="M8.6 8h6.8" />
            <path pathLength={1} d="M8.6 12h6.8" />
            <path pathLength={1} d="M8.6 16h3.8" />
          </g>
        </>
      )}
    </svg>
  );
}

/** Under a step: the time it took by the server's clock, or why it stopped. */
function StepStatus({
  state,
  duration,
  row,
  failed,
  skipped,
}: {
  state: StepState;
  duration: number | null;
  row: AcquisitionProcessingStageRow | undefined;
  failed: boolean;
  skipped: boolean;
}) {
  // Under a second (work already saved, a cached step) is just "Done", never "0:00".
  const took = state === "done" && duration !== null && duration >= 1_000;
  if (took)
    return (
      <small>
        <span className="visually-hidden">Done · </span>
        {formatElapsed(duration)}
      </small>
    );
  const said =
    state === "done"
      ? // Part of the work is saved, not the whole step: say exactly that.
        row?.state === "saved"
        ? "Work saved"
        : "Done"
      : state === "active"
        ? "In progress"
        : state === "attention" && !skipped
          ? // A run the server reports failed stopped here; it is not paused.
            failed
            ? "Didn’t finish"
            : "Paused"
          : ["queued", "pending"].includes(row?.state ?? "")
            ? "Queued"
            : "";
  // The sign and the ink already say it to the eye.
  const quiet = ["In progress", "Done", "Queued"].includes(said);
  return (
    <small>
      {quiet ? <span className="visually-hidden">{said}</span> : said}
    </small>
  );
}
