"use client";

import { useEffect, useRef, useState, type SyntheticEvent } from "react";
import Link from "next/link";
import {
  AudioLines,
  ArrowRight,
  Check,
  ChevronDown,
  FileText,
  LoaderCircle,
  Printer,
  Upload,
  X,
} from "lucide-react";
import { BrandMark } from "@ac/ui";
import { RecordingMeasurements } from "./recording-measurements";
import { ReportExplorer } from "./report-explorer";
import { REPORT_NAVIGATION_COPY } from "./report-navigation-copy";
import { DipakOverview } from "./dipak-overview";
import { FindingEvidence } from "./finding-evidence";
import {
  ClipPlayIcon,
  ClipPlayState,
  SourceWaveformProvider,
  clipPressAction,
  type ClipRange,
} from "./source-waveform";
import { ReportFactors } from "./report-factors";
import { ReportTranscript } from "./report-transcript";
import {
  formatClipRange,
  isPlayableRange,
  spokenClipRange,
} from "./lightbox/time";
import { REPORT_SECTION_COPY } from "./report-section-copy";
import { AccountNavigation } from "./account-navigation";
import { useTheme } from "./lightbox/theme-provider";
import { acquisition, parseEntry, parsePolicy } from "./acquisition-client";
import {
  parseProcessingPlan,
  type ProcessingPlan,
} from "./processing-plan-contract";
export {
  parseProcessingPlan,
  type ProcessingPlan,
} from "./processing-plan-contract";
import {
  parseJobResponse,
  parseJobStatus,
  parseSavedRecordings,
  parseTranscript,
  ReportContractError,
  encodeConversationId,
  type SavedRecording,
  type Transcript,
  type Finding,
  type Job,
} from "./report-contract";
import {
  revalidateContextualSourcePlayback,
  type ContextualSourcePlayback,
} from "./source-playback-context";

import { Brain4Analysis } from "./xray-report/brain4-view";
import { ratingNote } from "./xray-report/model";
import { CoachPending } from "./xray-report/overview";

type Quote = {
  id: string;
  recording_id: string;
  source_revision: string;
  recipe_revision: string;
  cost_label: string;
  privacy_summary: string;
  providers: string[];
  expires_at: string;
  quote_fingerprint: string;
  privacy_revision: string;
  output_kind?: "measurements" | "report";
};

const time = (ms: number) =>
  `${Math.floor(ms / 60000)
    .toString()
    .padStart(2, "0")}:${Math.floor((ms / 1000) % 60)
    .toString()
    .padStart(2, "0")}`;

// Shared interval presentation: never an equal-endpoint "11:33–11:33".
const evidenceTime = formatClipRange;
type Workspace = {
  intake_enabled: boolean;
  authenticated: boolean;
  sign_in_url: string | null;
  message: string;
};

const LOCAL_MEASUREMENT_RECIPES = new Set([
  "audioatlas-48000-v1",
  "audioatlas-16000-v1",
]);

type EvidenceMoment = Finding["evidence"][number] & {
  findingTitle: string;
  key: string;
};

const DISPLAY_COPY = {
  uploadStep: "Upload your call",
  analyzeStep: "Analyze",
  reportStep: "Read your report",
  sourceMomentsHeading: "Moments from your call",
  sourceMomentsIntro: "Listen to the moments behind each finding.",
  playMoment: "Play source moment",
  printReport: "Print / save PDF",
  playbackUnavailable:
    "This moment is linked, but source playback is unavailable. Verify the authorized recording to listen.",
  playbackBlocked:
    "Playback was blocked. Press play in the audio controls to continue from this moment.",
  playingMoment: "Playing source moment",
};

function evidenceMoments(report: Job["report"]): EvidenceMoment[] {
  if (!report) return [];
  const seen = new Set<string>();
  const moments: EvidenceMoment[] = [];
  const groups: Array<[string, Finding[]]> = [
    ["strength", report.strengths],
    ["missed", report.missed_opportunities],
    ["improvement", report.improvements],
    ["objection", report.objection_analysis],
    ["closing", report.closing_analysis],
  ];
  for (const [, findings] of groups) {
    for (const finding of findings) {
      for (const evidence of finding.evidence) {
        const key = `${evidence.segment_id}:${evidence.start_ms}:${evidence.end_ms}`;
        if (seen.has(key)) continue;
        seen.add(key);
        moments.push({ ...evidence, findingTitle: finding.title, key });
      }
    }
  }
  return moments.sort((a, b) => a.start_ms - b.start_ms);
}

function processingStageLabel(stage: string | null): string {
  switch (stage) {
    case "C1":
      return "Measuring the recording";
    case "C2":
      return "Transcribing the call";
    case "C3":
      return "Aligning transcript evidence";
    case "C4":
      return "Extracting conversation facts";
    case "C5":
      return "Preparing the coaching draft";
    case "C6":
      return "Saving the report";
    default:
      return "Preparing the approved analysis";
  }
}

function processingPlanMessage(plan: ProcessingPlan): string {
  if (plan.state === "held" && plan.failure_code === "account_profile_required")
    return "Processing is paused until your AC contact profile is complete. Your approved plan and completed work are saved; no new analysis has been started.";
  if (plan.state === "held")
    return "Processing is paused. Saved results remain available; review the approval before continuing.";
  if (plan.state === "cancelled")
    return "This analysis was cancelled. Your recording remains private.";
  if (plan.state === "completed" && !plan.report_ready)
    return "Analysis finished without a saved report. No report is shown.";
  if (plan.report_ready)
    return "The report is saved. We are loading its verified transcript.";
  return `${processingStageLabel(plan.current_stage)}. The server will continue through the approved stages.`;
}

function recordingDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.valueOf())
    ? "Saved call"
    : new Intl.DateTimeFormat(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      }).format(date);
}

function recordingTitle(recording: SavedRecording): string {
  return `Sales call · ${recordingDate(recording.created_at)}`;
}

function recordingStatus(recording: SavedRecording): string {
  if (recording.has_report || recording.latest_run?.has_report)
    return "Report ready";
  if (recording.latest_run?.state === "completed")
    return "Analysis ready · report unavailable";
  if (recording.latest_run?.state === "failed") return "Analysis failed";
  if (recording.latest_run?.state === "cancelled") return "Analysis cancelled";
  if (recording.latest_run) return "Analysis pending";
  return "Ready to play";
}

async function readTranscript(
  recordingId: string,
  sourceSha256: string,
  signal?: AbortSignal,
): Promise<Transcript> {
  const safeRecordingId = encodeConversationId(recordingId, "recording_id");
  const response = await api<unknown>(
    `/recordings/${safeRecordingId}/transcript`,
    { signal },
  );
  return parseTranscript(response, sourceSha256);
}

type ReportStatus = {
  payload: unknown;
  job: Job;
  hasReport: boolean;
};

async function readReportStatus(
  recordingId: string,
  runId: string,
  signal?: AbortSignal,
): Promise<ReportStatus> {
  encodeConversationId(recordingId, "recording_id");
  const safeRunId = encodeConversationId(runId, "run_id");
  const response = await api<unknown>(`/runs/${safeRunId}/report`, { signal });
  const job = parseJobStatus(response, {
    runId,
    recordingId,
  });
  const hasReport =
    typeof response === "object" &&
    response !== null &&
    !Array.isArray(response) &&
    "report" in response &&
    response.report !== undefined &&
    response.report !== null;
  return { payload: response, job, hasReport };
}

class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/v1/conversation${path}`, {
    credentials: "same-origin",
    cache: "no-store",
    ...init,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok)
    throw new ApiError(
      response.status,
      typeof data.detail === "string"
        ? data.detail
        : "The request could not be completed. Please try again.",
    );
  return data as T;
}

async function readProcessingPlan(
  recordingId: string,
  signal?: AbortSignal,
): Promise<ProcessingPlan | null> {
  const safeRecordingId = encodeConversationId(recordingId, "recording_id");
  try {
    const response = await api<unknown>(`/recordings/${safeRecordingId}/plan`, {
      signal,
    });
    return parseProcessingPlan(response, recordingId);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

export type CallStudioVariant = "standalone" | "embedded";

export type CallStudioProps = {
  homeHref?: string;
  /** Existing LMS callers identify their embedded mount with the /home return path. */
  variant?: CallStudioVariant;
};

export function CallStudio({ homeHref = "/", variant }: CallStudioProps) {
  const resolvedVariant =
    variant ?? (homeHref === "/" ? "standalone" : "embedded");
  const embedded = resolvedVariant === "embedded";
  // Inherit the released document theme like AcquisitionStudio; without the
  // provider (LMS embed) everything stays light.
  const resolvedTheme = useTheme()?.resolved ?? "light";
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [duration, setDuration] = useState(0);
  const [previewUnavailable, setPreviewUnavailable] = useState(false);
  const [measuredUpload, setMeasuredUpload] = useState<
    "checking" | "available" | "unavailable"
  >("checking");
  const [quote, setQuote] = useState<Quote | null>(null);
  const [plan, setPlan] = useState<ProcessingPlan | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [sourceSha256, setSourceSha256] = useState<string | null>(null);
  const [activeRecording, setActiveRecording] = useState<SavedRecording | null>(
    null,
  );
  const [activeTranscript, setActiveTranscript] = useState<Transcript | null>(
    null,
  );
  const [recordingDurations, setRecordingDurations] = useState<
    Record<string, number>
  >({});
  const [recordings, setRecordings] = useState<SavedRecording[]>([]);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState("");
  const [historyAttempt, setHistoryAttempt] = useState(0);
  const [reportBlocked, setReportBlocked] = useState(false);
  const [consent, setConsent] = useState(false);
  const [planConsent, setPlanConsent] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [selectedMomentKey, setSelectedMomentKey] = useState<string | null>(
    null,
  );
  const [momentStatus, setMomentStatus] = useState("");
  // The clip this studio started on its one player; shared Listen controls read it.
  const [activeRange, setActiveRange] = useState<ClipRange | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const momentEndMs = useRef<number | null>(null);
  const programmaticSeekTargetMs = useRef<number | null>(null);
  const attempt = useRef(0);
  const requestKey = useRef("");
  const planRequestKey = useRef("");
  const copy = DISPLAY_COPY;
  const sections = REPORT_SECTION_COPY.en;
  const navigation = REPORT_NAVIGATION_COPY.en;
  const Main: "div" | "main" = embedded ? "div" : "main";

  useEffect(() => {
    const controller = new AbortController();
    api<Workspace>("/workspace", { signal: controller.signal })
      .then(setWorkspace)
      .catch(() => {
        if (!controller.signal.aborted)
          setWorkspace({
            intake_enabled: false,
            authenticated: false,
            sign_in_url: null,
            message:
              "The analysis service is being connected. You can select and play your call below; it has not been uploaded.",
          });
      });
    return () => controller.abort();
  }, []);
  useEffect(() => {
    if (!previewUnavailable || !file) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const entry = parseEntry(
          await acquisition("/entry", { signal: controller.signal }),
        );
        const policy = entry.enabled
          ? parsePolicy(
              await acquisition("/upload-policy", {
                signal: controller.signal,
              }),
            )
          : null;
        if (!controller.signal.aborted)
          setMeasuredUpload(
            policy && file.size <= policy.maximum_file_bytes
              ? "available"
              : "unavailable",
          );
      } catch {
        if (!controller.signal.aborted) setMeasuredUpload("unavailable");
      }
    })();
    return () => controller.abort();
  }, [previewUnavailable, file]);
  useEffect(() => {
    if (!file || duration || previewUnavailable || quote || job) return;
    const timer = window.setTimeout(() => setPreviewUnavailable(true), 8_000);
    return () => window.clearTimeout(timer);
  }, [file, duration, previewUnavailable, quote, job]);
  useEffect(() => {
    if (!workspace?.authenticated) return;
    const controller = new AbortController();
    api<unknown>("/recordings", { signal: controller.signal })
      .then((response) => {
        const parsed = parseSavedRecordings(response);
        if (!controller.signal.aborted) setRecordings(parsed.recordings);
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setHistoryError("Saved calls could not be loaded. Try again.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setHistoryLoading(false);
      });
    return () => controller.abort();
  }, [historyAttempt, workspace?.authenticated]);
  function refreshHistory() {
    setHistoryLoading(true);
    setHistoryError("");
    setHistoryAttempt((value) => value + 1);
  }
  useEffect(
    () => () => {
      if (audioUrl?.startsWith("blob:")) URL.revokeObjectURL(audioUrl);
    },
    [audioUrl],
  );
  const activeRecordingId =
    activeRecording?.id ?? plan?.recording_id ?? quote?.recording_id ?? null;
  const activeJobId = job?.id ?? null;
  const shouldPollJob = Boolean(
    job &&
      !job.report &&
      !job.executionHold &&
      !reportBlocked &&
      !["failed", "cancelled", "completed"].includes(job.state),
  );
  useEffect(() => {
    if (!shouldPollJob || !activeRecordingId || !sourceSha256 || !activeJobId)
      return;
    const controller = new AbortController();
    const current = attempt.current;
    const maxTransientRetries = 5;
    const maxDelayMs = 15_000;
    let delayMs = 2_500;
    let transientRetries = 0;
    let timer: number | undefined;
    const poll = () => {
      timer = window.setTimeout(async () => {
        if (controller.signal.aborted || current !== attempt.current) return;
        try {
          const status = await readReportStatus(
            activeRecordingId,
            activeJobId,
            controller.signal,
          );
          if (controller.signal.aborted || current !== attempt.current) return;
          if (status.hasReport) {
            const transcript = await readTranscript(
              activeRecordingId,
              sourceSha256,
              controller.signal,
            );
            if (controller.signal.aborted || current !== attempt.current)
              return;
            const verified = parseJobResponse(status.payload, {
              sourceSha256,
              durationMs: transcript.duration_ms,
              transcript,
            });
            setActiveTranscript(transcript);
            setRecordingDurations((previous) => ({
              ...previous,
              [activeRecordingId]: transcript.duration_ms,
            }));
            setJob(verified);
            setError("");
            return;
          }
          setJob(status.job);
          if (status.job.state === "completed") {
            setError("");
            if (activeRecordingId && !plan)
              void requestProcessingPlan(activeRecordingId, current);
            return;
          }
          if (["failed", "cancelled"].includes(status.job.state)) {
            setError(
              status.job.message || "The report could not be completed.",
            );
            return;
          }
          transientRetries = 0;
          delayMs = Math.min(delayMs * 2, maxDelayMs);
          setError("");
          poll();
        } catch (e) {
          if (controller.signal.aborted || current !== attempt.current) return;
          if (e instanceof ReportContractError) {
            setReportBlocked(true);
            setError(
              "The report could not be verified against the recording, so it was not shown.",
            );
            return;
          }
          transientRetries += 1;
          setError(
            e instanceof Error ? e.message : "Could not refresh the report.",
          );
          if (transientRetries > maxTransientRetries) return;
          delayMs = Math.min(delayMs * 2, maxDelayMs);
          poll();
        }
      }, delayMs);
    };
    poll();
    return () => {
      controller.abort();
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [activeJobId, activeRecordingId, plan, shouldPollJob, sourceSha256]);

  const shouldPollPlan = Boolean(
    plan &&
      plan.accepted &&
      !reportBlocked &&
      ((plan.state === "active" && !plan.report_ready) ||
        (plan.report_ready && plan.report_run_id && !job?.report)),
  );
  const planId = plan?.id ?? null;
  useEffect(() => {
    if (!shouldPollPlan || !activeRecordingId || !planId) return;
    const controller = new AbortController();
    const current = attempt.current;
    let timer: number | undefined;
    const poll = () => {
      timer = window.setTimeout(async () => {
        if (controller.signal.aborted || current !== attempt.current) return;
        try {
          const next = await readProcessingPlan(
            activeRecordingId,
            controller.signal,
          );
          if (!next)
            throw new Error("The approved processing plan is unavailable.");
          if (controller.signal.aborted || current !== attempt.current) return;
          if (next.report_ready && next.report_run_id) {
            const status = await readReportStatus(
              next.recording_id,
              next.report_run_id,
              controller.signal,
            );
            if (controller.signal.aborted || current !== attempt.current)
              return;
            if (status.hasReport) {
              const transcript = await readTranscript(
                next.recording_id,
                sourceSha256 ?? "",
                controller.signal,
              );
              if (controller.signal.aborted || current !== attempt.current)
                return;
              const verified = parseJobResponse(status.payload, {
                sourceSha256: sourceSha256 ?? "",
                durationMs: transcript.duration_ms,
                transcript,
              });
              setActiveTranscript(transcript);
              setRecordingDurations((previous) => ({
                ...previous,
                [next.recording_id]: transcript.duration_ms,
              }));
              setDuration(transcript.duration_ms);
              setPlan(next);
              setJob(verified);
              setError("");
              return;
            }
            setError("The report is ready but has not become readable yet.");
            setPlan(next);
            return;
          }
          if (next.state === "held" || next.state === "cancelled") {
            setPlan(next);
            setError(processingPlanMessage(next));
            return;
          }
          if (next.state === "completed") {
            setPlan(next);
            setError(processingPlanMessage(next));
            return;
          }
          setPlan(next);
          setError("");
          poll();
        } catch (e) {
          if (controller.signal.aborted || current !== attempt.current) return;
          if (e instanceof ReportContractError) {
            setReportBlocked(true);
            setError(
              "The approved processing plan could not be verified, so no report is shown.",
            );
            return;
          }
          setError(
            e instanceof Error
              ? e.message
              : "Could not refresh the approved processing plan.",
          );
        }
      }, 2_500);
    };
    poll();
    return () => {
      controller.abort();
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [
    activeRecordingId,
    job?.report,
    planId,
    plan?.accepted,
    plan?.state,
    plan?.report_ready,
    plan?.report_run_id,
    reportBlocked,
    shouldPollPlan,
    sourceSha256,
  ]);

  function clearAudioPlayback() {
    momentEndMs.current = null;
    programmaticSeekTargetMs.current = null;
    setActiveRange(null);
    try {
      audio.current?.pause();
    } catch {
      // A media element can be unavailable while React replaces the preview.
    }
    setAudioUrl(null);
  }

  function selectFile(next?: File) {
    if (!next) return;
    if (
      next.size === 0 ||
      next.size > 100_000_000 ||
      !/\.(mp3|mpeg|wav|m4a|m4b|mp4|mov|ogg|flac|amr|awb|aac|3gp|3ga|webm|opus|mkv|mka|aiff|aif|aifc|wma|asf|wmv|caf)$/i.test(
        next.name,
      )
    ) {
      setError("Choose an audio or video recording up to 100 MB.");
      return;
    }
    ++attempt.current;
    clearAudioPlayback();
    setBusy("");
    setFile(next);
    setActiveRecording(null);
    setActiveTranscript(null);
    setAudioUrl(URL.createObjectURL(next));
    setDuration(0);
    setPreviewUnavailable(false);
    setMeasuredUpload("checking");
    setQuote(null);
    setPlan(null);
    setJob(null);
    setSourceSha256(null);
    setReportBlocked(false);
    setConsent(false);
    setPlanConsent(false);
    setSelectedMomentKey(null);
    setMomentStatus("");
    setError("");
    requestKey.current = crypto.randomUUID();
    planRequestKey.current = "";
    if (input.current) input.current.value = "";
  }

  async function requestProcessingPlan(
    recordingId: string,
    current: number,
    fresh = false,
  ) {
    if (current !== attempt.current) return;
    const key = fresh
      ? `${requestKey.current}:plan:${crypto.randomUUID()}`
      : planRequestKey.current || `${requestKey.current}:plan`;
    planRequestKey.current = key;
    setBusy("Preparing your approved report plan…");
    setError("");
    try {
      const safeRecordingId = encodeConversationId(recordingId, "recording_id");
      const response = await api<unknown>(
        `/recordings/${safeRecordingId}/plan/quote`,
        {
          method: "POST",
          headers: { "Idempotency-Key": key },
        },
      );
      const next = parseProcessingPlan(response, recordingId);
      if (current !== attempt.current) return;
      setPlan(next);
      setPlanConsent(false);
      setJob(null);
    } catch (e) {
      if (current === attempt.current)
        setError(
          e instanceof Error
            ? e.message
            : "We could not prepare the approved report plan.",
        );
    } finally {
      if (current === attempt.current) setBusy("");
    }
  }

  async function acceptProcessingPlan() {
    if (!plan || !planConsent || busy) return;
    const current = attempt.current;
    setBusy("Starting your approved report…");
    setError("");
    try {
      const safeRecordingId = encodeConversationId(
        plan.recording_id,
        "recording_id",
      );
      const planKey = planRequestKey.current || `${requestKey.current}:plan`;
      planRequestKey.current = planKey;
      const response = await api<unknown>(
        `/recordings/${safeRecordingId}/plan`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": `${planKey}:accept`,
          },
          body: JSON.stringify({
            plan_id: plan.id,
            plan_fingerprint: plan.plan_fingerprint,
            privacy_revision: plan.privacy_revision,
            accepted: true,
          }),
        },
      );
      const next = parseProcessingPlan(response, plan.recording_id);
      if (current !== attempt.current) return;
      // Keep the server's state and current stage; acceptance is never inferred
      // from the click alone.
      setPlan(next);
      setPlanConsent(false);
      setHistoryAttempt((value) => value + 1);
    } catch (e) {
      if (current === attempt.current)
        setError(
          e instanceof Error
            ? e.message
            : "The approved report could not be started.",
        );
    } finally {
      if (current === attempt.current) setBusy("");
    }
  }

  async function requestFreshProcessingPlan() {
    if (!plan || busy) return;
    const current = ++attempt.current;
    setPlan(null);
    setJob(null);
    setPlanConsent(false);
    await requestProcessingPlan(plan.recording_id, current, true);
  }

  async function openSavedRecording(recording: SavedRecording) {
    if (busy) return;
    const current = ++attempt.current;
    clearAudioPlayback();
    setBusy("Opening saved call…");
    setError("");
    setReportBlocked(false);
    setFile(null);
    setQuote(null);
    setPlan(null);
    setJob(null);
    setConsent(false);
    setActiveRecording(recording);
    setActiveTranscript(null);
    setSourceSha256(recording.source_sha256);
    setDuration(0);
    setPlanConsent(false);
    setSelectedMomentKey(null);
    setMomentStatus("");
    requestKey.current = crypto.randomUUID();
    planRequestKey.current = "";
    try {
      const safeRecordingId = encodeConversationId(
        recording.id,
        "recording_id",
      );
      if (current !== attempt.current) return;
      setAudioUrl(`/v1/conversation/recordings/${safeRecordingId}/source`);
      const run = recording.latest_run;
      if (!run) {
        setError("This saved call has no analysis run yet.");
        return;
      }
      const savedPlan = await readProcessingPlan(recording.id);
      if (current !== attempt.current) return;
      if (savedPlan) {
        setPlan(savedPlan);
        setJob(null);
        return;
      }
      const hasSavedReport = recording.has_report || run.has_report;
      setJob({
        id: run.id,
        state: run.state,
        message: hasSavedReport
          ? "Opening the saved report…"
          : "This saved call has an analysis run, but its report is not ready yet.",
      });
      if (!hasSavedReport) {
        if (
          LOCAL_MEASUREMENT_RECIPES.has(run.recipe_revision) &&
          run.state === "completed"
        ) {
          await requestProcessingPlan(recording.id, current);
        }
        return;
      }
      const status = await readReportStatus(recording.id, run.id);
      if (current !== attempt.current) return;
      if (!status.hasReport) {
        setJob(status.job);
        return;
      }
      const transcript = await readTranscript(
        recording.id,
        recording.source_sha256,
      );
      if (current !== attempt.current) return;
      const parsed = parseJobResponse(status.payload, {
        sourceSha256: recording.source_sha256,
        durationMs: transcript.duration_ms,
        transcript,
      });
      setActiveTranscript(transcript);
      setRecordingDurations((previous) => ({
        ...previous,
        [recording.id]: transcript.duration_ms,
      }));
      setDuration(transcript.duration_ms);
      setJob(parsed);
    } catch (error) {
      if (current !== attempt.current) return;
      if (error instanceof ReportContractError) {
        setReportBlocked(true);
        setError(
          "The saved call could not be verified against its transcript, so its report was not shown.",
        );
      } else {
        setError(
          error instanceof Error
            ? error.message
            : "The saved call could not be opened.",
        );
      }
    } finally {
      if (current === attempt.current) setBusy("");
    }
  }
  async function prepare() {
    if (
      !file ||
      busy ||
      previewUnavailable ||
      !Number.isFinite(duration) ||
      duration <= 0
    )
      return;
    const current = attempt.current;
    setBusy("Preparing your call…");
    setError("");
    try {
      const digest = await crypto.subtle.digest(
        "SHA-256",
        await file.arrayBuffer(),
      );
      const sha = Array.from(new Uint8Array(digest), (v) =>
        v.toString(16).padStart(2, "0"),
      ).join("");
      const prepared = await api<Quote>("/intake/quote", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": requestKey.current,
        },
        body: JSON.stringify({
          source_sha256: sha,
          source_bytes: file.size,
          content_type:
            (
              {
                wav: "audio/wav",
                m4a: "audio/mp4",
                m4b: "audio/mp4",
                mp4: "video/mp4",
                mov: "video/quicktime",
                "3gp": "video/3gpp",
                mkv: "video/x-matroska",
                mka: "video/x-matroska",
                aiff: "audio/aiff",
                aif: "audio/aiff",
                aifc: "audio/aiff",
                wma: "audio/x-ms-wma",
                asf: "video/x-ms-asf",
                wmv: "video/x-ms-asf",
                caf: "audio/x-caf",
                ogg: "audio/ogg",
                flac: "audio/flac",
                amr: "audio/amr",
                awb: "audio/amr-wb",
                aac: "audio/aac",
                "3ga": "audio/3gpp",
                webm: "audio/webm",
                opus: "audio/ogg",
              } as Record<string, string>
            )[file.name.split(".").pop()?.toLowerCase() ?? ""] ?? "audio/mpeg",
          duration_ms: Math.ceil(duration),
          purpose: "internal_analysis",
        }),
      });
      if (current === attempt.current) {
        setSourceSha256(sha);
        setQuote(prepared);
        setActiveRecording(null);
        setActiveTranscript(null);
      }
    } catch (e) {
      if (current === attempt.current)
        setError(
          e instanceof Error ? e.message : "We could not prepare this call.",
        );
    } finally {
      if (current === attempt.current) setBusy("");
    }
  }
  async function analyze() {
    if (!file || !quote || !consent || busy) return;
    const current = attempt.current;
    setBusy("Uploading your call…");
    setError("");
    try {
      const safeQuoteId = encodeConversationId(quote.id, "quote_id");
      const safeRecordingId = encodeConversationId(
        quote.recording_id,
        "recording_id",
      );
      await api(`/quotes/${safeQuoteId}/approve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          quote_fingerprint: quote.quote_fingerprint,
          privacy_revision: quote.privacy_revision,
          accepted: true,
        }),
      });
      if (current !== attempt.current) return;
      await api(`/recordings/${safeRecordingId}/source`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/octet-stream",
          "X-Analysis-Quote": quote.id,
        },
        body: file,
      });
      if (current !== attempt.current) return;
      setBusy("Starting your report…");
      const next = await api<unknown>("/runs", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": `${requestKey.current}:run`,
        },
        body: JSON.stringify({
          recording_id: quote.recording_id,
          source_revision: quote.source_revision,
          quote_id: quote.id,
          recipe_revision: quote.recipe_revision,
        }),
      });
      if (current === attempt.current) {
        setJob(
          parseJobResponse(next, {
            sourceSha256: sourceSha256 ?? "",
            durationMs: Math.ceil(duration),
          }),
        );
        setHistoryAttempt((value) => value + 1);
      }
    } catch (e) {
      if (current === attempt.current)
        setError(
          e instanceof Error ? e.message : "The call could not be analyzed.",
        );
    } finally {
      if (current === attempt.current) setBusy("");
    }
  }
  const report = job?.report;
  const reportMoments = evidenceMoments(report);
  const durationLabel = activeTranscript
    ? time(activeTranscript.duration_ms)
    : duration
      ? time(duration)
      : "Not available";
  function seekToMoment(
    moment: Pick<EvidenceMoment, "key" | "start_ms" | "end_ms">,
    statusLabel = copy.playingMoment,
  ) {
    // An invalid or empty interval is readable but never playable.
    if (!isPlayableRange(moment.start_ms, moment.end_ms)) {
      setMomentStatus(copy.playbackUnavailable);
      return;
    }
    setSelectedMomentKey(moment.key);
    const player = audio.current;
    if (!player || !player.isConnected) {
      setMomentStatus(copy.playbackUnavailable);
      return;
    }
    setActiveRange({ start_ms: moment.start_ms, end_ms: moment.end_ms });
    try {
      momentEndMs.current = moment.end_ms;
      programmaticSeekTargetMs.current = moment.start_ms;
      player.currentTime = moment.start_ms / 1000;
      const playback = player.play();
      if (!playback || typeof playback.then !== "function") {
        momentEndMs.current = null;
        programmaticSeekTargetMs.current = null;
        setMomentStatus(copy.playbackBlocked);
        return;
      }
      void playback
        .then(() =>
          setMomentStatus(`${statusLabel} · ${time(moment.start_ms)}.`),
        )
        .catch(() => {
          momentEndMs.current = null;
          programmaticSeekTargetMs.current = null;
          setMomentStatus(copy.playbackBlocked);
        });
    } catch {
      momentEndMs.current = null;
      programmaticSeekTargetMs.current = null;
      setMomentStatus(copy.playbackUnavailable);
    }
  }
  /**
   * A visible Listen control: pause the clip it started, resume it in place,
   * or start it. Transcript rows keep calling seekToMoment directly.
   */
  function pressClip(
    moment: Pick<EvidenceMoment, "key" | "start_ms" | "end_ms">,
    statusLabel = copy.playingMoment,
  ) {
    const player = audio.current;
    if (player?.isConnected) {
      const nowMs = player.currentTime * 1000;
      const action = clipPressAction(moment, {
        paused: player.paused,
        currentTimeMs: nowMs,
        activeRange,
      });
      if (action === "pause") {
        player.pause();
        setMomentStatus(`Paused · ${time(nowMs)}.`);
        return;
      }
      if (action === "resume") {
        momentEndMs.current = moment.end_ms;
        const playback = player.play();
        if (playback && typeof playback.then === "function")
          void playback.catch(() => setMomentStatus(copy.playbackBlocked));
        return;
      }
    }
    seekToMoment(moment, statusLabel);
  }
  function playWithContext(selection: ContextualSourcePlayback, title: string) {
    const report = job?.report;
    const transcript = activeTranscript;
    if (!report || !transcript) {
      setMomentStatus(copy.playbackUnavailable);
      return;
    }
    const verified = revalidateContextualSourcePlayback(
      selection,
      report,
      transcript,
    );
    if (!verified) {
      setMomentStatus(
        "Transcript context no longer matches this saved report. Use its saved evidence instead.",
      );
      return;
    }
    pressClip(
      {
        key: `context:${verified.evidence.segment_id}:${verified.playback_range.start_ms}:${verified.playback_range.end_ms}`,
        ...verified.playback_range,
      },
      `Playing with context · ${title}`,
    );
  }
  function allowFullCallSeek(event: SyntheticEvent<HTMLAudioElement>) {
    const player = event.currentTarget;
    if (audio.current !== player) return;
    const expectedMs = programmaticSeekTargetMs.current;
    if (
      expectedMs !== null &&
      Math.abs(player.currentTime * 1000 - expectedMs) <= 40
    ) {
      programmaticSeekTargetMs.current = null;
      return;
    }
    programmaticSeekTargetMs.current = null;
    // Nothing owns the player: an ordinary full-recording seek.
    if (momentEndMs.current === null && activeRange === null) return;
    // A manual seek in the player is the full-recording escape, also after a
    // clip has completed: no clip owns the playback any more.
    momentEndMs.current = null;
    setSelectedMomentKey(null);
    setActiveRange(null);
    setMomentStatus("");
  }
  function stopAtMomentEnd(event: SyntheticEvent<HTMLAudioElement>) {
    const endMs = momentEndMs.current;
    const player = event.currentTarget;
    if (
      endMs === null ||
      audio.current !== player ||
      player.currentTime * 1000 < endMs
    )
      return;
    momentEndMs.current = null;
    // This final seek is the studio's own; it must not read as a manual escape.
    programmaticSeekTargetMs.current = endMs;
    try {
      player.currentTime = endMs / 1000;
    } catch {
      // Pause at the best available media position if the browser rejects a final seek.
    }
    player.pause();
    setMomentStatus("");
  }
  function restart() {
    ++attempt.current;
    clearAudioPlayback();
    setFile(null);
    setActiveRecording(null);
    setActiveTranscript(null);
    setQuote(null);
    setPlan(null);
    setJob(null);
    setSourceSha256(null);
    setReportBlocked(false);
    setDuration(0);
    setPreviewUnavailable(false);
    setMeasuredUpload("checking");
    setError("");
    setBusy("");
    setConsent(false);
    setPlanConsent(false);
    setSelectedMomentKey(null);
    setMomentStatus("");
    planRequestKey.current = "";
  }

  function renderFindings(title: string, rows: Finding[]) {
    return (
      <section key={title} className="studio-legacy-findings">
        <h2 lang="en">{title}</h2>
        {rows.length ? (
          rows.map((finding, i) => (
            <article key={i}>
              <h3>{finding.title}</h3>
              <p>{finding.explanation}</p>
              <FindingEvidence count={finding.evidence.length}>
                {finding.evidence.map((e, j) => (
                  <blockquote key={j}>
                    <ClipPlayState startMs={e.start_ms} endMs={e.end_ms}>
                      {(playing) => (
                        <button
                          data-sx-feature="report_studio_press_clip"
                          className={`text-button evidence-time-button${selectedMomentKey === `${e.segment_id}:${e.start_ms}:${e.end_ms}` ? " selected" : ""}`}
                          type="button"
                          aria-label={`${playing ? "Pause" : copy.playMoment}, ${spokenClipRange(e.start_ms, e.end_ms)}: ${e.quote}`}
                          data-clip-playing={playing || undefined}
                          onClick={() =>
                            pressClip({
                              start_ms: e.start_ms,
                              end_ms: e.end_ms,
                              key: `${e.segment_id}:${e.start_ms}:${e.end_ms}`,
                            })
                          }
                        >
                          <ClipPlayIcon playing={playing} size={12} />
                          {evidenceTime(e.start_ms, e.end_ms)}
                        </button>
                      )}
                    </ClipPlayState>{" "}
                    “{e.quote}”
                  </blockquote>
                ))}
              </FindingEvidence>
            </article>
          ))
        ) : (
          <p lang="en">{sections.empty}</p>
        )}
      </section>
    );
  }
  return (
    <div
      className={`xray-app simple-app${embedded ? " embedded-studio" : ""}`}
      data-theme={resolvedTheme}
      data-variant={resolvedVariant}
    >
      {!embedded && (
        <header className="studio-header">
          <Link
            data-sx-feature="report_studio_sales_xray_home"
            href={homeHref}
            aria-label="Sales Xray home"
          >
            <span className="studio-mark">
              <BrandMark />
            </span>
            <span>
              Dipak’s <strong>Sales X-Ray</strong>
              <small>AUTHORITY CLOSERS</small>
            </span>
          </Link>
          <AccountNavigation />
        </header>
      )}
      <Main id="main" className="studio-main">
        <nav className="studio-steps" aria-label="Analysis steps" lang="en">
          {[copy.uploadStep, copy.analyzeStep, copy.reportStep].map(
            (label, i) => (
              <span
                key={label}
                aria-current={
                  (job?.report ? 2 : job || quote ? 1 : 0) === i
                    ? "step"
                    : undefined
                }
              >
                <b>{i + 1}</b>
                {label}
                {i < 2 && <ChevronDown size={15} />}
              </span>
            ),
          )}
        </nav>
        {!job?.report && (
          <div className="studio-intro">
            <p className="eyebrow">YOUR NEXT CALL CAN BE BETTER</p>
            <h1>
              Turn a sales call into
              <br />a clear improvement plan.
            </h1>
            <p>
              Upload a recording. See what worked, where the conversation
              slipped, and what to do differently—using Dipak’s sales
              principles, with the moments from your call.
            </p>
          </div>
        )}
        <div className={`studio-body${job?.report ? " report-active" : ""}`}>
          <section className="panel studio-upload" aria-label="Your call">
            {!file && !activeRecording ? (
              <>
                <span className="studio-upload-icon">
                  <Upload size={30} />
                </span>
                <h2>Start with your sales call</h2>
                <p>
                  Choose a recording from your phone, meeting app or computer.
                </p>
                <label
                  className="primary-button upload-label"
                  htmlFor="call-file"
                >
                  <Upload size={18} /> Choose audio file
                </label>
                <p className="muted">
                  Audio or video recordings · up to 100 MB
                </p>
              </>
            ) : file ? (
              <>
                <div className="studio-file">
                  <span className="studio-upload-icon">
                    <AudioLines size={25} />
                  </span>
                  <div>
                    <h2>{file.name}</h2>
                    <p>
                      {duration
                        ? time(duration)
                        : previewUnavailable
                          ? "Preview unavailable"
                          : "Reading duration…"}{" "}
                      · {(file.size / 1048576).toFixed(1)} MB
                    </p>
                  </div>
                  {!busy && !job && (
                    <button
                      data-sx-feature="report_studio_remove_selected_call"
                      className="icon-button"
                      aria-label="Remove selected call"
                      onClick={restart}
                    >
                      <X size={18} />
                    </button>
                  )}
                </div>
                <audio
                  data-sx-feature="report_studio_audio"
                  ref={audio}
                  src={audioUrl ?? undefined}
                  controls
                  preload="metadata"
                  onLoadedMetadata={() => {
                    const value = audio.current?.duration;
                    if (value && Number.isFinite(value) && value > 0) {
                      setDuration(value * 1000);
                      setPreviewUnavailable(false);
                    } else {
                      setPreviewUnavailable(true);
                    }
                  }}
                  onError={() => {
                    if (!quote && !job) {
                      setDuration(0);
                      setPreviewUnavailable(true);
                      if (!previewUnavailable) setMeasuredUpload("checking");
                    } else {
                      setMomentStatus(copy.playbackUnavailable);
                    }
                  }}
                  onSeeking={allowFullCallSeek}
                  onTimeUpdate={stopAtMomentEnd}
                />
                <p className="small-text">
                  Listen here to check you chose the right recording. Selecting
                  a file does not upload it.
                </p>
              </>
            ) : activeRecording ? (
              <>
                <div className="studio-file saved-recording-file">
                  <span className="studio-upload-icon">
                    <AudioLines size={25} />
                  </span>
                  <div>
                    <h2>{recordingTitle(activeRecording)}</h2>
                    <p>
                      {recordingStatus(activeRecording)} ·{" "}
                      {duration
                        ? time(duration)
                        : "Duration will load with the report"}
                    </p>
                  </div>
                  {!busy && (
                    <button
                      data-sx-feature="report_studio_close_saved_call"
                      className="icon-button"
                      aria-label="Close saved call"
                      onClick={restart}
                    >
                      <X size={18} />
                    </button>
                  )}
                </div>
                <audio
                  data-sx-feature="report_studio_audio"
                  ref={audio}
                  src={audioUrl ?? undefined}
                  controls
                  preload="metadata"
                  onLoadedMetadata={() => {
                    const value = audio.current?.duration;
                    if (value && Number.isFinite(value))
                      setDuration(value * 1000);
                  }}
                  onError={() => setMomentStatus(copy.playbackUnavailable)}
                  onSeeking={allowFullCallSeek}
                  onTimeUpdate={stopAtMomentEnd}
                />
                <p className="small-text">
                  Select a timestamp in the report to replay that part of your
                  call.
                </p>
                <p className="small-text">Speaker labels remain unverified.</p>
              </>
            ) : null}
            <input
              data-sx-feature="report_studio_choose_sales_call_audio"
              ref={input}
              id="call-file"
              className="visually-hidden"
              type="file"
              accept="audio/*,video/*,.mp3,.mpeg,.wav,.m4a,.m4b,.mp4,.mov,.ogg,.flac,.amr,.awb,.aac,.3gp,.3ga,.webm,.opus,.mkv,.mka,.aiff,.aif,.aifc,.wma,.asf,.wmv,.caf"
              aria-label="Choose sales call audio"
              onChange={(e) => selectFile(e.target.files?.[0])}
            />
            {file && !quote && !job && previewUnavailable && (
              <div className="small-text" role="status">
                <p>
                  {measuredUpload === "checking"
                    ? "Your browser can’t preview this recording. Checking private upload…"
                    : measuredUpload === "available"
                      ? "Your browser can’t preview this recording. Choose this file in New analysis; Sales X-Ray will check its length before analysis."
                      : "Your browser can’t preview this recording, and private upload is unavailable here. Choose a WAV or MP3 copy, or try again later."}
                </p>
                {measuredUpload === "available" && (
                  <a
                    data-sx-feature="report_studio_continue_with_private_upload"
                    className="primary-button studio-wide"
                    href={
                      homeHref === "/home"
                        ? "/sales-xray?new=1"
                        : "/analysis/new?new=1"
                    }
                  >
                    <ArrowRight size={17} /> Continue with private upload
                  </a>
                )}
                <button
                  data-sx-feature="report_studio_choose_another_recording"
                  className="secondary-button studio-wide"
                  onClick={() => input.current?.click()}
                >
                  Choose another recording
                </button>
              </div>
            )}
            {file && !quote && !job && !previewUnavailable && (
              <button
                data-sx-feature="report_studio_prepare"
                className="primary-button studio-wide"
                disabled={!!busy || !duration || !workspace?.intake_enabled}
                onClick={() => void prepare()}
              >
                {busy ? (
                  <LoaderCircle className="spin" size={17} />
                ) : (
                  <ArrowRight size={17} />
                )}
                {busy || "Continue to analysis"}
              </button>
            )}
            {quote && !job && !plan && (
              <div className="studio-consent">
                <h3>Ready to upload privately</h3>
                <p>{quote.privacy_summary}</p>
                <label>
                  <input
                    data-sx-feature="report_studio_consent"
                    type="checkbox"
                    checked={consent}
                    onChange={(e) => setConsent(e.target.checked)}
                  />
                  I agree to store this recording in AC’s private workspace and
                  run the local measurement step.
                </label>
                <button
                  data-sx-feature="report_studio_analyze"
                  className="primary-button studio-wide"
                  disabled={!consent || !!busy}
                  onClick={() => void analyze()}
                >
                  {busy ? (
                    <LoaderCircle className="spin" size={17} />
                  ) : (
                    <AudioLines size={17} />
                  )}
                  {busy || "Upload and measure privately"}
                </button>
              </div>
            )}
            {plan && !job?.report && !plan.accepted && (
              <div className="studio-consent">
                <h3>Your approved report plan</h3>
                <p>
                  This one approval covers the bounded report run. AC will
                  continue through the listed stages automatically after you
                  accept this exact plan.
                </p>
                <ul>
                  {plan.stages.map((stage) => (
                    <li key={stage.stage}>
                      <strong>{stage.stage}</strong>: {stage.provider} ·{" "}
                      {stage.model}
                      <br />
                      <span className="small-text">{stage.privacy_notice}</span>
                    </li>
                  ))}
                </ul>
                <label>
                  <input
                    data-sx-feature="report_studio_plan_consent"
                    type="checkbox"
                    checked={planConsent}
                    onChange={(e) => setPlanConsent(e.target.checked)}
                  />
                  {/* Owner 19 Oct: the person never sees a price. */}I approve
                  this processing plan and its privacy terms.
                </label>
                <button
                  data-sx-feature="report_studio_accept_processing_plan"
                  className="primary-button studio-wide"
                  disabled={!planConsent || !!busy}
                  onClick={() => void acceptProcessingPlan()}
                >
                  {busy ? (
                    <LoaderCircle className="spin" size={17} />
                  ) : (
                    <AudioLines size={17} />
                  )}
                  {busy || "Start approved report"}
                </button>
              </div>
            )}
            {job && !job.report && !plan && (
              <div className="studio-progress" role="status">
                {reportBlocked || job.executionHold ? (
                  <X size={24} />
                ) : job.state === "completed" ? (
                  <Check size={24} />
                ) : (
                  <LoaderCircle
                    className={
                      ["failed", "cancelled"].includes(job.state) ? "" : "spin"
                    }
                    size={24}
                  />
                )}
                <h3>
                  {reportBlocked
                    ? "The report could not be verified"
                    : job.executionHold
                      ? "Complete your account profile to continue"
                      : job.state === "completed"
                        ? "Local audio analysis is ready"
                        : job.state === "failed"
                          ? "The report needs attention"
                          : "Your call is being processed"}
                </h3>
                <p>
                  {reportBlocked
                    ? "No report is shown until it matches this recording."
                    : job.executionHold
                      ? "Processing is paused until your AC contact profile is complete. No further analysis is running."
                      : job.message ||
                        "The server has accepted your call. This page will show the report when it is ready."}
                </p>
                <p className="small-text">
                  {reportBlocked
                    ? "You can retry with a fresh analysis after checking the selected file."
                    : "We keep completed work so a retry does not need to transcribe your call again."}
                </p>
                {(reportBlocked ||
                  ["failed", "cancelled", "completed"].includes(job.state)) && (
                  <button
                    data-sx-feature="report_studio_choose_a_call_to"
                    className="secondary-button studio-recovery-button"
                    type="button"
                    onClick={restart}
                  >
                    Choose a call to retry
                    <ArrowRight size={16} />
                  </button>
                )}
              </div>
            )}
            {plan && !job?.report && plan.accepted && (
              <div className="studio-progress" role="status">
                {reportBlocked ||
                plan.state === "held" ||
                plan.state === "cancelled" ? (
                  <X size={24} />
                ) : plan.report_ready ? (
                  <Check size={24} />
                ) : plan.state === "completed" ? (
                  <X size={24} />
                ) : (
                  <LoaderCircle className="spin" size={24} />
                )}
                <h3>
                  {reportBlocked
                    ? "The approved plan could not be verified"
                    : plan.state === "held" &&
                        plan.failure_code === "account_profile_required"
                      ? "Complete your account profile to continue"
                      : plan.state === "held" || plan.state === "cancelled"
                        ? "The report needs a fresh plan"
                        : plan.report_ready
                          ? "Your report is being loaded"
                          : plan.state === "completed"
                            ? "The report was not saved"
                            : processingStageLabel(plan.current_stage)}
                </h3>
                <p>
                  {reportBlocked
                    ? "No report is shown until it matches this recording."
                    : processingPlanMessage(plan)}
                </p>
                {(reportBlocked || plan.state === "completed") && (
                  <button
                    data-sx-feature="report_studio_choose_a_call_to"
                    className="secondary-button studio-recovery-button"
                    type="button"
                    onClick={restart}
                  >
                    Choose a call to retry
                    <ArrowRight size={16} />
                  </button>
                )}
                <div
                  className="studio-stage-rail"
                  aria-label="Approved analysis stages"
                >
                  {plan.stages.map((stage, index) => {
                    const complete = plan.report_ready;
                    const current =
                      !complete &&
                      plan.state === "active" &&
                      plan.current_stage === stage.stage;
                    return (
                      <div
                        className={`studio-stage${complete ? " complete" : current ? " current" : ""}`}
                        key={stage.stage}
                      >
                        <span aria-hidden="true">
                          {complete ? <Check size={13} /> : index + 1}
                        </span>
                        <strong>
                          {stage.stage} · {processingStageLabel(stage.stage)}
                        </strong>
                        <small>
                          {complete
                            ? "Complete"
                            : current
                              ? "In progress"
                              : plan.state === "held" ||
                                  plan.state === "cancelled" ||
                                  plan.state === "completed"
                                ? "Not confirmed"
                                : "Queued"}
                        </small>
                      </div>
                    );
                  })}
                </div>
                <p className="studio-stage-note">
                  The plan reports its current stage and approved stages.
                  Per-stage completion receipts are not included in this
                  response.
                </p>
                {(plan.state === "held" || plan.state === "cancelled") &&
                  plan.failure_code !== "account_profile_required" && (
                    <button
                      data-sx-feature="report_studio_request_a_fresh_plan"
                      className="secondary-button"
                      disabled={!!busy}
                      onClick={() => void requestFreshProcessingPlan()}
                    >
                      Request a fresh plan
                    </button>
                  )}
              </div>
            )}
            {error && (
              <div className="notice error" role="alert">
                {error}
              </div>
            )}
            {!workspace?.intake_enabled && !job && !activeRecording && (
              <div className="studio-availability" role="status">
                <strong>
                  {workspace
                    ? "Analysis setup is in progress"
                    : "Connecting to your workspace…"}
                </strong>
                {workspace && <p>{workspace.message}</p>}
                {workspace?.sign_in_url && (
                  <a
                    data-sx-feature="report_studio_sign_in_with_ac"
                    className="secondary-button"
                    href={workspace.sign_in_url}
                  >
                    Sign in with AC <ArrowRight size={16} />
                  </a>
                )}
              </div>
            )}
          </section>
          {!job?.report && (
            <aside className="studio-explainer">
              <p className="eyebrow">WHAT YOU GET</p>
              <h2>A report you can act on.</h2>
              {[
                [
                  "The call in plain language",
                  "What the prospect needed and where the decision landed.",
                ],
                [
                  "Good moments & missed opportunities",
                  "Specific feedback tied to what was actually said.",
                ],
                [
                  "Your three most useful improvements",
                  "What to change, why it matters, and how to practise it.",
                ],
              ].map(([title, detail]) => (
                <div className="studio-benefit" key={title}>
                  <Check size={19} />
                  <div>
                    <h3>{title}</h3>
                    <p>{detail}</p>
                  </div>
                </div>
              ))}
              <div className="studio-method">
                <FileText size={20} />
                <div>
                  <strong>Based on Dipak’s source material</strong>
                  <p>
                    Sales Constitution · Communication DNA · Sales Framework ·
                    Objection & Decision Intelligence · Evaluation Engine
                  </p>
                  <small>
                    Source-linked feedback stays tied to this call and its
                    authorized workspace.
                  </small>
                </div>
              </div>
            </aside>
          )}
        </div>
        <details className="recording-history panel" open={!job?.report}>
          <summary
            data-sx-feature="report_studio_saved_calls"
            className={job?.report ? "" : "visually-hidden"}
          >
            Saved calls{recordings.length ? ` (${recordings.length})` : ""}
          </summary>
          <div className="history-heading">
            <div>
              <p className="eyebrow">YOUR WORKSPACE</p>
              <h2 id="saved-calls-title">Saved calls</h2>
              <p>
                Open a saved recording and return to its report without
                uploading it again.
              </p>
            </div>
            {workspace?.authenticated && (
              <button
                data-sx-feature="report_studio_refresh_history"
                className="secondary-button"
                type="button"
                onClick={refreshHistory}
                disabled={historyLoading || !!busy}
              >
                {historyLoading ? "Loading…" : "Refresh"}
              </button>
            )}
          </div>
          {workspace === null ? (
            <p className="small-text" role="status">
              Checking workspace access…
            </p>
          ) : !workspace.authenticated ? (
            <p className="small-text">
              Sign in with AC to see saved calls. You can still choose a call
              below to listen locally.
            </p>
          ) : historyError ? (
            <div className="notice error" role="status">
              {historyError}
            </div>
          ) : historyLoading ? (
            <p className="small-text" role="status">
              Checking your saved calls…
            </p>
          ) : recordings.length ? (
            <div className="recording-history-list">
              {recordings.map((recording) => (
                <button
                  data-sx-feature="report_studio_open_report"
                  className={`recording-history-item${activeRecording?.id === recording.id ? " selected" : ""}`}
                  key={recording.id}
                  type="button"
                  onClick={() => void openSavedRecording(recording)}
                  disabled={!!busy}
                  aria-pressed={activeRecording?.id === recording.id}
                >
                  <span className="recording-history-icon" aria-hidden="true">
                    <AudioLines size={18} />
                  </span>
                  <span className="recording-history-copy">
                    <strong>{recordingTitle(recording)}</strong>
                    <small>
                      {recordingDurations[recording.id]
                        ? time(recordingDurations[recording.id])
                        : "Duration loads when opened"}
                    </small>
                  </span>
                  <span className="recording-history-state">
                    {recordingStatus(recording)}
                  </span>
                  {recording.has_report || recording.latest_run?.has_report ? (
                    <span className="recording-history-open">Open report</span>
                  ) : null}
                </button>
              ))}
            </div>
          ) : (
            <p className="small-text">
              No saved calls are available in this workspace yet.
            </p>
          )}
        </details>
        {job?.report && (
          <section
            className="studio-report panel"
            aria-label="Sales call report"
            data-lx-surface="light"
          >
            <p className="eyebrow" lang="en">
              {sections.heading}
            </p>
            <h1 lang="en">{sections.title}</h1>
            {job.brain4Rating?.brain4 ? (
              <Brain4Analysis view={job.brain4Rating.brain4} />
            ) : job.brain4Rating ? (
              <CoachPending
                note={ratingNote(
                  job.brain4Rating.brain4Status,
                  undefined,
                  job.brain4Rating.brain4StartedAt,
                )}
              />
            ) : null}
            {job.recovery && (
              <p className="notice" role="status">
                Recovered draft · version {job.recovery.version}. This uses a
                retained response; it is not a new analysis or a human-approved
                assessment.
              </p>
            )}
            <p className="studio-report-summary">{job.report.summary}</p>
            <div className="studio-report-actions">
              <button
                data-sx-feature="report_studio_activate"
                className="secondary-button"
                type="button"
                onClick={() => window.print()}
              >
                <Printer size={16} aria-hidden="true" />
                {copy.printReport}
              </button>
            </div>
            {/* The report's shared Listen controls read this studio's own player.
                No submission id: this owner has no acquisition waveform route. */}
            <SourceWaveformProvider
              audioRef={audio}
              activeRange={activeRange}
              mediaKey={audioUrl}
            >
              <ReportExplorer
                key={job.id}
                label={navigation.label}
                panels={[
                  {
                    id: "overview",
                    label: navigation.overview,
                    content: (
                      <DipakOverview
                        report={job.report}
                        transcript={activeTranscript ?? undefined}
                        onSelectEvidence={(item) =>
                          pressClip({
                            start_ms: item.start_ms,
                            end_ms: item.end_ms,
                            key: `${item.segment_id}:${item.start_ms}:${item.end_ms}`,
                          })
                        }
                        onSelectContextualPlayback={playWithContext}
                      />
                    ),
                  },
                  {
                    id: "factors",
                    label: navigation.factors,
                    content: (
                      <ReportFactors
                        dimensions={job.report.dimensions}
                        language="en"
                      />
                    ),
                  },
                  {
                    id: "moments",
                    label: navigation.moments,
                    content: (
                      <section
                        className="studio-moment-browser"
                        aria-labelledby="source-moments-title"
                        lang="en"
                      >
                        <div className="studio-moment-browser-heading">
                          <div>
                            <p className="eyebrow">SOURCE-BOUND AUDIO</p>
                            <h2 id="source-moments-title">
                              {copy.sourceMomentsHeading}
                            </h2>
                            <p>{copy.sourceMomentsIntro}</p>
                          </div>
                          <span className="pill subtle">
                            {durationLabel} ·{" "}
                            {activeTranscript?.segments.length ?? 0} transcript
                            segments
                          </span>
                        </div>
                        {reportMoments.length ? (
                          <div className="studio-moment-list">
                            {reportMoments.map((moment) => (
                              <ClipPlayState
                                key={moment.key}
                                startMs={moment.start_ms}
                                endMs={moment.end_ms}
                              >
                                {(playing) => (
                                  <button
                                    data-sx-feature="report_studio_press_clip"
                                    className={`studio-moment${selectedMomentKey === moment.key ? " selected" : ""}`}
                                    type="button"
                                    aria-pressed={
                                      selectedMomentKey === moment.key
                                    }
                                    aria-label={`${playing ? "Pause" : copy.playMoment}, ${spokenClipRange(moment.start_ms, moment.end_ms)}: ${moment.quote}`}
                                    data-clip-playing={playing || undefined}
                                    onClick={() => pressClip(moment)}
                                  >
                                    <span className="studio-moment-time">
                                      <ClipPlayIcon
                                        playing={playing}
                                        size={12}
                                      />
                                      {evidenceTime(
                                        moment.start_ms,
                                        moment.end_ms,
                                      )}
                                    </span>
                                    <span className="studio-moment-copy">
                                      <strong>{moment.findingTitle}</strong>
                                      <span>“{moment.quote}”</span>
                                    </span>
                                  </button>
                                )}
                              </ClipPlayState>
                            ))}
                          </div>
                        ) : (
                          <p className="small-text">
                            This draft has no moments to replay.
                          </p>
                        )}
                        {momentStatus && (
                          <p className="studio-playback-status" role="status">
                            {momentStatus}
                          </p>
                        )}
                      </section>
                    ),
                  },
                  ...(activeTranscript
                    ? [
                        {
                          id: "transcript",
                          label: navigation.transcript,
                          content: (
                            <>
                              {activeTranscript && (
                                <ReportTranscript
                                  key={`${activeTranscript.source_sha256}:${activeTranscript.revision}`}
                                  transcript={activeTranscript}
                                  language="en"
                                  onSelect={(segment) =>
                                    seekToMoment({
                                      start_ms: segment.start_ms,
                                      end_ms: segment.end_ms,
                                      key: `${segment.id}:${segment.start_ms}:${segment.end_ms}`,
                                    })
                                  }
                                />
                              )}
                            </>
                          ),
                        },
                      ]
                    : []),
                  ...(activeRecordingId
                    ? [
                        {
                          id: "sound",
                          label: navigation.sound,
                          content: (
                            <>
                              {activeRecordingId && (
                                <RecordingMeasurements
                                  key={`${activeRecordingId}:${job.report.source_sha256}`}
                                  recordingId={activeRecordingId}
                                  sourceSha256={job.report.source_sha256}
                                  language="en"
                                />
                              )}
                            </>
                          ),
                        },
                      ]
                    : []),
                  {
                    id: "next",
                    label: navigation.next,
                    content: (
                      <>
                        {renderFindings(
                          sections.improvements,
                          job.report.improvements,
                        )}
                        {renderFindings(
                          sections.objections,
                          job.report.objection_analysis,
                        )}
                        {renderFindings(
                          sections.closing,
                          job.report.closing_analysis,
                        )}
                      </>
                    ),
                  },
                ]}
              />
            </SourceWaveformProvider>
            <details className="studio-report-details">
              <summary data-sx-feature="report_studio_details" lang="en">
                {sections.details}
              </summary>
              <p lang="en">
                {sections.detailNote}
                {` Source: ${job.report.source_label}.`}
                {job.report.review_status === "draft_not_dipak_adjudicated"
                  ? " Review status: draft; Dipak has not adjudicated this report."
                  : " Review status is recorded in the report."}
                {activeTranscript
                  ? ` Duration: ${time(activeTranscript.duration_ms)}.`
                  : ""}
              </p>
            </details>
            <button
              data-sx-feature="report_studio_restart"
              className="primary-button"
              onClick={restart}
            >
              {sections.another} <ArrowRight size={17} />
            </button>
          </section>
        )}
        <details className="studio-help">
          <summary data-sx-feature="report_studio_how_the_call_analysis">
            How the call analysis works
          </summary>
          <p>
            Your recording stays in this workspace while the approved analysis
            runs. The report uses transcript moments from this call to explain
            what worked and what to try next.
          </p>
        </details>
        {!embedded && (
          <footer className="studio-footer">
            <span>Sales X-Ray · Authority Closers</span>
          </footer>
        )}
      </Main>
    </div>
  );
}
