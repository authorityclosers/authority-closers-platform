"use client";
import { useIPhoneApp } from "./in-app-client";
import { ReportCallNext } from "./leads/report-call-next";
import { AppInbox } from "./app-inbox";
import { AnalysisAvailability } from "./analysis-availability";

import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  ArrowRight,
  AudioLines,
  Check,
  ChevronDown,
  Clock3,
  Copy,
  FileAudio,
  FileText,
  FolderOpen,
  HardDrive,
  LoaderCircle,
  ShieldCheck,
  X,
} from "lucide-react";
import { formatClipRange, formatClock, isPlayableRange } from "./lightbox/time";
import { CallStudio, type CallStudioVariant } from "./call-studio";
import {
  parseProcessingPlan,
  type ProcessingPlan,
} from "./processing-plan-contract";
import { AcquisitionShell } from "./acquisition-shell";
import { CallsLibrary } from "./calls-library";
import {
  AcquisitionGuideRail,
  AcquisitionLowerPanels,
} from "./acquisition-dashboard-panels";
import { AcquisitionFileStage } from "./acquisition-file-stage";
import { usePendingAnalysis } from "./pending-analysis";
import { ReportModes } from "./report-modes";
import { CallContext } from "./call-context";
import { CallSignals, clearPromisesDone } from "./call-signals";
import { OverviewHook } from "./overview-hook";
import { SalesSkills } from "./sales-skills";
import { ReportMoments } from "./report-moments";
import { NextCallPlan } from "./next-call-plan";
import { ProspectSnapshot } from "./prospect-snapshot";
import { ProspectLinkControl } from "./prospect-link-control";
import {
  ReportTranscript,
  formatTranscriptTime as time,
} from "./report-transcript";
import { TranscriptReader } from "./transcript-reader";
import {
  type ReportEvidence,
  type SalesReport,
  type Transcript,
} from "./report-contract";
import {
  ACQUISITION,
  AcquisitionError,
  acquisition,
  callHref,
  clearRequestedSubmission,
  parseAllowance,
  parseEntry,
  parsePolicy,
  parseProgress,
  parseSubmission,
  record,
  rememberSubmission,
  requestedSubmissionId,
  savedSubmissionId,
  STANDARD_RETENTION_DAYS,
  TRIAL_LIMIT_REASONS,
  readCallLead,
  submissionPath,
  type Allowance,
  type CallLead,
  type Entry,
  type Progress,
  type Submission,
  type UploadPolicy,
} from "./acquisition-client";
import { PageSkeleton } from "./shell/page-skeleton";
import { ReportScrollRail } from "./report-scroll-rail";
import { CallMap, CallMapMini } from "./call-map";
import { KeyFacts } from "./key-facts";
import { ReportRawData } from "./report-raw-data";
import { RECENTS_CHANGED_EVENT } from "./shell/shell-store";
import type { CallRecord } from "./call-record-contract";
import { AcquisitionProcessingPanel } from "./acquisition-processing-panel";
import { withWaveMorph } from "./analysis-wave";
import { useFileWave, waveForCall } from "./analysis-wave-file";
import { planView } from "./plan-view";
import { useProcessingReview } from "./processing-review-port";
import { clearCallFacts } from "./call-facts";
import { clearSpeakerProfiles } from "./speaker-profiles";
import { SpeakerServerProfiles } from "./speaker-server-profiles";
import { latestStage, projectProcessing } from "./processing-state";
import {
  observeSubmission,
  readProcessingPlan,
  readSubmissionReport,
} from "./observe-submission";
import {
  parseReportLanguage,
  reportLanguageLabels,
  secondLanguageLabels,
  type ReportLanguage,
} from "./report-language";
import {
  isNewCallRequested,
  linksToThisNewCall,
  newCallHref,
  setNewCallRequested,
} from "./new-call-navigation";
import { UploadCheck } from "./upload-check";
import {
  UploadInProgressError,
  useUploadSession,
  useUploadSnapshot,
  type AnalysisStartSettled,
} from "./hooks/upload-session";
import { startAnalysis } from "./analysis-start";
import { reconcileSource, sendSource } from "./new-analysis/source-upload";
import { useWorkspaceAccess } from "./workspace-access";
import { useCanHere } from "./workspace-role";
import { brain4Pending, scoringPending } from "./xray-report/structure";
import { autoCallTitle, fallbackCallTitle } from "./call-auto-title";
import {
  forgetAnalyseClick,
  pendingAnalyseClick,
  readyToResume,
  rememberAnalyseClick,
} from "./analyse-resume";
import { openInCallWorkspace } from "./call-workspace";
import { useTheme } from "./lightbox/theme-provider";
import { NewAnalysisFooter, NewAnalysisHero } from "./new-analysis-hero";
import { CallAudioDock } from "./call-audio-dock";
import { SourceWaveformProvider, clipPressAction } from "./source-waveform";
import { ReportHeader } from "./report-header";
import { CALL_LIMIT_MINUTES } from "./call-limit";
import { takeHandedRecordings } from "./report-library/upload-handoff";
import { callTitle, type CallLabel } from "./call-label";
import { rememberOpened } from "./pick-up";
import { readCallLabel, renameCall } from "./call-label-client";
import {
  revalidateContextualSourcePlayback,
  type ContextualSourcePlayback,
  type SourcePlaybackRange,
} from "./source-playback-context";
import { track } from "./telemetry";
import {
  dismissNotice,
  InCorner,
  notify,
  NoticeDock,
  type Notice,
} from "./notice-center";
import { usePurchasesAllowed } from "./purchase-policy";
import { analysisTimeLeft } from "./analysis-time";
import { Picker } from "./ui/picker";
import styles from "./acquisition-studio.module.css";
import type { ScopedSavedReport } from "./report-preload";

type Result = {
  report: SalesReport;
  transcript: Transcript;
  callRecord: CallRecord | null;
  runId: string;
  claimed: boolean;
  /** Owner call name (C1), server-confirmed; null on older servers. */
  label?: CallLabel | null;
};
type ExistingCallEntryState = {
  submissionId: string;
  state: "opening" | "restored" | "failed";
};
// Status checks after a miss: 3 s, then longer, settling at 30 s. A call on
// screen is never given up on because the network blinked.
const STATUS_RETRY_MS = [3_000, 6_000, 12_000, 24_000, 30_000];
// Misses in a row before the corner card; one blip shows only in the steps.
const STATUS_CARD_AFTER = 3;
// A report being made again (Get full report, Try again) can answer 404 or 409
// for a while: the new report isn't readable yet. The call was confirmed on
// this page, so that means "not ready yet": keep checking quietly, 2 s, 3 s,
// 5 s, then every 10 s, for up to 10 minutes, before it counts as an answer.
const RERUN_RETRY_MS = [2_000, 3_000, 5_000, 10_000];
const RERUN_PATIENCE_MS = 10 * 60_000;
const isNotReadyYet = (error: unknown) =>
  error instanceof AcquisitionError &&
  (error.status === 404 || error.status === 409);
/** How long "Your report is ready" holds before the report rises in. */
const REVEAL_BEAT_MS = 1_100;
const prefersStill = () =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;
// Answers no retry changes: signed out, no access, gone, or superseded.
const isFinalStatusAnswer = (error: unknown) =>
  error instanceof AcquisitionError &&
  [401, 403, 404, 409].includes(error.status);
// A blip: offline, a timed-out read, a busy or restarting server.
const isStatusBlip = (error: unknown) =>
  error instanceof TypeError ||
  (error instanceof DOMException && error.name === "TimeoutError") ||
  (error instanceof AcquisitionError &&
    (error.status >= 500 || error.status === 408 || error.status === 429));
function pausedFailureMessage(failureCode: string | null): string {
  if (
    failureCode === "conversation_broker_service_identity_unavailable" ||
    failureCode === "conversation_broker_service_identity_file_invalid" ||
    failureCode === "conversation_broker_service_identity_required"
  ) {
    return "The approved provider credentials are unavailable. Your recording is saved; ask the AC team to refresh the provider connection before continuing.";
  }
  if (failureCode?.startsWith("conversation_provider_http_")) {
    return "The approved provider returned an error. Your recording is saved; ask the AC team to check the provider connection before continuing.";
  }
  return "";
}

const message = (error: unknown) =>
  error instanceof AcquisitionError
    ? error
    : "This result could not be verified. Try again; your completed work stays saved.";

/** Plan & billing's Add minutes: where "Get more minutes" goes (issue 243). */
export const ADD_MINUTES_HREF = "/settings/plan#add-minutes";

/** Whether a refusal is the trial's own limit: too few minutes for this call, its
 *  free trial's days ended, or its free hours used (owner, 22 and 25 Nov 2026). */
const trialLimit = (reason: AcquisitionError["reason"]) =>
  (TRIAL_LIMIT_REASONS as readonly (string | undefined)[]).includes(reason);

/** Whether an error is the analysis-minutes limit (this call needs more than are left). */
export const minutesLimitError = (error: unknown) =>
  error instanceof AcquisitionError && trialLimit(error.reason);

/** A signed-in seller with no minutes left (or too few for this recording) is sent to Plans. */
export function analysisMinutesOut(
  authenticated: boolean,
  allowance: Allowance | null,
  error: string | AcquisitionError,
): boolean {
  if (!authenticated) return false;
  if (error instanceof AcquisitionError && trialLimit(error.reason))
    return true;
  return (
    allowance !== null &&
    !allowance.unlimited &&
    allowance.available_seconds === 0
  );
}

/**
 * The out-of-minutes notice. The Google Play app never sends a seller to plans
 * (purchase-policy.tsx). On a phone it is one line in New analysis's dock, at
 * the top: as a corner card it lifted the first-call guide over Choose a file
 * (the test robot, a9e8d053, 1 Nov 2026).
 */
export function minutesOutNotice(
  purchasesAllowed: boolean,
  seePlans: () => void,
): Notice {
  const id = "analysis-minutes-out";
  return purchasesAllowed
    ? {
        id,
        tone: "info",
        dock: true,
        title: "Get more analysis minutes",
        message:
          "Add minutes or choose a plan to analyse more calls. Your recordings stay private.",
        // Issue 243 (owner, 21 Nov 2026): one clear step to more minutes.
        action: { label: "Get more minutes", run: seePlans, icon: "none" },
        // The step stays in view on the one-line pill too.
        pillAction: true,
        // Stays until the seller closes it (info cards otherwise leave after 5 s).
        timeout: 0,
      }
    : {
        id,
        tone: "info",
        dock: true,
        title: "Analysis minutes used up",
        message:
          "Ask your workspace owner for more minutes. Your recordings stay private.",
        timeout: 0,
      };
}

/**
 * A file New analysis can't take, in plain words: what it does take (Dipak,
 * bug 201, 13 Nov 2026: "your file isn't supported, kindly upload mp3").
 */
export const FILE_REFUSED =
  "That file can't be analysed. Choose a call recording up to 100 MB: MP3, WAV, M4A, AAC or another audio or video file.";

const RECORDING_NAME =
  /\.(mp3|mpeg|wav|m4a|m4b|mp4|mov|ogg|flac|amr|awb|aac|3gp|3ga|webm|opus|mkv|mka|aiff|aif|aifc|wma|asf|wmv|caf)$/i;

/**
 * Why New analysis can't take this file, or null when it can: too big (with
 * its size and the most), empty, or not a recording. One line for all three
 * never said which, so a WAV over the limit read as "WAV isn't taken" (Dipak,
 * bug report 201).
 */
export function fileRefusal(file: File, maximumBytes: number): string | null {
  if (!RECORDING_NAME.test(file.name)) return FILE_REFUSED;
  if (!file.size) return "This file is empty. Choose the call recording again.";
  if (file.size <= maximumBytes) return null;
  // Rounded apart, so a file just over never reads as the most itself.
  const size = Math.ceil(file.size / 100_000) / 10;
  const most = Math.floor(maximumBytes / 100_000) / 10;
  return `This file is too big: ${size} MB. The most is ${most} MB. Choose a shorter recording, or an MP3 or M4A copy (they're smaller).`;
}

/**
 * Why New analysis can't take a file now, said under Choose a file, or null.
 * Out of minutes where none can be bought here (a member, or the Google Play
 * app), the button is off and this says who can help; said there, it isn't a
 * corner card over the button too (Redmi QA on the owner's production build,
 * 13 Nov 2026). Never minutes or prices.
 */
export function minutesBlockedReason(
  minutesOut: boolean,
  purchasesAllowed: boolean,
  allowanceLine: string | null,
): string | null {
  if (!minutesOut || purchasesAllowed) return null;
  return (
    allowanceLine ??
    "Analysis minutes used up. Ask your workspace owner for more minutes."
  );
}

/**
 * Whose minutes these are: Personal's, an organisation's for someone who
 * pays there, or for a member, who can only ask the owner.
 */
export type MinutesScope = "personal" | "payer" | "member";

export function remainingAllowanceLabel(
  allowance: Allowance | null,
  advertisedSeconds: number | null,
  unknown: boolean,
  scope: MinutesScope = "personal",
): string | null {
  if (allowance) {
    if (allowance.unlimited) return null;
    // Never given any minutes is not "used up" (simulation lab, 1 Nov 2026).
    if (allowance.allowance_seconds <= 0 && allowance.committed_seconds <= 0)
      return scope === "personal"
        ? "Call analysis isn't on for your account yet."
        : scope === "member"
          ? "Call analysis isn't on for this organisation yet. Ask your owner."
          : "Call analysis isn't on for this organisation yet.";
  }
  // No minutes on a user's screen (owner, 19 Oct; simplify pass, owner
  // approved 2 Nov 2026). A balance, a visitor's trial or "checking" says
  // nothing; used up is the out-of-minutes notice's to say, once.
  return null;
}

export function AcquisitionStudio({
  variant = "standalone",
  homeHref = "/",
  requestedCallId,
  deferRouteSelection = false,
  initialSavedReport,
  noticeDock = false,
}: {
  variant?: CallStudioVariant;
  homeHref?: string;
  /** `undefined` is reserved for static export, where the query is client-only. */
  requestedCallId?: string | null;
  deferRouteSelection?: boolean;
  initialSavedReport?: ScopedSavedReport;
  /**
   * New analysis on a phone: new-lead, work and minutes notices are one line
   * at the top of the studio's own scroller, never corner cards that lift the
   * first-call guide over Choose a file (the test robot, a9e8d053, 1 Nov
   * 2026). The page fits the phone and this scroller scrolls, so the dock
   * lives inside it and the room kept for the guide stays below it.
   */
  noticeDock?: boolean;
}) {
  const embedded = variant === "embedded";
  // The standalone shell owns the page landmark; embedded mounts inherit one.
  const access = useWorkspaceAccess();
  // Plans are for whoever pays: nobody inside the Play app (purchase-policy),
  // and in an organisation only the roles that see billing (workspace-role).
  const canHere = useCanHere();
  const purchasesAllowed =
    usePurchasesAllowed() && canHere("billing.view") !== false;
  const minutesScope: MinutesScope =
    access?.workspaces?.find(
      (item) => item.tenant_id === access.context?.tenantId,
    )?.kind !== "organisation"
      ? "personal"
      : canHere("billing.view") === false
        ? "member"
        : "payer";
  const resolvedTheme = useTheme()?.resolved ?? "light";
  const accessStatus = access?.status ?? null;
  const accessAuthenticated = access?.authenticated ?? null;
  const accessPersonId = access?.context?.personId ?? null;
  const accessSessionId = access?.context?.sessionId ?? null;
  const accessTenantId = access?.context?.tenantId ?? null;
  const accessObservation = useMemo(
    () =>
      accessStatus === null
        ? null
        : {
            status: accessStatus,
            authenticated: accessAuthenticated,
            context:
              accessPersonId && accessSessionId && accessTenantId
                ? {
                    personId: accessPersonId,
                    sessionId: accessSessionId,
                    tenantId: accessTenantId,
                  }
                : null,
          },
    [
      accessAuthenticated,
      accessPersonId,
      accessSessionId,
      accessStatus,
      accessTenantId,
    ],
  );
  const routeRequestedCallId =
    requestedCallId === undefined
      ? typeof window === "undefined"
        ? null
        : requestedSubmissionId()
      : requestedCallId;
  const routeHasSpecificCall = routeRequestedCallId !== null;
  const explicitNewIntake =
    typeof window !== "undefined" &&
    (isNewCallRequested() || savedSubmissionId() === null);
  const pending = usePendingAnalysis();
  const uploadStore = useUploadSession();
  const uploadSnapshot = useUploadSnapshot();
  const [entry, setEntry] = useState<Entry | null>(null);
  const router = useRouter();
  const [analysisPaused, setAnalysisPaused] = useState(false);
  const [policy, setPolicy] = useState<UploadPolicy | null>(null);
  const [allowance, setAllowance] = useState<Allowance | null>(null);
  const [allowanceUnknown, setAllowanceUnknown] = useState(false);
  const [session, setSession] = useState(false);
  const [claimAvailable, setClaimAvailable] = useState(false);
  const [savedCallNeedsSession, setSavedCallNeedsSession] = useState(false);
  const [localFile, setLocalFile] = useState<File | null>(null);
  const [localStagedFiles, setLocalStagedFiles] = useState<File[]>([]);
  const stagedFiles = pending?.stagedFiles ?? localStagedFiles;
  const retainedUploadFile =
    uploadStore &&
    !embedded &&
    (explicitNewIntake ||
      (uploadSnapshot.phase !== "idle" &&
        uploadSnapshot.phase !== "account_changed" &&
        uploadSnapshot.phase !== "saved" &&
        routeRequestedCallId === uploadSnapshot.intentId)) &&
    (uploadSnapshot.phase === "preparing" ||
      uploadSnapshot.phase === "uploading" ||
      uploadSnapshot.phase === "interrupted")
      ? uploadStore.fileFor(uploadSnapshot.intentId)
      : null;
  const [submission, setSubmission] = useState<Submission | null>(null);
  // Which call the chosen file became, so its wave stays with that call only.
  const [fileSentAs, setFileSentAs] = useState<{
    file: File;
    callId: string;
  } | null>(null);
  // A sent file leaves New analysis's files (3 Nov 2026 regression, U2: an
  // analysed file stayed "Selected", one tap from a second upload), so the
  // call shown here keeps the file it was sent from.
  const sentFile =
    submission && fileSentAs?.callId === submission.id ? fileSentAs.file : null;
  const file =
    sentFile ??
    (pending
      ? (pending.selection?.file ?? retainedUploadFile)
      : (localFile ?? retainedUploadFile));
  // Recordings chosen together: the others wait their turn, one tap away.
  const queuedCount = stagedFiles.filter(
    (candidate) => candidate !== file,
  ).length;
  // A shown call's file is only the one it was sent from here: a file waiting
  // in New analysis never names another call (U4: a report's player showed
  // the last uploaded file's name).
  const callFile = submission ? sentFile : file;
  // The chosen file's wave, measured in this browser (shared with its card),
  // carries the call's shape into sending and the steps.
  const fileWave = useFileWave(file);
  // The advertised trial cap is a guest's figure; a signed-in account shows
  // "checking…" until its own balance arrives (the minutes pill shows it too).
  const advertisedTrial =
    access?.authenticated === true ? null : (entry?.allowance_seconds ?? null);
  // The one allowance line, said only when analysis cannot run (never minutes).
  const allowanceLine = remainingAllowanceLabel(
    allowance,
    advertisedTrial,
    allowanceUnknown,
    minutesScope,
  );
  const uploadPhaseUnresolved =
    uploadSnapshot.phase === "preparing" ||
    uploadSnapshot.phase === "uploading" ||
    uploadSnapshot.phase === "interrupted";
  const [reportLanguage, setReportLanguage] = useState<ReportLanguage>("en");
  // Who analyses the call is named in the privacy details: the iPhone app
  // starts them open, so the person sees it before agreeing (App Review
  // 5.1.2(i), 18 Dec 2026). Elsewhere they start closed, as before.
  const iPhone = useIPhoneApp();
  const [privacyChoice, setPrivacyOpen] = useState<boolean | null>(null);
  const privacyOpen = privacyChoice ?? iPhone;
  const [localValidationError, setLocalValidationError] = useState(false);
  const chosenReportLanguage = useRef<ReportLanguage | null>(null);
  const languageCapabilities = useRef(false);
  const [localAudioUrl, setLocalAudioUrl] = useState("");
  const audioUrl = pending
    ? (pending.selection?.audioUrl ?? "")
    : localAudioUrl;
  const [consent, setConsent] = useState(false);
  const [consentedPolicySha, setConsentedPolicySha] = useState<string | null>(
    null,
  );
  const consentCurrent = Boolean(
    consent &&
      policy?.policy_sha256 &&
      consentedPolicySha === policy.policy_sha256,
  );
  const clearConsent = useCallback(() => {
    setConsent(false);
    setConsentedPolicySha(null);
  }, []);
  // Owner 18 Oct: an "Analyse my call" that stopped for sign-in or the
  // account details step comes back ticked and continues by itself, once.
  const resumeIntentId = pending?.selection?.intentId ?? null;
  const resumePolicySha = policy?.policy_sha256 ?? null;
  const [resumeArmed, setResumeArmed] = useState(false);
  useEffect(() => {
    const agreed = pendingAnalyseClick(resumeIntentId);
    if (!agreed || agreed !== resumePolicySha) return;
    queueMicrotask(() => {
      setConsent(true);
      setConsentedPolicySha(agreed);
      setResumeArmed(true);
    });
  }, [resumeIntentId, resumePolicySha]);
  const [token, setToken] = useState("");
  const [checkKey, setCheckKey] = useState(0);
  const [earlierReportSubmissionId, setEarlierReportSubmissionId] = useState<
    string | null
  >(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [plan, setPlan] = useState<ProcessingPlan | null>(null);
  // Upload consent is deliberately ephemeral. It is only eligible to approve
  // the quote for the submission created from the currently selected file.
  // Reloaded/held work must take the explicit recovery path below.
  const [consentedSubmissionId, setConsentedSubmissionId] = useState<
    string | null
  >(null);
  const [planRequiresAction, setPlanRequiresAction] = useState(false);
  const [planExpired, setPlanExpired] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  // The page header follows the report's tab: Report, Prospect or Coaching.
  const [reportView, setReportView] = useState<string>("story");
  // The analysis this page watched: its report arrives with a short reveal
  // where the progress panel was (one continuous screen, owner 11 Oct).
  const [watchedId, setWatchedId] = useState<string | null>(null);
  // Watched means seen in progress here, not a saved call that is loading.
  const watchingId =
    submission &&
    !result?.report &&
    progress &&
    !progress.has_report &&
    planView(plan, progress).showProgress
      ? submission.id
      : null;
  // Remembered as it renders (React's "adjust state on change" pattern).
  if (watchingId && watchingId !== watchedId) setWatchedId(watchingId);
  // The beat between "Your report is ready" and the report: the panel's wave
  // finishes its last pass, then the report rises in where the panel was.
  // Only for a report this page watched being made; reduced motion skips it.
  const [revealHeld, setRevealHeld] = useState<string | null>(null);
  const [revealShown, setRevealShown] = useState<string | null>(null);
  const arrivedId =
    result?.report && submission && watchedId === submission.id
      ? submission.id
      : null;
  if (
    arrivedId &&
    arrivedId !== revealShown &&
    arrivedId !== revealHeld &&
    !prefersStill()
  )
    setRevealHeld(arrivedId);
  useEffect(() => {
    if (!revealHeld) return;
    const timer = setTimeout(() => {
      setRevealShown(revealHeld);
      setRevealHeld(null);
    }, REVEAL_BEAT_MS);
    return () => clearTimeout(timer);
  }, [revealHeld]);
  const revealing = revealHeld !== null && revealHeld === submission?.id;
  // The call's lead for the Report header (slice 7): one opt-in read once a
  // signed-in call's report is here, kept with the call it was read for.
  const [callLead, setCallLead] = useState<{
    id: string;
    lead: CallLead | null;
  } | null>(null);
  const leadCallId = submission?.id ?? null;
  const leadReady = Boolean(result?.report && result.claimed);
  useEffect(() => {
    if (!leadCallId || !leadReady) return;
    const controller = new AbortController();
    readCallLead(leadCallId, controller.signal).then(
      (lead) => setCallLead({ id: leadCallId, lead }),
      // An older server or a failed read leaves the header without a lead.
      () => undefined,
    );
    return () => controller.abort();
  }, [leadCallId, leadReady]);
  const shownLead =
    callLead && callLead.id === leadCallId ? callLead.lead : null;
  // A new call or a finished report shows up in Recents straight away.
  const recentsCallId = submission?.id ?? null;
  const recentsRunId = result?.runId ?? null;
  useEffect(() => {
    if (recentsCallId) window.dispatchEvent(new Event(RECENTS_CHANGED_EVENT));
  }, [recentsCallId, recentsRunId]);
  const earlierReportDialog = useRef<HTMLDialogElement>(null);
  const earlierReportLink = useRef<HTMLAnchorElement>(null);
  const earlierReportChoice = useRef<
    ((choice: "view" | "analyse" | "dismiss") => void) | null
  >(null);
  const [busy, setBusy] = useState("");
  const [playbackExpanded, setPlaybackExpanded] = useState(false);
  const [error, setError] = useState<string | AcquisitionError>("");
  const [attempt, setAttempt] = useState(0);
  const [pollAttempt, setPollAttempt] = useState(0);
  const [statusIssue, setStatusIssue] = useState<string | AcquisitionError>("");
  // Whether a status miss earns the corner card (see STATUS_CARD_AFTER), and
  // the misses in a row for the call on screen.
  const [statusCard, setStatusCard] = useState(false);
  const statusMissRef = useRef({ id: "", count: 0 });
  // Out of minutes: point a signed-in seller at Plans (a plan or a top-up) instead of a dead end.
  const minutesOut = analysisMinutesOut(
    access?.authenticated === true,
    allowance,
    error,
  );
  useEffect(() => {
    // Where no minutes can be bought here, the reason sits under Choose a
    // file instead (minutesBlockedReason), never a card over it.
    if (!minutesOut || !purchasesAllowed) return;
    const notice = minutesOutNotice(purchasesAllowed, () =>
      router.push(ADD_MINUTES_HREF),
    );
    notify(notice);
    return () => dismissNotice(notice.id);
  }, [minutesOut, purchasesAllowed, router]);
  const [moment, setMoment] = useState<SourcePlaybackRange | null>(null);
  const [transcriptReaderOpen, setTranscriptReaderOpen] = useState(false);
  const [playbackMessage, setPlaybackMessage] = useState("");
  const [deleteConfirm, setDeleteConfirm] = useState(false);
  // When this page saw the analysis accepted, for the progress clock. A call
  // opened later has no known start, so it shows no clock.
  const [analysisStart, setAnalysisStart] = useState<{
    id: string;
    at: string;
  } | null>(null);
  const [deleted, setDeleted] = useState(false);
  const [deletionOnlyId, setDeletionOnlyId] = useState<string | null>(null);
  const [clientRouteResolved, setClientRouteResolved] =
    useState(!deferRouteSelection);
  const [clientRequestedCallId, setClientRequestedCallId] = useState<
    string | null
  >(null);
  const [dismissedCallId, setDismissedCallId] = useState<string | null>(null);
  const [existingCallEntry, setExistingCallEntry] =
    useState<ExistingCallEntryState | null>(null);
  const selectedRequestedCallId =
    requestedCallId === undefined ? clientRequestedCallId : requestedCallId;
  const activeRequestedCallId =
    selectedRequestedCallId && selectedRequestedCallId !== dismissedCallId
      ? selectedRequestedCallId
      : null;
  const routeSelectionPending = deferRouteSelection && !clientRouteResolved;
  const requestedCallEntryState = routeSelectionPending
    ? "opening"
    : activeRequestedCallId
      ? existingCallEntry?.submissionId === activeRequestedCallId
        ? existingCallEntry.state
        : "opening"
      : null;
  // The status poll reads this: a call still opening from its link.
  const entryOpening = useRef<string | null>(null);
  useEffect(() => {
    entryOpening.current =
      requestedCallEntryState === "opening" ? activeRequestedCallId : null;
  }, [requestedCallEntryState, activeRequestedCallId]);
  const [dragActive, setDragActive] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const controller = useRef<AbortController | null>(null);
  const active = useRef(true);
  const inFlight = useRef(false);
  const chosenId = useRef("");
  const quoteKey = useRef("");
  const requestedPlan = useRef("");
  const automaticPlanController = useRef<AbortController | null>(null);
  const lastRequestedCallId = useRef<string | null>(null);
  // The call a rename confirmation may update; never a later-bound call.
  const bindingRef = useRef<string | null>(null);
  useEffect(() => {
    bindingRef.current = submission?.id ?? null;
  }, [submission?.id]);
  useEffect(() => {
    const element = earlierReportDialog.current;
    if (!earlierReportSubmissionId || !element) return;
    if (!element.open) element.showModal();
    earlierReportLink.current?.focus();
    return () => {
      if (element.open) element.close();
    };
  }, [earlierReportSubmissionId]);
  const stalePlanRefresh = useRef<string | null>(null);
  const previewUrl = useRef("");
  const reconciliationAttempted = useRef("");
  const interruptedIntentId =
    uploadSnapshot.phase === "interrupted" ? uploadSnapshot.intentId : null;
  const interruptedSourceSha =
    uploadSnapshot.phase === "interrupted" ? uploadSnapshot.sourceSha256 : null;
  const activeUploadIntentId =
    uploadSnapshot.phase === "preparing" ||
    uploadSnapshot.phase === "uploading" ||
    uploadSnapshot.phase === "interrupted"
      ? uploadSnapshot.intentId
      : null;
  const uploadHomeHref =
    uploadSnapshot.phase !== "idle" &&
    uploadSnapshot.phase !== "account_changed"
      ? uploadSnapshot.homeHref
      : "/";
  const uploadHomeIsNewIntake = new URL(
    uploadHomeHref,
    "https://sales-xray.invalid",
  ).searchParams.has("new");
  const uploadMatchesCurrentView =
    !embedded &&
    (Boolean(
      activeUploadIntentId &&
        (routeRequestedCallId === activeUploadIntentId ||
          activeRequestedCallId === activeUploadIntentId ||
          (!routeHasSpecificCall &&
            (pending?.selection?.intentId === activeUploadIntentId ||
              explicitNewIntake ||
              uploadHomeIsNewIntake))),
    ) ||
      (uploadSnapshot.phase === "saved" &&
        (activeRequestedCallId === uploadSnapshot.submissionId ||
          routeRequestedCallId === uploadSnapshot.submissionId ||
          (!routeHasSpecificCall &&
            submission?.id === uploadSnapshot.submissionId))));
  const uploadUnresolved = uploadPhaseUnresolved && uploadMatchesCurrentView;
  // The root store owns an analysis start authorized by an Analyse click. This
  // view only mirrors it, so a remount can neither drop nor repeat it.
  const rootAnalysis =
    uploadSnapshot.phase === "saved" &&
    submission !== null &&
    uploadSnapshot.submissionId === submission.id
      ? (uploadSnapshot.analysis ?? null)
      : null;
  const rootAnalysisState = rootAnalysis?.state ?? null;
  const rootAnalysisMessage =
    rootAnalysis?.state === "needs_action" ? rootAnalysis.message : "";
  const rootStartPending =
    rootAnalysisState === "checking" || rootAnalysisState === "starting";
  const onToken = useCallback((value: string) => setToken(value), []);
  const review = useProcessingReview(
    activeRequestedCallId ?? submission?.id ?? null,
  );
  const reviewSelectionActive =
    review.requested ||
    review.localRequested ||
    Boolean(review.frame || review.localFrame);
  const analysisWriteBlocked =
    review.readOnly !== false || reviewSelectionActive;
  const localObservation = review.localFrame?.observation ?? null;
  const observedFileSelected = Boolean(
    localObservation?.file_name && localObservation.file_size_bytes,
  );
  const displayFileSelected = localObservation
    ? observedFileSelected
    : Boolean(file);
  const displayFileName = localObservation
    ? localObservation.file_name
    : (callFile?.name ?? null);
  const displayFileBytes = localObservation
    ? localObservation.file_size_bytes
    : (callFile?.size ?? null);
  const displayReportLanguage = localObservation
    ? localObservation.report_language
    : reportLanguage;
  const displayConsent = localObservation
    ? localObservation.consent_checked
    : consentCurrent;
  const displayPrivacyOpen = localObservation
    ? localObservation.privacy_open
    : privacyOpen;

  useEffect(() => {
    if (
      review.readOnly !== true ||
      review.requested ||
      review.localRequested ||
      !entry?.enabled ||
      submission ||
      result ||
      deletionOnlyId
    )
      return;
    review.captureLocal({
      phase: localValidationError
        ? "upload.validation.error"
        : file
          ? "upload.file.selected"
          : "upload.empty",
      privacy_open: privacyOpen,
      consent_checked: consentCurrent,
      report_language: entry.report_languages ? reportLanguage : null,
      verification: !policy
        ? "checking"
        : session
          ? "session-present"
          : token
            ? "guest-challenge-complete"
            : "guest-challenge-required",
      // choose() intentionally retains the previously selected valid File when
      // a replacement fails local validation. Keep that visible fact in the
      // observation while preserving the validation-error phase.
      file_name: file ? file.name.slice(0, 255) : null,
      file_size_bytes: file?.size ?? null,
    });
  }, [
    consentCurrent,
    deletionOnlyId,
    entry,
    file,
    localValidationError,
    policy,
    privacyOpen,
    reportLanguage,
    result,
    review,
    session,
    submission,
    token,
  ]);

  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      earlierReportChoice.current?.("dismiss");
      controller.current?.abort();
      if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
    };
  }, []);

  useEffect(() => {
    if (!uploadStore || !uploadMatchesCurrentView) return;
    return uploadStore.view();
  }, [uploadMatchesCurrentView, uploadStore]);

  useEffect(() => {
    if (
      !uploadStore ||
      !uploadMatchesCurrentView ||
      !interruptedIntentId ||
      !interruptedSourceSha
    )
      return;
    if (accessObservation) uploadStore.observeAccount(accessObservation);
    const intentId = interruptedIntentId;
    const sourceSha256 = interruptedSourceSha;
    const recoveryKey = `${intentId}:${sourceSha256}`;
    if (
      reconciliationAttempted.current === recoveryKey ||
      !uploadStore.canReconcile(intentId)
    )
      return;
    reconciliationAttempted.current = recoveryKey;
    const abort = new AbortController();
    void reconcileSource({
      id: intentId,
      sha: sourceSha256,
      signal: abort.signal,
    })
      .then(async (outcome) => {
        if (abort.signal.aborted) return;
        if (outcome.kind === "missing") {
          uploadStore.markMissing(intentId);
          if (active.current) {
            clearConsent();
            setError(
              "The server did not find this upload. Review the current consent before trying again.",
            );
          }
          return;
        }
        uploadStore.markReconciled(intentId, outcome.submissionId);
        if (!active.current) return;
        setSubmission(outcome.bound);
        setProgress(parseProgress(outcome.raw, outcome.bound));
        clearConsent();
        setConsentedSubmissionId(outcome.bound.id);
        setPlanRequiresAction(false);
        setError("");
        try {
          const current = record(
            await acquisition("/session", { signal: abort.signal }),
          );
          if (abort.signal.aborted || !active.current) return;
          setAllowance(parseAllowance(current.allowance));
          setAllowanceUnknown(false);
        } catch {
          // The source is already bound. Allowance is refreshed by its normal
          // authority path when the page resumes.
        }
      })
      .catch(() => {
        if (!abort.signal.aborted && active.current)
          setError(
            "Upload status could not be checked. The selected recording remains in this tab.",
          );
      });
    return () => {
      abort.abort();
      if (reconciliationAttempted.current === recoveryKey)
        reconciliationAttempted.current = "";
    };
  }, [
    clearConsent,
    accessObservation,
    interruptedIntentId,
    interruptedSourceSha,
    uploadMatchesCurrentView,
    uploadStore,
  ]);

  useEffect(() => {
    const abort = new AbortController();
    const signal = abort.signal;
    // Capture this navigation before any awaits. A new upload can consume the
    // URL marker while entry/session reads are still in flight.
    const routeRequested =
      requestedCallId === undefined ? requestedSubmissionId() : requestedCallId;
    const requested =
      routeRequested && routeRequested !== dismissedCallId
        ? routeRequested
        : null;
    const newCall = !requested && isNewCallRequested();
    const saved = requested ?? (newCall ? null : savedSubmissionId());
    let timedOut = false;
    const timeout = window.setTimeout(() => {
      timedOut = true;
      abort.abort();
    }, 12_000);
    void (async () => {
      try {
        await Promise.resolve();
        if (signal.aborted) return;
        if (requestedCallId === undefined && deferRouteSelection) {
          setClientRequestedCallId(routeRequested);
          setClientRouteResolved(true);
        }
        if (requested !== lastRequestedCallId.current) {
          const previous = lastRequestedCallId.current;
          lastRequestedCallId.current = requested;
          if (!requested && previous && saved !== previous) {
            // A soft navigation away from a saved call (for example to
            // /?new=1) reuses this mounted view. Drop only the view of that
            // call; its remembered selector and server record stay intact.
            audio.current?.pause();
            setSubmission(null);
            setProgress(null);
            setPlan(null);
            setConsentedSubmissionId(null);
            setPlanRequiresAction(false);
            setResult(null);
            setSavedCallNeedsSession(false);
            setError("");
            setStatusIssue("");
            setMoment(null);
            setPlaybackMessage("");
            setDeleteConfirm(false);
            setDeletionOnlyId(null);
            setExistingCallEntry(null);
            quoteKey.current = "";
            requestedPlan.current = "";
            stalePlanRefresh.current = null;
          }
          if (requested) {
            setEntry(null);
            setPolicy(null);
            setAllowance(null);
            setAllowanceUnknown(true);
            setSession(false);
            setClaimAvailable(false);
            setSavedCallNeedsSession(false);
            setSubmission(null);
            setProgress(null);
            setPlan(null);
            setConsentedSubmissionId(null);
            setPlanRequiresAction(false);
            setResult(null);
            setError("");
            setStatusIssue("");
            setDeletionOnlyId(null);
            setExistingCallEntry({ submissionId: requested, state: "opening" });
            chosenId.current = "";
            quoteKey.current = "";
            requestedPlan.current = "";
            stalePlanRefresh.current = null;
          }
        }
        const seedKey = JSON.stringify([
          accessPersonId,
          accessSessionId,
          accessTenantId,
        ]);
        if (
          requested &&
          initialSavedReport?.callId === requested &&
          initialSavedReport.identityKey === seedKey &&
          accessAuthenticated === true &&
          accessStatus === "ready"
        ) {
          const seed = initialSavedReport.value;
          rememberSubmission(seed.submission.id);
          setSubmission(seed.submission);
          setProgress(seed.progress);
          setResult(seed.result);
          setExistingCallEntry({ submissionId: requested, state: "restored" });
          setSession(true);
          setError("");
          return;
        }
        let config: Entry | null = null;
        try {
          // A saved report needs its own authorised reads, not upload setup.
          // Entry and session used to add two serial network round trips here.
          if (!requested)
            config = parseEntry(await acquisition("/entry", { signal }));
        } catch (error) {
          if (!requested) throw error;
        }
        if (signal.aborted) return;
        if (config) {
          setEntry(config);
          languageCapabilities.current = config.report_languages !== undefined;
          if (
            !chosenReportLanguage.current ||
            !config.report_languages?.includes(chosenReportLanguage.current)
          ) {
            chosenReportLanguage.current =
              config.report_language_default ?? "en";
            setReportLanguage(chosenReportLanguage.current);
          }
        }
        if (!config?.enabled && !requested) return;
        const terms =
          config?.enabled && !requested
            ? parsePolicy(await acquisition("/upload-policy", { signal }))
            : null;
        let current: Record<string, unknown> | null = null;
        try {
          if (!requested)
            current = record(await acquisition("/session", { signal }));
        } catch (error) {
          if (!requested) {
            if (embedded) throw error;
            if (!(error instanceof AcquisitionError && error.status === 401))
              throw error;
          }
        }
        if (signal.aborted) return;
        if (!requested && embedded && (!current || current.state === "guest"))
          throw new AcquisitionError(401);
        if (terms) setPolicy(terms);
        setSession(current !== null);
        if (current) {
          setAllowance(parseAllowance(current.allowance));
          setAllowanceUnknown(false);
          setClaimAvailable(
            !newCall &&
              !requested &&
              (current.claim_available === true ||
                current.state === "claim_required"),
          );
          if (
            !newCall &&
            !requested &&
            (current.claim_available === true ||
              current.state === "claim_required")
          )
            return;
        }
        setAllowanceUnknown(saved !== null);
        if (saved) {
          try {
            const loaded = await acquisition(submissionPath(saved), { signal });
            if (signal.aborted) {
              if (timedOut) throw new Error("saved_call_load_timeout");
              return;
            }
            const bound = parseSubmission(loaded);
            if (bound.id !== saved) throw new Error("submission_mismatch");
            if (requested) rememberSubmission(bound.id);
            const loadedProgress = parseProgress(loaded, bound);
            // Reuse the canonical read we just verified. Polling the same call
            // again before its report added another round trip on every open.
            const ready =
              requested && loadedProgress.has_report
                ? await readSubmissionReport(bound, signal).catch(
                    (error: unknown) => {
                      // Being made again: the status checks keep reading it.
                      if (isNotReadyYet(error) && !signal.aborted) return null;
                      throw error;
                    },
                  )
                : null;
            if (signal.aborted) return;
            if (ready) setResult(ready);
            setSubmission(bound);
            setProgress(loadedProgress);
            if (requested)
              setExistingCallEntry({
                submissionId: requested,
                state: "restored",
              });
            setDeletionOnlyId(null);
          } catch (error) {
            if (signal.aborted) {
              if (timedOut) throw error;
              return;
            }
            // A retained submission can stop being readable when its
            // permission expires. Keep only the opaque selector so the owner
            // still has an explicit, server-authorized deletion path; do not
            // render or infer any private content from the failed lookup.
            if (
              error instanceof AcquisitionError &&
              error.status === 401 &&
              current === null
            ) {
              // A stale opaque selector does not prove that the saved call was
              // deleted. Keep it in local storage, but give a standalone guest
              // a clean path to upload a new call without weakening ownership
              // checks for the saved call itself.
              setSavedCallNeedsSession(true);
              setError(
                "That saved call belongs to another browser session. Sign in to recover it, or start a new call.",
              );
              if (requested)
                setExistingCallEntry({
                  submissionId: requested,
                  state: "failed",
                });
              return;
            }
            if (
              error instanceof AcquisitionError &&
              (error.status === 403 || error.status === 404)
            ) {
              // Each device keeps its own selected workspace: a link to a call
              // in another of the person's workspaces opens it there (16 Oct).
              if (requested && (await openInCallWorkspace(saved, signal))) {
                setExistingCallEntry({
                  submissionId: requested,
                  state: "opening",
                });
                return;
              }
              setDeletionOnlyId(saved);
              setError(
                "This saved call cannot be opened here. If you own it, you can still delete it.",
              );
              if (requested)
                setExistingCallEntry({
                  submissionId: requested,
                  state: "failed",
                });
              return;
            }
            throw error;
          }
        }
      } catch (error) {
        if (!signal.aborted) {
          setError(message(error));
          if (requested)
            setExistingCallEntry({
              submissionId: requested,
              state: "failed",
            });
        } else if (timedOut) {
          setError(
            "Sales XRay is taking longer than expected to load. Check again to continue your call.",
          );
          if (requested)
            setExistingCallEntry({
              submissionId: requested,
              state: "failed",
            });
        }
      } finally {
        window.clearTimeout(timeout);
      }
    })();
    return () => {
      window.clearTimeout(timeout);
      abort.abort();
    };
  }, [
    attempt,
    embedded,
    requestedCallId,
    deferRouteSelection,
    dismissedCallId,
    initialSavedReport,
    accessAuthenticated,
    accessPersonId,
    accessSessionId,
    accessStatus,
    accessTenantId,
  ]);

  useEffect(() => {
    const sync = setTimeout(
      () =>
        setPlanExpired(!!plan && plan.expires_at_epoch * 1000 <= Date.now()),
      0,
    );
    const expiry = plan
      ? setTimeout(
          () => setPlanExpired(true),
          Math.max(
            0,
            Math.min(2147483647, plan.expires_at_epoch * 1000 - Date.now()),
          ),
        )
      : undefined;
    return () => {
      clearTimeout(sync);
      if (expiry) clearTimeout(expiry);
    };
  }, [plan]);

  const getPlan = useCallback(
    async (bound: Submission, signal: AbortSignal) => {
      if (analysisWriteBlocked)
        return Promise.reject(new Error("read_only_review"));
      const language = chosenReportLanguage.current ?? "en";
      const supportsLanguage = languageCapabilities.current;
      if (!quoteKey.current) {
        // Continuation keys permit letters, numbers, underscores, dots, colons
        // and hyphens. Keep each language distinct without sending its `+`.
        const languageKey = language.replaceAll("+", "_");
        quoteKey.current = `report-plan:${bound.id}${supportsLanguage ? `:${languageKey}` : ""}`;
      }
      const quoted = parseProcessingPlan(
        await acquisition(`${submissionPath(bound.id)}/plan/quote`, {
          method: "POST",
          signal,
          headers: {
            "Idempotency-Key": quoteKey.current,
            ...(supportsLanguage ? { "Content-Type": "application/json" } : {}),
          },
          ...(supportsLanguage
            ? { body: JSON.stringify({ report_language: language }) }
            : {}),
        }),
        bound.recordingId,
      );
      if (supportsLanguage && !quoted.report_language)
        throw new Error("plan_language_unconfirmed");
      return quoted;
    },
    [analysisWriteBlocked],
  );

  const refreshStalePlan = useCallback(
    async (bound: Submission, signal: AbortSignal) => {
      if (analysisWriteBlocked) return false;
      if (stalePlanRefresh.current === bound.id) return false;
      stalePlanRefresh.current = bound.id;
      quoteKey.current = `report-plan:${crypto.randomUUID()}`;
      const next = await getPlan(bound, signal);
      if (signal.aborted) return true;
      setPlan(next);
      setPlanExpired(next.expires_at_epoch * 1000 <= Date.now());
      setPlanRequiresAction(true);
      setError("");
      setPollAttempt((n) => n + 1);
      return true;
    },
    [getPlan, analysisWriteBlocked],
  );

  const acceptPlanRequest = useCallback(
    async (bound: Submission, shown: ProcessingPlan, signal: AbortSignal) => {
      if (analysisPaused || analysisWriteBlocked) {
        setPlanRequiresAction(true);
        return;
      }
      if (shown.expires_at_epoch * 1000 <= Date.now()) {
        setPlanExpired(true);
        setPlanRequiresAction(true);
        return;
      }
      let accepted: ProcessingPlan;
      try {
        accepted = parseProcessingPlan(
          await acquisition(`${submissionPath(bound.id)}/plan`, {
            method: "POST",
            signal,
            headers: {
              "Content-Type": "application/json",
              "Idempotency-Key": `accept-plan:${shown.id}`,
            },
            body: JSON.stringify({
              plan_id: shown.id,
              plan_fingerprint: shown.plan_fingerprint,
              privacy_revision: shown.privacy_revision,
              accepted: true,
            }),
          }),
          bound.recordingId,
        );
      } catch (error) {
        // A failed response can arrive after the server accepted this exact
        // plan. Reconcile with an owner read; never restart provider work.
        const mayHaveAccepted =
          error instanceof TypeError ||
          (error instanceof AcquisitionError &&
            error.status >= 500 &&
            error.reason !== "execution_paused");
        if (signal.aborted || !mayHaveAccepted) throw error;
        try {
          const saved = await readProcessingPlan(bound, signal);
          if (
            !saved.accepted ||
            saved.id !== shown.id ||
            saved.plan_fingerprint !== shown.plan_fingerprint
          )
            throw error;
          accepted = saved;
        } catch {
          throw error;
        }
      }
      if (!signal.aborted) {
        if (
          accepted.id !== shown.id ||
          accepted.plan_fingerprint !== shown.plan_fingerprint
        )
          throw new Error("accepted_plan_mismatch");
        setPlan({
          ...accepted,
          ...(shown.report_language
            ? {
                report_language: shown.report_language,
                coaching_prompt_revision: shown.coaching_prompt_revision,
              }
            : {}),
        });
        setPlanRequiresAction(false);
        setPlanExpired(false);
        setAnalysisStart((current) =>
          current?.id === bound.id
            ? current
            : { id: bound.id, at: new Date().toISOString() },
        );
        setPollAttempt((n) => n + 1);
      }
    },
    [analysisPaused, analysisWriteBlocked],
  );

  // Recover the saved language from the immutable plan, never from today's
  // Admin default. Confirm observed processing/report progress even while the
  // original consent-bound request is pending. This read cannot create a quote.
  useEffect(() => {
    if (
      !submission ||
      !entry?.report_languages ||
      (consentedSubmissionId === submission.id &&
        !progress?.automatic_progression &&
        !result?.runId)
    )
      return;
    const abort = new AbortController();
    const bound = submission;
    void (async () => {
      try {
        const saved = parseProcessingPlan(
          await acquisition(`${submissionPath(bound.id)}/plan`, {
            signal: abort.signal,
          }),
          bound.recordingId,
        );
        if (!abort.signal.aborted)
          setPlan((current) => {
            if (!current) return saved;
            // An owner read may confirm an acceptance whose response was lost.
            // Never overwrite a different plan, or demote known acceptance.
            return current.id === saved.id &&
              current.plan_fingerprint === saved.plan_fingerprint &&
              (!current.accepted || saved.accepted)
              ? saved
              : current;
          });
      } catch {
        // A legacy call may have no plan. Progress/report verification remains
        // authoritative, and no inferred language label is shown.
      }
    })();
    return () => abort.abort();
  }, [
    submission,
    entry?.report_languages,
    consentedSubmissionId,
    progress?.automatic_progression,
    result?.runId,
  ]);

  useEffect(() => {
    if (!submission || result || review.requested) return;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const bound = submission;
    // A retry keeps counting, so its card stays until a check succeeds.
    let failures =
      statusMissRef.current.id === bound.id ? statusMissRef.current.count : 0;
    const countMisses = (count: number, card: boolean) => {
      failures = count;
      statusMissRef.current = { id: bound.id, count };
      setStatusCard(card);
    };
    // "Not ready yet" answers in a row (see RERUN_RETRY_MS), and since when.
    let notReady = 0;
    let notReadySince: number | null = null;
    // A check that fell due while the page was hidden runs when it's back.
    let due = false;
    const later = (ms: number) => {
      timer = setTimeout(() => {
        if (document.visibilityState === "hidden") due = true;
        else void poll();
      }, ms);
    };
    const resume = () => {
      if (!due || abort.signal.aborted || document.visibilityState === "hidden")
        return;
      due = false;
      // Someone back on the page gets a fresh wait.
      notReady = 0;
      notReadySince = null;
      void poll();
    };
    document.addEventListener("visibilitychange", resume);
    async function poll() {
      try {
        const observed = await observeSubmission(bound, abort.signal);
        if (abort.signal.aborted) return;
        notReady = 0;
        notReadySince = null;
        const next = observed.progress;
        setProgress(next);
        setStatusIssue("");
        countMisses(0, false);
        if (observed.result) {
          setResult(observed.result);
          setError("");
          setExistingCallEntry({
            submissionId: bound.id,
            state: "restored",
          });
          return;
        }
        if (!next.has_report)
          setExistingCallEntry({
            submissionId: bound.id,
            state: "restored",
          });
        if (
          next.local_state === "failed" ||
          next.local_state === "cancelled" ||
          ["held", "cancelled", "completed"].includes(next.state)
        ) {
          const paused =
            next.state === "held" ||
            next.stages.some((stage) => stage.state === "uncertain");
          if (paused) setError(pausedFailureMessage(next.failure_code));
          // A failed run the server lets you retry is said once, in the panel
          // ("Analysis failed" with its Try again), not again in a corner card.
          else if (!(next.run_state === "failed" && next.retry_available))
            setError(
              "This analysis needs attention. Your call is saved; completed work remains available.",
            );
          setExistingCallEntry({
            submissionId: bound.id,
            state: "restored",
          });
          return;
        }
      } catch (error) {
        if (abort.signal.aborted) return;
        if (isNotReadyYet(error)) {
          const now = Date.now();
          notReadySince ??= now;
          // The screen keeps its last confirmed status: no card, no new words.
          if (now - notReadySince < RERUN_PATIENCE_MS) {
            later(
              RERUN_RETRY_MS[Math.min(notReady++, RERUN_RETRY_MS.length - 1)],
            );
            return;
          }
        }
        const misses = failures + 1;
        // Only blips wait for the corner card; anything else shows it at once.
        countMisses(
          misses,
          !isStatusBlip(error) || misses >= STATUS_CARD_AFTER,
        );
        setStatusIssue(message(error));
        // No retry changes a final answer. A call still opening from its link
        // also stops after three misses, so its recovery view can take over.
        if (
          isFinalStatusAnswer(error) ||
          (misses >= STATUS_CARD_AFTER && entryOpening.current === bound.id)
        ) {
          setExistingCallEntry({
            submissionId: bound.id,
            state: "failed",
          });
          return;
        }
        // A call on screen keeps its last confirmed steps and is never given
        // up on; after three misses the corner card offers a retry now.
      }
      if (!abort.signal.aborted)
        later(STATUS_RETRY_MS[Math.min(failures, STATUS_RETRY_MS.length - 1)]);
    }
    if (document.visibilityState === "hidden") due = true;
    else void poll();
    return () => {
      abort.abort();
      document.removeEventListener("visibilitychange", resume);
      if (timer) clearTimeout(timer);
    };
  }, [submission, result, pollAttempt, review.requested, rootAnalysisState]);

  // Automatic acceptance is bound to the upload just consented to in this
  // mounted page. Restoring or refreshing a call never recreates that consent.
  const localProcessingState = progress?.local_state;
  const automaticProgression = progress?.automatic_progression;
  const publishedReport = progress?.has_report;
  const processingState = progress?.state;
  const processingTerminal = ["held", "cancelled", "completed"].includes(
    processingState ?? "",
  );
  // Quote completion must consult the current write gates, not those from
  // before a slow request. A blocked quote keeps the explicit continue action.
  const acceptQuotedPlan = useEffectEvent(acceptPlanRequest);
  const refreshQuotedPlan = useEffectEvent(refreshStalePlan);
  useEffect(() => {
    // End the pending flow when its consent binding ends or its report arrives.
    // Ordinary progress/availability updates must not orphan a dispatched quote.
    return () => automaticPlanController.current?.abort();
  }, [submission?.id, consentedSubmissionId, result?.runId]);
  useEffect(() => {
    if (
      !submission ||
      result ||
      publishedReport ||
      localProcessingState !== "completed" ||
      automaticProgression ||
      processingTerminal ||
      consentedSubmissionId !== submission.id ||
      planRequiresAction ||
      analysisPaused ||
      analysisWriteBlocked ||
      requestedPlan.current === submission.id
    )
      return;
    const abort = new AbortController();
    const bound = submission;
    automaticPlanController.current = abort;
    requestedPlan.current = bound.id;
    void (async () => {
      try {
        const approved = await getPlan(bound, abort.signal);
        if (abort.signal.aborted) return;
        setPlan(approved);
        setPlanExpired(approved.expires_at_epoch * 1000 <= Date.now());
        if (
          approved.report_language &&
          approved.report_language !== chosenReportLanguage.current
        ) {
          setPlanRequiresAction(true);
          return;
        }
        await acceptQuotedPlan(bound, approved, abort.signal);
      } catch (error) {
        if (abort.signal.aborted) return;
        if (
          error instanceof AcquisitionError &&
          error.reason === "plan_stale"
        ) {
          try {
            if (await refreshQuotedPlan(bound, abort.signal)) return;
          } catch (refreshError) {
            if (!abort.signal.aborted) {
              setPlanRequiresAction(true);
              setError(message(refreshError));
            }
            return;
          }
        }
        if (!abort.signal.aborted) {
          setPlanRequiresAction(true);
          setError(message(error));
        }
      }
    })();
  }, [
    analysisPaused,
    analysisWriteBlocked,
    getPlan,
    consentedSubmissionId,
    planRequiresAction,
    submission,
    result,
    localProcessingState,
    automaticProgression,
    publishedReport,
    processingTerminal,
  ]);

  function choose(next: File | undefined) {
    if (!next || inFlight.current || submission) return;
    if (uploadUnresolved && next !== file) {
      setError("Check the current upload before choosing another recording.");
      return;
    }
    setError("");
    setDeleted(false);
    clearConsent();
    setConsentedSubmissionId(null);
    setPlanRequiresAction(false);
    const refusal = policy
      ? fileRefusal(next, policy.maximum_file_bytes)
      : FILE_REFUSED;
    if (refusal) {
      setError(refusal);
      setLocalValidationError(true);
      return;
    }
    setLocalValidationError(false);
    if (pending) pending.selectFile(next);
    else {
      chosenId.current = crypto.randomUUID();
      if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
      previewUrl.current = URL.createObjectURL(next);
      setLocalAudioUrl(previewUrl.current);
      setLocalFile(next);
      setLocalStagedFiles((current) =>
        current.some((candidate) => candidate === next)
          ? current
          : [...current, next],
      );
    }
  }

  function addFiles(nextFiles: FileList | File[]) {
    if (inFlight.current || submission || !policy || uploadUnresolved) return;
    const candidates = Array.from(nextFiles);
    const refusals = candidates
      .map((candidate) => fileRefusal(candidate, policy.maximum_file_bytes))
      .filter((refusal): refusal is string => refusal !== null);
    const valid = candidates.filter(
      (candidate) => !fileRefusal(candidate, policy.maximum_file_bytes),
    );
    const hasInvalidFiles = refusals.length > 0;
    if (valid.length === 0) {
      if (hasInvalidFiles) {
        setError(refusals[0]);
        setLocalValidationError(true);
      }
      return;
    }
    if (pending) pending.addFiles(valid);
    else
      setLocalStagedFiles((current) => [
        ...current,
        ...valid.filter((candidate) => !current.includes(candidate)),
      ]);
    if (!file) choose(valid[0]);
    if (hasInvalidFiles) {
      setError(refusals[0]);
      setLocalValidationError(true);
    }
  }

  function removeStagedFile(removed: File) {
    if (inFlight.current || submission || uploadUnresolved) return;
    const remaining = stagedFiles.filter((candidate) => candidate !== removed);
    if (file === removed) {
      if (remaining.length > 0) choose(remaining[0]);
      else reset();
    }
    if (pending) pending.removeFile(removed);
    else setLocalStagedFiles(remaining);
  }

  // A recording chosen on Reports' "Make your next call better." screen
  // (Reports V4, 13 Nov 2026) joins this selection once the limits are known,
  // exactly as one chosen here: the same checks, consent and Analyse.
  const addHanded = useRef<(files: File[]) => void>(() => {});
  useEffect(() => {
    addHanded.current = addFiles;
  });
  useEffect(() => {
    if (!policy || embedded) return;
    const handed = takeHandedRecordings();
    if (handed.length) addHanded.current(handed);
  }, [policy, embedded]);

  async function operation(
    label: string,
    task: (signal: AbortSignal) => Promise<void>,
  ) {
    if (inFlight.current) return;
    inFlight.current = true;
    controller.current = new AbortController();
    setBusy(label);
    setError("");
    try {
      await task(controller.current.signal);
    } catch (error) {
      if (active.current && !controller.current.signal.aborted)
        setError(message(error));
    } finally {
      inFlight.current = false;
      if (active.current) setBusy("");
    }
  }

  // Owner 18 Oct: pointer scores land a few minutes after the report. While
  // the server says "scoring", re-read the call quietly and swap the scores in.
  // Its Brain 4.0 read (the 18 skills) lands seconds after the scores, so keep
  // re-reading a little longer until it is in (Dipak, 11 Dec: 27 still showed).
  const reportStructure = result?.report.structure;
  const waitingFor = brain4Pending(reportStructure)
    ? "brain4"
    : scoringPending(reportStructure)
      ? "scores"
      : null;
  const scoringRunId = result && waitingFor ? result.runId : null;
  useEffect(() => {
    if (!submission || !scoringRunId || !waitingFor || review.requested) return;
    const abort = new AbortController();
    const bound = submission;
    // The 18-skill read queues and retries for up to 15 minutes (BRAIN4ALL).
    const [every, most] = waitingFor === "scores" ? [45_000, 20] : [20_000, 45];
    let tries = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = async () => {
      tries += 1;
      try {
        const observed = await observeSubmission(bound, abort.signal);
        if (abort.signal.aborted) return;
        const next = observed.result;
        const waiting =
          waitingFor === "scores"
            ? scoringPending(next?.report.structure)
            : brain4Pending(next?.report.structure);
        if (next && (waitingFor === "brain4" || !waiting)) {
          setResult((current) =>
            current &&
            bindingRef.current === bound.id &&
            current.runId === next.runId
              ? { ...current, report: next.report }
              : current,
          );
          if (!waiting) return;
        }
      } catch {
        if (abort.signal.aborted) return;
      }
      if (tries < most) timer = setTimeout(() => void check(), every);
    };
    timer = setTimeout(() => void check(), every);
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [submission, scoringRunId, waitingFor, review.requested]);

  // Owner 18 Oct: a call without a name is named from its report summary
  // (company, person or topic) the first time its owner opens the report.
  // Only an unnamed call (revision 0) is named, once; a cleared name stays.
  const autoTitled = useRef<string | null>(null);
  // Never "Untitled call" (orchestrator, 18 Oct): the summary, else the
  // report's outcome, else the call's time and length.
  const callStartedAt = progress?.stage_progress?.find(
    (row) => row.stage === "C0",
  )?.started_at;
  const computedTitle = useMemo(
    () =>
      result
        ? (autoCallTitle(result.report.summary) ??
          fallbackCallTitle({
            outcomeKind: result.report.overview?.outcome?.kind ?? null,
            startedAt: callStartedAt ? new Date(callStartedAt) : new Date(),
            durationMs: result.transcript.duration_ms,
          }))
        : null,
    [result, callStartedAt],
  );
  const autoTitle =
    result && result.claimed && result.label?.revision === 0
      ? computedTitle
      : null;
  // Home's "Pick up where you left off" (owner, 27 Oct 2026): the Report this
  // person opened last, kept on this device only.
  const pickUpId = result && submission ? submission.id : null;
  const pickUpName = result
    ? callTitle(result.label ?? null, computedTitle ?? "Saved call")
    : null;
  const pickUpPerson = access?.context?.personId ?? null;
  const pickUpTenant = access?.context?.tenantId ?? null;
  useEffect(() => {
    if (!pickUpId || !pickUpName || !pickUpPerson || !pickUpTenant) return;
    rememberOpened({
      kind: "call",
      id: pickUpId,
      name: pickUpName,
      person: pickUpPerson,
      tenant: pickUpTenant,
    });
  }, [pickUpId, pickUpName, pickUpPerson, pickUpTenant]);
  useEffect(() => {
    if (!submission || !autoTitle || review.requested) return;
    if (autoTitled.current === submission.id) return;
    autoTitled.current = submission.id;
    const bound = submission.id;
    // Not aborted on re-render: the one try finishes and applies only to
    // the call still on screen.
    renameCall(bound, autoTitle, 0)
      .then((label) =>
        setResult((current) =>
          current && bindingRef.current === bound
            ? { ...current, label }
            : current,
        ),
      )
      .catch(() => {
        // Best effort: a competing name or a reader who is not the owner
        // keeps what the server has.
      });
  }, [submission, autoTitle, review.requested]);

  function chooseEarlierReport(choice: "view" | "analyse" | "dismiss") {
    earlierReportChoice.current?.(choice);
  }

  async function upload(resumed = false) {
    if (analysisWriteBlocked || !file || !policy || !consentCurrent) return;
    if (access?.requestAnalysisAccess && !access.requestAnalysisAccess()) {
      // Continue after sign-in or details; a resumed click never re-arms,
      // so a still-refused account cannot loop.
      if (!resumed && pending?.selection?.intentId && consentedPolicySha)
        rememberAnalyseClick(pending.selection.intentId, consentedPolicySha);
      else forgetAnalyseClick();
      return;
    }
    forgetAnalyseClick();
    if (!session && !token) return;
    if (embedded && !session) return;
    const selected = file;
    const resume =
      uploadSnapshot.phase === "interrupted" &&
      uploadStore?.fileFor(uploadSnapshot.intentId) === selected
        ? uploadSnapshot
        : null;
    const id =
      resume?.intentId ?? pending?.selection?.intentId ?? chosenId.current;
    if (!id) return;
    const uploadMeta = {
      intentId: id,
      fileName: selected.name,
      totalBytes: selected.size,
      reportLanguage:
        resume?.reportLanguage ??
        (entry?.report_languages ? reportLanguage : null),
      homeHref: resume?.homeHref ?? newCallHref(homeHref),
      sourceSha256: resume?.sourceSha256 ?? null,
    } as const;
    const rootOwned = Boolean(uploadStore && !embedded);
    // Everything the analysis start may use is fixed by this click.
    const clickLanguage =
      uploadMeta.reportLanguage ?? chosenReportLanguage.current ?? "en";
    const clickSupportsLanguage = languageCapabilities.current;
    const clickPaused = analysisPaused;
    const clickPolicySha = consentedPolicySha ?? "";
    let sentSha = "";
    const send = async (signal: AbortSignal) => {
      if (!session) {
        try {
          const issued = record(
            await acquisition("/session", {
              method: "POST",
              signal,
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ challenge_token: token }),
            }),
          );
          if (signal.aborted) throw new Error("upload_cancelled");
          if (active.current) {
            setSession(true);
            setAllowance(parseAllowance(issued.allowance));
            setAllowanceUnknown(false);
          }
        } finally {
          if (!signal.aborted && active.current) {
            setToken("");
            setCheckKey((key) => key + 1);
          }
        }
      }
      const digest = await crypto.subtle.digest(
        "SHA-256",
        await selected.arrayBuffer(),
      );
      if (signal.aborted) throw new Error("upload_cancelled");
      const sha = Array.from(new Uint8Array(digest), (n) =>
        n.toString(16).padStart(2, "0"),
      ).join("");
      uploadStore?.sourceDigest(id, sha);
      sentSha = sha;
      setNewCallRequested(false);
      const outcome = await sendSource({
        id,
        file: selected,
        sha,
        policySha: policy.policy_sha256,
        uploadConsent: {
          accepted: consentCurrent,
          policySha256: consentedPolicySha ?? "",
        },
        signal,
        onPut: () => uploadStore?.markSending(id),
      });
      const bound = outcome.bound;
      const recoveredProgress = outcome.recovered
        ? parseProgress(outcome.raw, bound)
        : null;
      // GET progress does not include allowance. Refresh it from its authority,
      // never subtract an estimated duration locally or reuse a pre-upload value.
      const allowanceSource = outcome.recovered
        ? record(await acquisition("/session", { signal }))
        : outcome.raw;
      if (signal.aborted) throw new Error("upload_cancelled");
      if (active.current) {
        setAllowance(parseAllowance(allowanceSource.allowance));
        setAllowanceUnknown(false);
        if (recoveredProgress) setProgress(recoveredProgress);
        setSubmission(bound);
        setFileSentAs({ file: selected, callId: bound.id });
        clearConsent();
        // With a root store the start below is the single owner; the mounted
        // auto-acceptance effect stays reserved for the embedded learner.
        if (!rootOwned) setConsentedSubmissionId(bound.id);
        setPlanRequiresAction(false);
        setError("");
      }
      // The recording is this call's now, so New analysis never offers it
      // again: here, or after leaving and coming back (U2).
      pending?.removeFile(selected);
      return outcome;
    };
    const start = async (
      outcome: Awaited<ReturnType<typeof send>>,
      signal: AbortSignal,
      onPhase: (phase: "checking" | "starting") => void,
    ): Promise<AnalysisStartSettled> => {
      const earlierReportId = outcome.bound.earlierReportSubmissionId;
      if (earlierReportId) {
        const choice = await new Promise<"view" | "analyse" | "dismiss">(
          (resolve) => {
            const settle = (choice: "view" | "analyse" | "dismiss") => {
              signal.removeEventListener("abort", dismiss);
              earlierReportChoice.current = null;
              if (active.current) setEarlierReportSubmissionId(null);
              resolve(choice);
            };
            const dismiss = () => settle("dismiss");
            // The store survives navigation; a dialog requires its original view.
            if (!active.current || signal.aborted) return dismiss();
            earlierReportChoice.current = settle;
            signal.addEventListener("abort", dismiss, { once: true });
            setEarlierReportSubmissionId(earlierReportId);
          },
        );
        if (signal.aborted || choice !== "analyse")
          return {
            state: "needs_action",
            message: "Your recording is saved. Analysis has not started.",
          };
      }
      const started = await startAnalysis(
        {
          bound: outcome.bound,
          sourceSha256: sentSha,
          policySha256: clickPolicySha,
          reportLanguage: clickLanguage,
          supportsLanguage: clickSupportsLanguage,
          paused: clickPaused,
        },
        signal,
        onPhase,
      );
      if (started.kind === "needs_action")
        return { state: "needs_action", message: started.message };
      if (started.plan && active.current && !signal.aborted)
        setPlan(started.plan);
      if (active.current && !signal.aborted)
        setAnalysisStart({
          id: outcome.bound.id,
          at: new Date().toISOString(),
        });
      return { state: "accepted" };
    };

    if (uploadStore && !embedded) {
      if (inFlight.current) return;
      if (access) uploadStore.observeAccount(access);
      inFlight.current = true;
      // The chosen file's wave glides into the panel that sends it.
      await withWaveMorph(() => setBusy("Preparing private upload…"));
      setError("");
      try {
        await uploadStore.run(uploadMeta, selected, send, start);
      } catch (error) {
        if (active.current) {
          setError(
            error instanceof UploadInProgressError
              ? "Another recording is still uploading. Check its upload status before continuing."
              : message(error),
          );
        }
      } finally {
        inFlight.current = false;
        if (active.current) setBusy("");
      }
      return;
    }

    await operation("Preparing private upload…", async (signal) => {
      await send(signal);
    });
  }

  const uploadRef = useRef(upload);
  const resumeFired = useRef(false);
  useEffect(() => {
    uploadRef.current = upload;
  });
  useEffect(() => {
    if (
      !readyToResume({
        armed: resumeArmed,
        consent: consentCurrent,
        hasFile: Boolean(file),
        busy: Boolean(busy),
        submitted: Boolean(submission),
        signedIn: Boolean(session || token),
        accessStatus,
      })
    )
      return;
    if (resumeFired.current) return;
    resumeFired.current = true;
    queueMicrotask(() => setResumeArmed(false));
    void uploadRef.current(true);
  }, [
    resumeArmed,
    consentCurrent,
    file,
    busy,
    submission,
    session,
    token,
    accessStatus,
  ]);

  function settleStartNotice() {
    if (
      rootAnalysisState === "needs_action" &&
      uploadSnapshot.phase === "saved"
    )
      uploadStore?.settle(uploadSnapshot.intentId);
  }

  async function approvePlan() {
    if (
      analysisWriteBlocked ||
      analysisPaused ||
      rootStartPending ||
      !submission ||
      !plan ||
      plan.expires_at_epoch * 1000 <= Date.now()
    ) {
      if (plan && plan.expires_at_epoch * 1000 <= Date.now())
        setPlanExpired(true);
      return;
    }
    const bound = submission;
    const shown = plan;
    settleStartNotice();
    await operation("Starting your report…", async (signal) => {
      try {
        await acceptPlanRequest(bound, shown, signal);
      } catch (error) {
        if (
          error instanceof AcquisitionError &&
          error.reason === "plan_stale"
        ) {
          if (await refreshStalePlan(bound, signal)) return;
        }
        throw error;
      }
    });
  }

  async function freshPlan() {
    if (
      !submission ||
      analysisPaused ||
      analysisWriteBlocked ||
      rootStartPending
    )
      return;
    const bound = submission;
    await operation("Checking available analysis…", async (signal) => {
      settleStartNotice();
      quoteKey.current = `report-plan:${crypto.randomUUID()}`;
      const next = await getPlan(bound, signal);
      if (!signal.aborted) {
        setPlan(next);
        setPlanExpired(next.expires_at_epoch * 1000 <= Date.now());
        setPlanRequiresAction(true);
        setPollAttempt((n) => n + 1);
      }
    });
  }

  async function retryAnalysis() {
    if (
      !submission ||
      analysisPaused ||
      analysisWriteBlocked ||
      rootStartPending ||
      result ||
      progress?.local_state !== "completed" ||
      processingTerminal
    )
      return;
    const bound = submission;
    await operation("Starting your report…", async (signal) => {
      settleStartNotice();
      // Retry the same quote/acceptance identity. Creating a new attempt or
      // recovering held provider work remains a separate server decision.
      if (plan?.accepted) {
        setPollAttempt((n) => n + 1);
        return;
      }
      if (plan && plan.expires_at_epoch * 1000 <= Date.now())
        quoteKey.current = `report-plan:${crypto.randomUUID()}`;
      const shown =
        plan && plan.expires_at_epoch * 1000 > Date.now()
          ? plan
          : await getPlan(bound, signal);
      if (signal.aborted) return;
      setPlan(shown);
      setPlanExpired(shown.expires_at_epoch * 1000 <= Date.now());
      if (
        shown.report_language &&
        chosenReportLanguage.current &&
        shown.report_language !== chosenReportLanguage.current
      ) {
        setPlanRequiresAction(true);
        return;
      }
      try {
        await acceptPlanRequest(bound, shown, signal);
        if (!signal.aborted) setError("");
      } catch (error) {
        if (
          error instanceof AcquisitionError &&
          error.reason === "plan_stale"
        ) {
          if (await refreshStalePlan(bound, signal)) return;
        }
        setPlanRequiresAction(true);
        throw error;
      }
    });
  }

  function reset(options?: {
    preserveSavedSubmission?: boolean;
    preserveQueuedFiles?: boolean;
  }) {
    if (inFlight.current || uploadUnresolved) return;
    const queuedForNext = options?.preserveQueuedFiles
      ? stagedFiles.filter((candidate) => candidate !== file)
      : [];
    if (activeRequestedCallId) setDismissedCallId(activeRequestedCallId);
    setExistingCallEntry(null);
    audio.current?.pause();
    if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
    previewUrl.current = "";
    setLocalFile(null);
    if (pending) pending.clearFiles();
    else setLocalStagedFiles([]);
    setPrivacyOpen(null);
    setLocalValidationError(false);
    setLocalAudioUrl("");
    setSubmission(null);
    setProgress(null);
    setStatusIssue("");
    setPlan(null);
    setResult(null);
    clearConsent();
    setConsentedSubmissionId(null);
    setPlanRequiresAction(false);
    setSavedCallNeedsSession(false);
    stalePlanRefresh.current = null;
    setMoment(null);
    setPlaybackMessage("");
    setError("");
    setDeleteConfirm(false);
    setDeletionOnlyId(null);
    chosenId.current = "";
    requestedPlan.current = "";
    quoteKey.current = "";
    clearRequestedSubmission();
    if (!options?.preserveSavedSubmission) rememberSubmission(null);
    if (input.current) input.current.value = "";
    if (queuedForNext.length > 0) {
      if (pending) pending.addFiles(queuedForNext);
      else {
        setLocalStagedFiles(queuedForNext);
        setLocalFile(queuedForNext[0]);
        previewUrl.current = URL.createObjectURL(queuedForNext[0]);
        setLocalAudioUrl(previewUrl.current);
        chosenId.current = crypto.randomUUID();
      }
    }
  }

  function startAnotherCall() {
    if (inFlight.current || uploadUnresolved) return;
    if (uploadSnapshot.phase === "saved")
      uploadStore?.settle(uploadSnapshot.intentId);
    reset({ preserveSavedSubmission: true, preserveQueuedFiles: true });
    setNewCallRequested(true);
    // Re-read entry/session without racing an older saved-call lookup.
    setAttempt((n) => n + 1);
  }

  // + → Add a call on this very page is a link to the page's own address,
  // which the router ignores, so a report shown here in place stayed and the
  // tap did nothing (3 Nov 2026 regression, U3). The page starts the new call
  // itself then, as "Analyse another call" does.
  const startAnotherCallFromLink = useEffectEvent((href: string) => {
    if (
      submission &&
      !activeRequestedCallId &&
      linksToThisNewCall(href, submission.id)
    )
      startAnotherCall();
  });
  useEffect(() => {
    if (embedded) return;
    const follow = (event: MouseEvent) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey) return;
      if (event.shiftKey || event.altKey) return;
      const link =
        event.target instanceof Element
          ? event.target.closest("a[href]")
          : null;
      if (!(link instanceof HTMLAnchorElement) || link.target === "_blank")
        return;
      startAnotherCallFromLink(link.href);
    };
    // Capture: seen before the link's own handler closes the sheet around it.
    document.addEventListener("click", follow, true);
    return () => document.removeEventListener("click", follow, true);
  }, [embedded]);

  function forgetSavedCall() {
    if (inFlight.current) return;
    if (activeRequestedCallId) setDismissedCallId(activeRequestedCallId);
    setExistingCallEntry(null);
    rememberSubmission(null);
    clearRequestedSubmission();
    setDeletionOnlyId(null);
    setDeleteConfirm(false);
    setError("");
    chosenId.current = "";
  }

  async function claim() {
    if (analysisWriteBlocked) return;
    await operation("Saving with your account…", async (signal) => {
      const claimed = record(
        await acquisition("/claim", { method: "POST", signal }),
      );
      if (claimed.state !== "claimed") throw new Error("claim_unconfirmed");
      if (!signal.aborted) {
        setAllowance(parseAllowance(claimed.allowance));
        setAllowanceUnknown(false);
        setClaimAvailable(false);
        setSession(true);
        setResult(null);
        setAttempt((n) => n + 1);
      }
    });
  }

  async function erase() {
    const deletionId = submission?.id ?? deletionOnlyId;
    if (analysisWriteBlocked || !deletionId || !deleteConfirm) return;
    await operation("Deleting this call…", async (signal) => {
      const deleted = record(
        await acquisition(submissionPath(deletionId), {
          method: "DELETE",
          signal,
          headers: { "Idempotency-Key": `delete:${deletionId}` },
        }),
      );
      if (
        typeof deleted.id !== "string" ||
        !["deleting", "deleted"].includes(String(deleted.state)) ||
        (submission !== null && deleted.id !== submission.recordingId)
      )
        throw new Error("delete_unconfirmed");
      if (!signal.aborted) {
        inFlight.current = false;
        clearCallFacts(deletionId);
        clearSpeakerProfiles(deletionId);
        clearPromisesDone(deletionId);
        reset();
        setDeleted(true);
      }
    });
  }

  async function downloadReport() {
    if (!submission) return;
    const bound = submission;
    await operation("Preparing your report download…", async (signal) => {
      const response = await fetch(
        `${ACQUISITION}${submissionPath(bound.id)}/report.docx`,
        {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
          redirect: "error",
          signal,
          headers: {
            accept:
              "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          },
        },
      );
      if (!response.ok) throw new AcquisitionError(response.status);
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `sales-xray-${bound.id}.docx`;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
    });
  }

  /* One media session: pressing the control of the clip that is playing now
     pauses the same audio element, and pressing it again resumes in place. */
  function toggleActiveClip(range: { start_ms: number; end_ms: number }) {
    const player = audio.current;
    if (!player) return false;
    const nowMs = player.currentTime * 1000;
    const action = clipPressAction(range, {
      paused: player.paused,
      currentTimeMs: nowMs,
      activeRange: moment,
    });
    if (action === "pause") {
      player.pause();
      setPlaybackMessage(`Paused at ${formatClock(nowMs)}`);
      return true;
    }
    if (action === "resume") {
      void player
        .play()
        .catch(() =>
          setPlaybackMessage(
            "Press play in the audio controls to hear this moment.",
          ),
        );
      return true;
    }
    return false;
  }

  function seek(evidence: ReportEvidence) {
    if (!audio.current || !result) return;
    if (toggleActiveClip(evidence)) return;
    seekTo(evidence);
  }

  /** Plays the whole recording on from a chosen time (the call map). */
  function playFrom(ms: number) {
    if (!audio.current || !result) return;
    setMoment(null);
    audio.current.currentTime = Math.max(0, ms) / 1000;
    void audio.current
      .play()
      .catch(() =>
        setPlaybackMessage(
          "Press play in the audio controls to hear this moment.",
        ),
      );
  }

  /** A plain transcript seek: always starts the chosen segment. */
  function seekTo(evidence: ReportEvidence) {
    if (!audio.current || !result) return;
    // An invalid or empty interval stays readable but is never played.
    if (!isPlayableRange(evidence.start_ms, evidence.end_ms)) {
      setPlaybackMessage("This excerpt has no playable time range.");
      return;
    }
    setMoment(evidence);
    setPlaybackMessage(
      `Selected ${formatClipRange(evidence.start_ms, evidence.end_ms)}`,
    );
    audio.current.currentTime = evidence.start_ms / 1000;
    void audio.current
      .play()
      .catch(() =>
        setPlaybackMessage(
          "Press play in the audio controls to hear this moment.",
        ),
      );
  }

  function seekWithContext(selection: ContextualSourcePlayback, title: string) {
    if (!audio.current || !result) return;
    const verified = revalidateContextualSourcePlayback(
      selection,
      result.report,
      result.transcript,
    );
    if (!verified) {
      setPlaybackMessage(
        "This transcript context no longer matches the saved report. Use the saved evidence clip instead.",
      );
      return;
    }
    const { start_ms: startMs, end_ms: endMs } = verified.playback_range;
    if (!isPlayableRange(startMs, endMs)) {
      setPlaybackMessage("This excerpt has no playable time range.");
      return;
    }
    if (toggleActiveClip(verified.playback_range)) return;
    setMoment(verified.playback_range);
    setPlaybackMessage(
      `Playing with context · ${formatClipRange(startMs, endMs)} · ${title}`,
    );
    audio.current.currentTime = startMs / 1000;
    void audio.current
      .play()
      .catch(() =>
        setPlaybackMessage(
          "Press play in the audio controls to hear this contextual clip.",
        ),
      );
  }

  if (
    (review.requested && !review.frame) ||
    (review.localRequested && !review.localFrame)
  ) {
    const reviewStatus = (
      <section className="panel" role="status">
        <h1>
          {review.localRequested
            ? "Opening browser-local state"
            : "Opening observed service state"}
        </h1>
        <p>{review.message || "Verifying live access…"}</p>
        <a data-sx-feature="analysis_studio_review_controls" href="/__review/">
          Review controls
        </a>
        {activeRequestedCallId && (
          <Link
            data-sx-feature="analysis_studio_open_the_live_call"
            href={callHref(activeRequestedCallId, homeHref)}
          >
            Open the live call
          </Link>
        )}
      </section>
    );
    return embedded ? (
      reviewStatus
    ) : (
      <AcquisitionShell
        active={activeRequestedCallId ? "calls" : "analyse"}
        authenticated={access?.authenticated === true}
        homeHref={homeHref}
      >
        {reviewStatus}
      </AcquisitionShell>
    );
  }
  // Only display inputs are substituted. Historical data never enters the
  // operational React state, consent, approval or job controller above.
  return renderWorkspace({
    submission: review.frame?.submission ?? submission,
    progress: review.frame?.progress ?? progress,
    result: review.frame ? null : result,
    plan: review.frame ? null : plan,
    busy: review.frame
      ? ""
      : uploadMatchesCurrentView && uploadSnapshot.phase === "preparing"
        ? "Preparing private upload…"
        : uploadMatchesCurrentView && uploadSnapshot.phase === "uploading"
          ? "Uploading privately…"
          : rootAnalysisState === "checking"
            ? "Checking your recording…"
            : rootAnalysisState === "starting"
              ? "Starting analysis…"
              : busy,
    error: review.frame
      ? pausedFailureMessage(review.frame.progress.failure_code)
      : localObservation?.phase === "upload.validation.error"
        ? FILE_REFUSED
        : rootAnalysisState === "needs_action" &&
            !plan?.accepted &&
            !progress?.automatic_progression &&
            !result
          ? rootAnalysisMessage
          : error,
    statusIssue: review.frame ? "" : statusIssue,
    requestedCallEntryState: review.frame
      ? "restored"
      : requestedCallEntryState,
  });

  function renderWorkspace({
    submission,
    progress,
    result,
    plan,
    busy,
    error,
    statusIssue,
    requestedCallEntryState,
  }: {
    submission: Submission | null;
    progress: Progress | null;
    result: Result | null;
    plan: ProcessingPlan | null;
    busy: string;
    error: string | AcquisitionError;
    statusIssue: string | AcquisitionError;
    requestedCallEntryState: "opening" | "restored" | "failed" | null;
  }) {
    if (entry && !entry.enabled && requestedCallEntryState === null) {
      const fallback = <CallStudio variant="embedded" homeHref={homeHref} />;
      return embedded ? (
        fallback
      ) : (
        <AcquisitionShell
          active={activeRequestedCallId ? "calls" : "analyse"}
          authenticated={access?.authenticated === true}
          homeHref={homeHref}
          allowance={allowance}
        >
          {fallback}
        </AcquisitionShell>
      );
    }
    // Held back for the reveal's beat: the panel shows "Your report is ready".
    const report = revealing ? undefined : result?.report;
    const reportReady = Boolean(report);
    const processingNeedsAttention = projectProcessing(
      progress,
      false,
    ).attention;
    const canReviewHeldPlan =
      !error &&
      progress?.state === "held" &&
      progress.local_state === "completed" &&
      latestStage(progress, "C2")?.state === "completed";
    const waitingForApproval = Boolean(
      !rootStartPending &&
        rootAnalysisState !== "accepted" &&
        !plan?.accepted &&
        !progress?.automatic_progression &&
        progress?.local_state === "completed" &&
        !processingNeedsAttention &&
        !progress?.has_report &&
        consentedSubmissionId !== submission?.id,
    );
    const processingProjection = projectProcessing(
      progress,
      waitingForApproval,
    );
    const { consent, showProgress } = planView(plan, progress);
    const visibleError =
      error ||
      (statusCard ? statusIssue : "") ||
      (pending?.accountChanged
        ? "Your account or workspace changed. Choose your audio files again."
        : "");
    const source = submission
      ? `${ACQUISITION}${submissionPath(submission.id)}/source`
      : audioUrl;
    const audioPlayer = !reportReady ? (
      <audio
        data-sx-feature="analysis_studio_audio"
        ref={audio}
        src={source || undefined}
        controls
        preload="metadata"
        onError={() =>
          setPlaybackMessage(
            submission
              ? "Audio playback is unavailable. Your saved work is unchanged."
              : "Preview unavailable. You can still choose a different recording.",
          )
        }
        onTimeUpdate={() => {
          if (
            moment &&
            audio.current &&
            audio.current.currentTime >= moment.end_ms / 1000
          )
            audio.current.pause();
        }}
      />
    ) : null;

    if (
      requestedCallEntryState === "opening" ||
      requestedCallEntryState === "failed"
    ) {
      const opening = requestedCallEntryState === "opening";
      const entryError = error || statusIssue;
      const needsSignIn =
        savedCallNeedsSession ||
        (entryError instanceof AcquisitionError && entryError.status === 401);
      const failedMessage = savedCallNeedsSession
        ? "That saved call belongs to another browser session. Sign in to recover it, or start a new call."
        : deletionOnlyId
          ? "This saved call cannot be opened here. If you own it, you can still request its deletion."
          : entryError instanceof AcquisitionError
            ? entryError.message
            : typeof entryError === "string" && entryError
              ? entryError
              : "Sales XRay could not verify this saved call. Try again; your saved work has not been changed.";
      const entryView = (
        <div
          className={`xray-app simple-app ${styles.app}`}
          data-theme={resolvedTheme}
          data-variant={variant}
          data-stage={opening ? "opening" : "recovery"}
          aria-busy={opening}
        >
          <div className="studio-main">
            {opening ? (
              <>
                <p className="visually-hidden" role="status" aria-live="polite">
                  Opening your saved call
                </p>
                {/* Takes over from the route's identical outline: no fade. */}
                <PageSkeleton variant="report" instant />
              </>
            ) : (
              <section
                className={`panel ${styles.processingPanel}`}
                role={opening ? "status" : "alert"}
                aria-live="polite"
                aria-labelledby="existing-call-entry-heading"
              >
                {opening ? (
                  <LoaderCircle size={24} aria-hidden="true" />
                ) : (
                  <FileText size={24} aria-hidden="true" />
                )}
                <div className={styles.progressCopy}>
                  <h1 id="existing-call-entry-heading">
                    {opening
                      ? "Opening your saved call"
                      : deletionOnlyId
                        ? "Saved call unavailable"
                        : "Could not open your saved call"}
                  </h1>
                  <p>
                    {opening
                      ? "Checking your access and loading the saved call…"
                      : failedMessage}
                  </p>
                  {!opening && (
                    <div className={styles.errorActions}>
                      <button
                        data-sx-feature="analysis_studio_check_again"
                        className="secondary-button"
                        type="button"
                        disabled={!!busy}
                        onClick={() => {
                          setError("");
                          setStatusIssue("");
                          if (activeRequestedCallId)
                            setExistingCallEntry({
                              submissionId: activeRequestedCallId,
                              state: "opening",
                            });
                          if (submission) {
                            setConsentedSubmissionId(null);
                            setPollAttempt((n) => n + 1);
                          } else setAttempt((n) => n + 1);
                        }}
                      >
                        Check again
                      </button>
                      <button
                        data-sx-feature="analysis_studio_start_a_new_call"
                        className="secondary-button"
                        type="button"
                        disabled={!!busy}
                        onClick={startAnotherCall}
                      >
                        <ArrowRight size={16} aria-hidden="true" />
                        Start a new call
                      </button>
                      {needsSignIn && (
                        <Link
                          data-sx-feature="analysis_studio_sign_in_to_recover"
                          className="primary-button"
                          href={`/login?next=${encodeURIComponent(
                            activeRequestedCallId
                              ? `/analysis/calls/${activeRequestedCallId}`
                              : "/analysis/calls",
                          )}`}
                        >
                          Sign in to recover it
                        </Link>
                      )}
                    </div>
                  )}
                  {!opening && deletionOnlyId && (
                    <div className={styles.errorActions}>
                      {!deleteConfirm ? (
                        <button
                          data-sx-feature="analysis_studio_delete_call"
                          className="text-button"
                          type="button"
                          disabled={!!busy || analysisWriteBlocked}
                          onClick={() => setDeleteConfirm(true)}
                        >
                          Delete call
                        </button>
                      ) : (
                        <>
                          <button
                            data-sx-feature="analysis_studio_delete_recording_and_report"
                            className="secondary-button"
                            type="button"
                            disabled={!!busy || analysisWriteBlocked}
                            onClick={() => void erase()}
                          >
                            Delete recording and report
                          </button>
                          <button
                            data-sx-feature="analysis_studio_keep_call"
                            className="text-button"
                            type="button"
                            disabled={!!busy || analysisWriteBlocked}
                            onClick={() => setDeleteConfirm(false)}
                          >
                            Keep call
                          </button>
                        </>
                      )}
                      <button
                        data-sx-feature="analysis_studio_forget_this_saved_call"
                        className="text-button"
                        type="button"
                        disabled={!!busy}
                        onClick={forgetSavedCall}
                      >
                        Forget this saved call on this device
                      </button>
                    </div>
                  )}
                </div>
              </section>
            )}
          </div>
        </div>
      );
      if (embedded) return entryView;
      return (
        <AcquisitionShell
          active={activeRequestedCallId ? "calls" : "analyse"}
          authenticated={access?.authenticated === true}
          loading={opening && access?.authenticated !== true}
          // A saved call is its Report from the first frame, never "Calls".
          pageName={activeRequestedCallId ? "Report" : undefined}
          homeHref={homeHref}
          mobileFit
          allowance={allowance}
        >
          {entryView}
        </AcquisitionShell>
      );
    }

    const savedCallRecovery =
      savedCallNeedsSession && !submission && !deletionOnlyId ? (
        <div
          className={`notice ${styles.recoveryNotice} ${styles.recoveryError}`}
          role="status"
          aria-live="polite"
        >
          <p>
            That saved call belongs to another browser session. Sign in to
            recover it, or start a new call.
          </p>
          <div className={styles.errorActions}>
            <Link
              data-sx-feature="analysis_studio_sign_in_to_recover"
              className="text-button"
              href="/login"
            >
              Sign in to recover it
            </Link>
            <button
              data-sx-feature="analysis_studio_start_a_new_call"
              className="secondary-button"
              type="button"
              disabled={!!busy}
              onClick={startAnotherCall}
            >
              <ArrowRight size={16} aria-hidden="true" />
              Start a new call
            </button>
          </div>
        </div>
      ) : null;

    const studioStage =
      localObservation?.phase === "upload.validation.error"
        ? "upload-error"
        : report
          ? "report"
          : submission
            ? "processing"
            : busy
              ? "uploading"
              : "upload";
    const content = (
      <div
        className={`xray-app simple-app ${styles.app}`}
        // Upload, uploading and processing follow the app theme; the report
        // keeps its light surface until its own theme pass.
        data-theme={resolvedTheme}
        data-variant={variant}
        data-stage={studioStage}
        data-selected={displayFileSelected ? "true" : "false"}
        onClickCapture={
          reviewSelectionActive
            ? (event) => {
                // Review allows native readers/details and navigation; buttons
                // cannot mutate the live controller from an observed frame.
                if (
                  event.target instanceof Element &&
                  event.target.closest("button")
                ) {
                  event.preventDefault();
                  event.stopPropagation();
                }
              }
            : undefined
        }
      >
        {earlierReportSubmissionId && (
          <dialog
            data-sx-feature="analysis_studio_dialog"
            ref={earlierReportDialog}
            className="panel"
            aria-modal="true"
            aria-labelledby="earlier-report-dialog-title"
            onKeyDown={(event) => {
              if (event.key !== "Tab") return;
              const focusable = [
                ...event.currentTarget.querySelectorAll<HTMLElement>(
                  "a[href], button:not([disabled])",
                ),
              ];
              if (!focusable.length) return;
              const first = focusable[0];
              const last = focusable[focusable.length - 1];
              if (
                (event.shiftKey && document.activeElement === first) ||
                (!event.shiftKey && document.activeElement === last)
              ) {
                event.preventDefault();
                (event.shiftKey ? last : first).focus();
              }
            }}
            onCancel={(event) => {
              event.preventDefault();
              chooseEarlierReport("dismiss");
            }}
          >
            <h2 id="earlier-report-dialog-title">
              You&apos;ve analysed this recording before.
            </h2>
            <p>Open the earlier report or continue with a new analysis.</p>
            <div>
              <Link
                data-sx-feature="analysis_studio_view_earlier_report"
                ref={earlierReportLink}
                className="secondary-button"
                href={callHref(earlierReportSubmissionId, homeHref)}
                onClick={() => chooseEarlierReport("view")}
              >
                View earlier report
              </Link>
              <button
                data-sx-feature="analysis_studio_analyse_again"
                className="primary-button"
                type="button"
                onClick={() => {
                  track("sx.reanalyse_requested", {
                    call_id: earlierReportSubmissionId,
                    surface: "report",
                  });
                  chooseEarlierReport("analyse");
                }}
              >
                Analyse again
              </button>
            </div>
          </dialog>
        )}
        {(review.frame || review.localFrame) && (
          <nav
            className={styles.reviewNotice}
            aria-label="Observed state navigation"
          >
            <div>
              <strong>
                {review.localFrame?.label ??
                  `Observed processing · ${review.frame?.progress.state ?? "state"}`}
              </strong>
              {(() => {
                const navigation =
                  review.localFrame?.navigation ?? review.frame?.navigation;
                return (
                  <small>
                    {navigation
                      ? `Observed state ${navigation.position} of ${navigation.total}.`
                      : "Only states actually captured in this session can be visited."}
                    {review.localFrame
                      ? " Display only; the file and consent value are not restored or applied."
                      : " Live API data is rechecked before each state is opened."}
                  </small>
                );
              })()}
            </div>
            {(() => {
              const navigation =
                review.localFrame?.navigation ?? review.frame?.navigation;
              return (
                <div className={styles.reviewNavigationLinks}>
                  {navigation?.previousUrl ? (
                    <a
                      data-sx-feature="analysis_studio_previous_state"
                      href={navigation.previousUrl}
                    >
                      Previous state
                    </a>
                  ) : (
                    <span aria-disabled="true">Previous state</span>
                  )}
                  {navigation?.nextUrl ? (
                    <a
                      data-sx-feature="analysis_studio_next_state"
                      href={navigation.nextUrl}
                    >
                      Next state
                    </a>
                  ) : (
                    <span aria-disabled="true">Next state</span>
                  )}
                  <a
                    data-sx-feature="analysis_studio_all_states"
                    href="/__review/"
                  >
                    All states
                  </a>
                </div>
              );
            })()}
          </nav>
        )}
        <div className="studio-main">
          {noticeDock ? <NoticeDock /> : null}
          <AnalysisAvailability onChange={setAnalysisPaused} />
          <nav className="studio-steps" aria-label="Analysis steps">
            {[
              "Your call",
              "Your analysis",
              reportReady ? "Report ready" : "Your next step",
            ].map((label, index) => (
              <span
                key={label}
                aria-current={
                  (report ? 2 : submission ? 1 : 0) === index
                    ? "step"
                    : undefined
                }
              >
                <b>{index + 1}</b>
                {label}
                {index < 2 && <ChevronDown size={15} />}
              </span>
            ))}
          </nav>
          {!entry && !error && !requestedCallId && !report && (
            <p role="status" className="visually-hidden" aria-live="polite">
              Preparing the upload limits…
            </p>
          )}
          {deleted && (
            <p role="status" className="notice">
              Deletion requested. This call is no longer available here; private
              storage removal is queued.
            </p>
          )}
          {claimAvailable && (
            <aside className={`panel ${styles.claim}`}>
              <ShieldCheck size={22} />
              <div>
                <h2>Keep this call with your AC account</h2>
                <p>
                  Save the recording and its report to the account you just
                  signed in to.
                </p>
              </div>
              <button
                data-sx-feature="analysis_studio_save_to_my_account"
                type="button"
                className="primary-button"
                disabled={!!busy || analysisWriteBlocked}
                onClick={() => void claim()}
              >
                Save to my account
              </button>
            </aside>
          )}
          {savedCallRecovery}
          {/* A corner card, in the corner stack with the others: the guide,
              the page's room and Report a problem keep clear of it there. */}
          {visibleError && !savedCallNeedsSession && (
            <InCorner>
              <div className={`notice error ${styles.error}`} role="alert">
                <div className={styles.errorHead}>
                  <AlertCircle
                    size={18}
                    aria-hidden="true"
                    className={styles.errorIcon}
                  />
                  <p className={styles.errorTitle}>
                    {errorTitle(visibleError, Boolean(statusIssue && !error))}
                  </p>
                  {error ? (
                    <button
                      data-sx-feature="analysis_studio_dismiss"
                      type="button"
                      className={styles.errorClose}
                      aria-label="Dismiss"
                      onClick={() => setError("")}
                    >
                      <X size={15} aria-hidden="true" />
                    </button>
                  ) : null}
                </div>
                {statusIssue && !error && !isFinalStatusAnswer(statusIssue) && (
                  <p>
                    Your call is saved. Sales XRay keeps checking by itself.
                  </p>
                )}
                <ErrorMessage
                  message={
                    visibleError instanceof AcquisitionError
                      ? visibleError.message
                      : String(visibleError)
                  }
                />
                <div className={styles.errorActions}>
                  <button
                    data-sx-feature="analysis_studio_error"
                    className="secondary-button"
                    type="button"
                    disabled={!!busy}
                    onClick={() => {
                      setError("");
                      if (submission) {
                        setConsentedSubmissionId(null);
                        setPollAttempt((n) => n + 1);
                      } else setAttempt((n) => n + 1);
                    }}
                  >
                    {statusIssue && !error ? "Try again" : "Check again"}
                  </button>
                  {error &&
                    submission &&
                    progress?.local_state === "completed" && (
                      <button
                        data-sx-feature="analysis_studio_void"
                        type="button"
                        className="secondary-button"
                        disabled={
                          !!busy || analysisPaused || analysisWriteBlocked
                        }
                        onClick={() =>
                          void (processingTerminal
                            ? freshPlan()
                            : retryAnalysis())
                        }
                      >
                        {processingTerminal
                          ? "Request a fresh plan"
                          : "Retry analysis"}
                      </button>
                    )}
                  {(!submission || !progress || (plan && !plan.accepted)) && (
                    <button
                      data-sx-feature="analysis_studio_analyse_another_call"
                      type="button"
                      className="secondary-button"
                      disabled={!!busy}
                      onClick={startAnotherCall}
                    >
                      <ArrowRight size={16} aria-hidden="true" />
                      Analyse another call
                    </button>
                  )}
                  {/* The limit's way out (issue 243): whoever pays adds
                      minutes; a member is told who can. */}
                  {minutesLimitError(visibleError) && purchasesAllowed ? (
                    <Link
                      className="primary-button"
                      href={ADD_MINUTES_HREF}
                      data-sx-feature="report_get_more_minutes"
                    >
                      Get more minutes
                    </Link>
                  ) : null}
                  {visibleError instanceof AcquisitionError &&
                    visibleError.status === 401 && (
                      <Link
                        data-sx-feature="analysis_studio_sign_in"
                        className="text-button"
                        href="/login"
                      >
                        Sign in
                      </Link>
                    )}
                </div>
              </div>
            </InCorner>
          )}
          <div
            className={`${styles.layout} ${!embedded && !report && !submission && !deletionOnlyId ? styles.quietIntake : ""} ${report ? styles.withReport : submission ? styles.withProcessing : busy && !submission ? styles.withBusy : ""}`}
          >
            <div className={styles.primaryColumn}>
              {studioStage === "upload" && !embedded ? (
                <NewAnalysisHero />
              ) : null}
              <section
                className={`panel studio-upload ${styles.upload} ${dragActive ? styles.dragging : ""}`}
                aria-label="Your call"
                onDragEnter={(event) => {
                  event.preventDefault();
                  if (!busy && !submission && !deletionOnlyId)
                    setDragActive(true);
                }}
                onDragOver={(event) => event.preventDefault()}
                onDragLeave={(event) => {
                  if (
                    !event.currentTarget.contains(event.relatedTarget as Node)
                  )
                    setDragActive(false);
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  setDragActive(false);
                  if (!busy && !submission && !deletionOnlyId)
                    addFiles(event.dataTransfer.files);
                }}
              >
                {!submission && !deletionOnlyId && studioStage === "upload" ? (
                  <h2 className="visually-hidden">Add a call to review</h2>
                ) : null}
                {!submission && !deletionOnlyId && studioStage !== "upload" && (
                  <div className={styles.uploadCardHeader}>
                    <div className={styles.uploadCardTitle}>
                      <svg
                        className={styles.animatedWaveMark}
                        viewBox="0 0 46 46"
                        fill="none"
                        aria-hidden="true"
                      >
                        <circle
                          cx="23"
                          cy="23"
                          r="19"
                          stroke="currentColor"
                          strokeOpacity=".12"
                          strokeDasharray="2 5"
                        />
                        <path
                          d="M3 23h5m30 0h5"
                          stroke="currentColor"
                          strokeWidth="1.5"
                          strokeLinecap="round"
                          strokeOpacity=".4"
                        />
                        <g className={styles.waveBars} fill="currentColor">
                          <rect x="9" y="18" width="2.8" height="10" rx="1.4" />
                          <rect
                            x="14.5"
                            y="12"
                            width="2.8"
                            height="22"
                            rx="1.4"
                          />
                          <rect x="20" y="6" width="2.8" height="34" rx="1.4" />
                          <rect
                            x="25.5"
                            y="14"
                            width="2.8"
                            height="18"
                            rx="1.4"
                          />
                          <rect
                            x="31"
                            y="10"
                            width="2.8"
                            height="26"
                            rx="1.4"
                          />
                          <rect
                            x="36.5"
                            y="18"
                            width="2.8"
                            height="10"
                            rx="1.4"
                          />
                        </g>
                      </svg>
                      <h2>Add a call to review</h2>
                    </div>
                    {allowanceLine && (
                      <span className={styles.allowanceBadge}>
                        <ShieldCheck size={19} aria-hidden="true" />
                        {allowanceLine}
                      </span>
                    )}
                  </div>
                )}
                {/* The empty state already has its card heading; a step
                    header only earns its space once a call exists. */}
                {/* While a call is analysed the panel says where it is; the
                    step header returns with the report. */}
                {reportReady ? (
                  <div
                    className={styles.stepHeader}
                    aria-label="Current analysis step"
                  >
                    <span className={styles.stepNumber}>
                      {reportReady ? "03" : "02"}
                    </span>
                    <span>
                      <strong>
                        {reportReady ? "Report ready" : "Your analysis"}
                      </strong>
                      <small>
                        {reportReady
                          ? "Explore your saved analysis"
                          : "Saved work, processing privately"}
                      </small>
                    </span>
                  </div>
                ) : null}
                {/* While a call is sent, the analysis panel below shows it. */}
                {busy && !submission ? null : deletionOnlyId &&
                  !displayFileSelected &&
                  !submission ? (
                  <>
                    <span className="studio-upload-icon">
                      <FileText size={30} />
                    </span>
                    <h2>Saved call unavailable</h2>
                    <p>
                      This saved call cannot be opened here. If you own it, you
                      can permanently delete it.
                    </p>
                    <p className="small-text">
                      If deletion is denied, you can forget this selector on
                      this device. That does not delete the stored recording or
                      report.
                    </p>
                    <button
                      data-sx-feature="analysis_studio_forget_this_saved_call"
                      type="button"
                      className="text-button"
                      disabled={!!busy}
                      onClick={forgetSavedCall}
                    >
                      Forget this saved call on this device
                    </button>
                  </>
                ) : !submission && !deletionOnlyId && !localObservation ? (
                  <AcquisitionFileStage
                    files={stagedFiles}
                    selectedFile={file}
                    onSelect={choose}
                    onRemove={removeStagedFile}
                    onClear={() => reset()}
                    onAddFiles={addFiles}
                    maxBytes={policy?.maximum_file_bytes}
                    maxMinutes={
                      policy
                        ? Math.floor(policy.maximum_call_seconds / 60)
                        : undefined
                    }
                    disabled={!policy || !!busy || reviewSelectionActive}
                    timeLeft={analysisTimeLeft(allowance, minutesScope)}
                    blocked={minutesBlockedReason(
                      minutesOut,
                      purchasesAllowed,
                      allowanceLine,
                    )}
                  />
                ) : !displayFileSelected && !submission ? (
                  <div className={styles.dropZone} data-upload-dropzone>
                    <span className="studio-upload-icon">
                      <svg
                        className={styles.animatedUploadMark}
                        viewBox="0 0 64 64"
                        fill="none"
                        aria-hidden="true"
                      >
                        <circle
                          className={styles.uploadOrbit}
                          cx="32"
                          cy="32"
                          r="29"
                          stroke="currentColor"
                          strokeOpacity=".26"
                          strokeDasharray="2 7"
                        />
                        <path
                          className={styles.uploadCloud}
                          d="M18 44h27a10 10 0 0 0 2-19.8A16 16 0 0 0 16 28a8 8 0 0 0 2 16Z"
                          stroke="currentColor"
                          strokeWidth="2.5"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                        <g
                          className={styles.uploadArrow}
                          stroke="currentColor"
                          strokeWidth="2.7"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        >
                          <path d="M32 48V28" />
                          <path d="m25 35 7-7 7 7" />
                        </g>
                        <circle
                          cx="11"
                          cy="16"
                          r="1.4"
                          fill="currentColor"
                          fillOpacity=".48"
                        />
                        <circle
                          cx="53"
                          cy="49"
                          r="1.4"
                          fill="currentColor"
                          fillOpacity=".48"
                        />
                      </svg>
                    </span>
                    {/* Words for a phone too: no dragging, no clicking
                        (phone personas ph2-30, 1 Nov 2026). */}
                    <p className={styles.dropTitle}>Add your audio file</p>
                    <button
                      data-sx-feature="analysis_studio_choose_a_file"
                      type="button"
                      className={`${styles.dropSelect} ${!policy ? styles.disabled : ""}`}
                      disabled={!policy}
                      onClick={() => input.current?.click()}
                    >
                      Choose a file
                    </button>
                    <span className="visually-hidden">Choose audio file</span>
                    <div className={styles.formatFacts}>
                      <span>
                        <FileAudio size={14} aria-hidden="true" />
                        MP4 · MOV · MP3 · WAV · M4A · more
                      </span>
                      <span>
                        <HardDrive size={14} aria-hidden="true" />
                        Up to{" "}
                        {policy
                          ? Math.floor(policy.maximum_file_bytes / 1_000_000)
                          : "100"}{" "}
                        MB
                      </span>
                      <span>
                        <Clock3 size={14} aria-hidden="true" />
                        {policy
                          ? `${Math.floor(policy.maximum_call_seconds / 60)} min per call`
                          : `${CALL_LIMIT_MINUTES} min per call`}
                      </span>
                    </div>
                    <p className="visually-hidden">
                      {policy
                        ? `Up to ${Math.floor(policy.maximum_file_bytes / 1_000_000)} MB · ${Math.floor(policy.maximum_call_seconds / 60)} minutes per call`
                        : "Checking file limits…"}
                    </p>
                  </div>
                ) : (
                  <>
                    {!submission && !result && (
                      <p className={styles.selectionHeading}>
                        <span>1</span> Select your call recording
                      </p>
                    )}
                    <div className="studio-file">
                      <span className="studio-upload-icon">
                        <AudioLines size={25} />
                      </span>
                      <div>
                        <h2>{displayFileName || "Your saved sales call"}</h2>
                        <p>
                          {result
                            ? time(result.transcript.duration_ms)
                            : displayFileSelected
                              ? file
                                ? `Selected locally · ${(file.size / 1048576).toFixed(1)} MB`
                                : displayFileBytes !== null
                                  ? `Observed locally · ${(displayFileBytes / 1048576).toFixed(1)} MB`
                                  : "File selection observed locally"
                              : "Private original recording"}
                        </p>
                      </div>
                      {!submission && (
                        <button
                          data-sx-feature="analysis_studio_change_selected_call"
                          type="button"
                          className="secondary-button"
                          aria-label="Change selected call"
                          disabled={!!busy || reviewSelectionActive}
                          onClick={() => reset()}
                        >
                          Change file
                        </button>
                      )}
                    </div>
                    {!submission && !result ? (
                      <details className={styles.previewDetails}>
                        <summary data-sx-feature="analysis_studio_preview_recording">
                          Preview recording
                        </summary>
                        {file ? (
                          audioPlayer
                        ) : (
                          <p className="small-text">
                            Audio playback is not part of this browser-local
                            observation. Select the actual file again to play
                            it.
                          </p>
                        )}
                      </details>
                    ) : (
                      <div
                        className={styles.savedPlayback}
                        data-expanded={playbackExpanded}
                      >
                        <button
                          data-sx-feature="analysis_studio_playback_expanded"
                          type="button"
                          className={styles.playbackToggle}
                          aria-expanded={playbackExpanded}
                          aria-controls="acquisition-saved-audio"
                          onClick={() => setPlaybackExpanded((value) => !value)}
                        >
                          {playbackExpanded ? "Hide player" : "Playback"}
                        </button>
                        <div id="acquisition-saved-audio">{audioPlayer}</div>
                      </div>
                    )}
                    <p className={`small-text ${styles.previewHint}`}>
                      {submission
                        ? "Select any timestamp to listen to that moment."
                        : "Listen to check this is the right call. Selecting a file does not upload it."}
                    </p>
                    {playbackMessage && (
                      <p role="status" className="small-text">
                        {playbackMessage}
                      </p>
                    )}
                  </>
                )}
                {/* Recordings an app such as Pulse sent for this person. */}
                {!deletionOnlyId && policy ? (
                  <AppInbox
                    disabled={
                      !!busy ||
                      !!submission ||
                      uploadUnresolved ||
                      reviewSelectionActive
                    }
                    onFile={(next) => addFiles([next])}
                    submissionId={submission?.id ?? null}
                  />
                ) : null}
                {/* The file picker behind a visible Choose a file: never a
                    Tab stop of its own that no one can see (the test robot,
                    a9e8d053, 1 Nov 2026: focus went to a 1 px box under the
                    drop area). The label stays for the browser journeys. */}
                <input
                  data-sx-feature="analysis_studio_choose_sales_call_audio"
                  ref={input}
                  className="visually-hidden"
                  id="acquisition-file"
                  type="file"
                  accept="audio/*,video/*,.mp3,.mpeg,.wav,.m4a,.m4b,.mp4,.mov,.ogg,.flac,.amr,.awb,.aac,.3gp,.3ga,.webm,.opus,.mkv,.mka,.aiff,.aif,.aifc,.wma,.asf,.wmv,.caf"
                  aria-label="Choose sales call audio"
                  aria-hidden="true"
                  tabIndex={-1}
                  disabled={
                    !policy ||
                    !!busy ||
                    !!submission ||
                    !!deletionOnlyId ||
                    reviewSelectionActive
                  }
                  onChange={(event) => choose(event.target.files?.[0])}
                />
                {!deletionOnlyId && policy && allowanceLine && (
                  <div className={styles.allowance}>
                    <ShieldCheck size={16} />
                    <span>{allowanceLine}</span>
                    {minutesOut && purchasesAllowed ? (
                      <Link
                        data-sx-feature="analysis_studio_get_more_minutes"
                        className={styles.moreMinutes}
                        href="/plans"
                      >
                        Get more minutes
                      </Link>
                    ) : null}
                  </div>
                )}
                {displayFileSelected &&
                  !busy &&
                  !deletionOnlyId &&
                  policy &&
                  !submission && (
                    <div className="studio-consent">
                      <p className={styles.verifyHeading}>
                        <span>2</span> Verify and continue
                      </p>
                      <h3>Upload privately</h3>
                      {entry?.report_languages && (
                        <div className={styles.reportLanguage}>
                          <label htmlFor="report-language">
                            Report language
                          </label>
                          <div className={styles.languagePair}>
                            <span className={styles.languageFixed}>
                              <Check size={13} aria-hidden="true" />
                              English
                            </span>
                            <span
                              className={styles.languagePlus}
                              aria-hidden="true"
                            >
                              +
                            </span>
                            <Picker
                              data-sx-feature="analysis_studio_report_language"
                              sxKeys={["en", "hi-Deva+en", "mr-Deva+en"]}
                              id="report-language"
                              describedBy="report-language-help"
                              title="Report language"
                              className={styles.languagePicker}
                              value={displayReportLanguage ?? null}
                              placeholder={
                                localObservation
                                  ? "No language selection observed"
                                  : undefined
                              }
                              disabled={
                                !!busy ||
                                reviewSelectionActive ||
                                entry.report_languages.length < 2
                              }
                              options={[
                                ...(displayReportLanguage &&
                                !entry.report_languages.includes(
                                  displayReportLanguage,
                                )
                                  ? [
                                      {
                                        key: displayReportLanguage,
                                        label: `${reportLanguageLabels[displayReportLanguage]} (observed)`,
                                      },
                                    ]
                                  : []),
                                ...entry.report_languages.map((language) => ({
                                  key: language,
                                  label: secondLanguageLabels[language],
                                })),
                              ]}
                              onChange={(key) => {
                                const selected = parseReportLanguage(key);
                                chosenReportLanguage.current = selected;
                                setReportLanguage(selected);
                              }}
                            />
                          </div>
                          <p id="report-language-help">
                            {entry.report_languages.length > 1
                              ? "A second language is written in Devanagari with familiar English sales terms. Quotes stay as spoken; the call’s own language is detected automatically."
                              : "The call’s spoken language is detected automatically. Second report languages appear here once enabled."}
                          </p>
                        </div>
                      )}
                      <p className={styles.freeBadge}>
                        <span aria-hidden="true">
                          <Check size={13} />
                        </span>
                        Free analysis · part of your free trial
                      </p>
                      <details
                        data-sx-feature="analysis_studio_privacy_details"
                        className={styles.privacyDetails}
                        open={displayPrivacyOpen}
                        onClick={(event) => {
                          if (reviewSelectionActive) event.preventDefault();
                        }}
                        onToggle={(event) => {
                          if (!reviewSelectionActive)
                            setPrivacyOpen(event.currentTarget.open);
                        }}
                      >
                        <summary data-sx-feature="analysis_studio_privacy_details">
                          Privacy details
                        </summary>
                        <p>{policy.description}</p>
                        {/* The server's own words come with the terms' fingerprint;
                            the fixed sentences below are only for older servers. */}
                        {policy.privacy_details ? (
                          <p>{policy.privacy_details}</p>
                        ) : (
                          <>
                            <p>
                              {policy.retention_days >
                              STANDARD_RETENTION_DAYS ? (
                                <>
                                  Your recording is kept privately to improve
                                  AC&apos;s coaching AI until you delete it.
                                </>
                              ) : (
                                <>
                                  Your recording is retained for{" "}
                                  {policy.retention_days} days so this review
                                  can finish and remain available.
                                </>
                              )}{" "}
                              You can request deletion from Privacy &amp;
                              support.
                            </p>
                            <p>
                              Approved service providers may process this
                              recording to prepare the transcript and coaching
                              report. The recording and report remain private
                              for the retention period above.
                            </p>
                          </>
                        )}
                      </details>
                      <label className={styles.consentLabel}>
                        <input
                          data-sx-feature="analysis_studio_enter"
                          type="checkbox"
                          checked={displayConsent}
                          disabled={!!busy || reviewSelectionActive}
                          aria-describedby={
                            localObservation
                              ? "observed-consent-note"
                              : undefined
                          }
                          onChange={(event) => {
                            const accepted = event.target.checked;
                            setConsent(accepted);
                            setConsentedPolicySha(
                              accepted ? (policy?.policy_sha256 ?? null) : null,
                            );
                          }}
                        />
                        <span>
                          I agree to the{" "}
                          <a
                            data-sx-feature="analysis_studio_terms"
                            href="https://app.authorityclosers.com/terms"
                          >
                            Terms
                          </a>{" "}
                          and{" "}
                          <a
                            data-sx-feature="analysis_studio_privacy_policy"
                            href="https://app.authorityclosers.com/privacy"
                          >
                            Privacy Policy
                          </a>
                          .
                        </span>
                      </label>
                      {localObservation && (
                        <p className="small-text" id="observed-consent-note">
                          Observed checkbox value only. This does not count as
                          consent or approval.
                        </p>
                      )}
                      <div className={styles.uploadActions}>
                        {localObservation ? (
                          <p className="small-text" role="status">
                            {localObservation.verification === "checking"
                              ? "Upload verification was still checking when this state was observed."
                              : localObservation.verification ===
                                  "session-present"
                                ? "An account or guest session was present at capture; no credentials were restored."
                                : localObservation.verification ===
                                    "guest-challenge-complete"
                                  ? "Guest verification was completed locally at capture. Its token is not restored or reused."
                                  : "Guest verification was required at capture. The challenge is not run in read-only review."}
                          </p>
                        ) : (
                          !analysisWriteBlocked &&
                          !embedded &&
                          !(
                            access?.authenticated === false &&
                            access.requestAnalysisAccess
                          ) &&
                          !session &&
                          entry?.site_key &&
                          entry.challenge_action && (
                            <UploadCheck
                              key={checkKey}
                              siteKey={entry.site_key}
                              action={entry.challenge_action}
                              onToken={onToken}
                            />
                          )
                        )}
                        <button
                          data-sx-feature="analysis_studio_upload"
                          type="button"
                          className="primary-button studio-wide"
                          disabled={
                            analysisWriteBlocked ||
                            !consentCurrent ||
                            (!(
                              access?.authenticated === false &&
                              access.requestAnalysisAccess
                            ) &&
                              !session &&
                              !token) ||
                            !!busy ||
                            (allowance?.available_seconds === 0 &&
                              !allowance?.unlimited)
                          }
                          onClick={() => void upload()}
                        >
                          {busy ? (
                            <LoaderCircle className="spin" size={17} />
                          ) : (
                            <ArrowRight size={17} aria-hidden="true" />
                          )}
                          {busy || "Analyse my call"}
                        </button>
                        {/* Off for want of minutes: why, under the button
                            itself (Dipak, bugs 200 and 201, 13 Nov 2026: "it
                            doesn't click here"; his WAV was fine, the reason
                            sat at the top, out of sight). */}
                        {minutesBlockedReason(
                          minutesOut,
                          purchasesAllowed,
                          allowanceLine,
                        ) ? (
                          <p className="small-text" role="status">
                            {minutesBlockedReason(
                              minutesOut,
                              purchasesAllowed,
                              allowanceLine,
                            )}
                          </p>
                        ) : null}
                      </div>
                    </div>
                  )}
                {submission && !report && plan && consent && (
                  <div className="studio-consent">
                    <h3>Ready to continue</h3>
                    {plan.report_language && (
                      <p>
                        Report language:{" "}
                        <strong>
                          {reportLanguageLabels[plan.report_language]}
                        </strong>
                        . This choice is saved with this analysis plan.
                      </p>
                    )}
                    <p>
                      Your saved call is ready for the next review step.
                      Continue with this same recording to start the analysis.
                    </p>
                    <p className="small-text">
                      This step is available until{" "}
                      {new Date(plan.expires_at_epoch * 1000).toLocaleString()}.
                    </p>
                    <details
                      className={styles.privacyDetails}
                      open={iPhone || undefined}
                    >
                      <summary data-sx-feature="analysis_studio_privacy_details">
                        Privacy details
                      </summary>
                      <ul>
                        {plan.stages.map((stage) => (
                          <li key={stage.stage}>{stage.privacy_notice}</li>
                        ))}
                      </ul>
                    </details>
                    <button
                      data-sx-feature="analysis_studio_approve_plan"
                      type="button"
                      className="primary-button studio-wide"
                      disabled={
                        !!busy ||
                        planExpired ||
                        analysisPaused ||
                        analysisWriteBlocked
                      }
                      onClick={() => void approvePlan()}
                    >
                      {busy ? (
                        <LoaderCircle className="spin" size={17} />
                      ) : (
                        <AudioLines size={17} />
                      )}
                      {busy || "Continue analysis"}
                    </button>
                    {planExpired && (
                      <button
                        data-sx-feature="analysis_studio_refresh_and_continue"
                        className="text-button"
                        type="button"
                        disabled={
                          !!busy || analysisPaused || analysisWriteBlocked
                        }
                        onClick={() => void freshPlan()}
                      >
                        Refresh and continue
                      </button>
                    )}
                  </div>
                )}
                {busy && !submission ? (
                  // One screen from the first byte (owner, 11 Oct 16:00): the
                  // analysis panel shows the call being sent, then carries on.
                  // Both states share this one place, so the panel and its
                  // wave stay on screen as sending turns into analysing
                  // instead of being drawn again (owner, 19 Oct).
                  <AcquisitionProcessingPanel
                    upload={{ fraction: null }}
                    localEnvelope={fileWave}
                    stageRows={[]}
                    statusText="Sending your call"
                    fileName={displayFileName ?? undefined}
                    fileMeta={
                      displayFileBytes !== null
                        ? `${(displayFileBytes / 1048576).toFixed(1)} MB`
                        : undefined
                    }
                  />
                ) : submission && !report && showProgress ? (
                  <AcquisitionProcessingPanel
                    submissionId={submission.id}
                    localEnvelope={waveForCall(
                      fileSentAs,
                      file,
                      submission.id,
                      fileWave,
                    )}
                    progress={progress}
                    waitingForApproval={waitingForApproval}
                    accepted={plan?.accepted ?? false}
                    refreshProblem={!!statusIssue}
                    stageRows={processingProjection.rows}
                    statusText={processingProjection.title}
                    fileName={displayFileName ?? undefined}
                    fileMeta={
                      displayFileBytes !== null
                        ? `${(displayFileBytes / 1048576).toFixed(1)} MB`
                        : undefined
                    }
                    allowanceLabel={allowanceLine ?? undefined}
                    paused={processingProjection.attention}
                    startedAt={
                      analysisStart?.id === submission.id
                        ? analysisStart.at
                        : undefined
                    }
                    next={
                      queuedCount
                        ? { waiting: queuedCount, onNext: startAnotherCall }
                        : null
                    }
                    deleteConfirm={
                      deleteConfirm
                        ? {
                            disabled: !!busy || analysisWriteBlocked,
                            onDelete: () => void erase(),
                            onKeep: () => setDeleteConfirm(false),
                          }
                        : undefined
                    }
                  >
                    <Link
                      data-sx-feature="analysis_studio_this_call_s_link"
                      href={callHref(
                        submission.id,
                        embedded ? "/sales-xray" : "/",
                      )}
                      className="secondary-button"
                    >
                      <FolderOpen size={17} aria-hidden="true" />
                      This call’s link
                    </Link>
                    {processingNeedsAttention && (
                      <button
                        data-sx-feature="analysis_studio_analyse_another_call"
                        type="button"
                        className="secondary-button"
                        disabled={!!busy}
                        onClick={startAnotherCall}
                      >
                        <ArrowRight size={16} aria-hidden="true" />
                        Analyse another call
                      </button>
                    )}
                    {canReviewHeldPlan && (
                      <button
                        data-sx-feature="analysis_studio_fresh_plan"
                        className="secondary-button"
                        type="button"
                        disabled={
                          !!busy || analysisPaused || analysisWriteBlocked
                        }
                        onClick={() => void freshPlan()}
                      >
                        <FileText size={17} aria-hidden="true" />
                        {busy || "Review and continue analysis"}
                      </button>
                    )}
                    {waitingForApproval && !plan && (
                      <button
                        data-sx-feature="analysis_studio_start_analysis"
                        type="button"
                        className="primary-button"
                        disabled={
                          !!busy || analysisPaused || analysisWriteBlocked
                        }
                        onClick={() => void retryAnalysis()}
                      >
                        Start analysis
                      </button>
                    )}
                    {!deleteConfirm && (
                      <button
                        data-sx-feature="analysis_studio_delete_confirm"
                        type="button"
                        className="text-button"
                        disabled={!!busy || analysisWriteBlocked}
                        onClick={() => setDeleteConfirm(true)}
                      >
                        Delete this call…
                      </button>
                    )}
                  </AcquisitionProcessingPanel>
                ) : null}
                {/* The progress screen keeps deletion in its ⋯ menu. */}
                {(deletionOnlyId ||
                  (submission && (report || (plan && consent)))) && (
                  <div className={styles.callActions}>
                    <details className={styles.privacyActions}>
                      <summary data-sx-feature="analysis_studio_expand">
                        Privacy &amp; support
                      </summary>
                      <div>
                        <p>
                          Need this call removed?{" "}
                          <a
                            data-sx-feature="analysis_studio_email_the_ac_team"
                            href="mailto:admin@authorityclosers.com?subject=Sales%20Xray%20deletion%20request"
                          >
                            Email the AC team
                          </a>{" "}
                          or request deletion here.
                        </p>
                        {!deleteConfirm ? (
                          <button
                            data-sx-feature="analysis_studio_delete_call"
                            className="text-button"
                            type="button"
                            disabled={!!busy || analysisWriteBlocked}
                            onClick={() => setDeleteConfirm(true)}
                          >
                            Delete call
                          </button>
                        ) : (
                          <>
                            <p>
                              Remove this recording and its report? This cannot
                              be undone.
                            </p>
                            <button
                              data-sx-feature="analysis_studio_delete_recording_and_report"
                              type="button"
                              className="secondary-button"
                              disabled={!!busy || analysisWriteBlocked}
                              onClick={() => void erase()}
                            >
                              Delete recording and report
                            </button>
                            <button
                              data-sx-feature="analysis_studio_keep_call"
                              type="button"
                              className="text-button"
                              disabled={!!busy}
                              onClick={() => setDeleteConfirm(false)}
                            >
                              Keep call
                            </button>
                          </>
                        )}
                      </div>
                    </details>
                  </div>
                )}
              </section>
              {studioStage === "upload" && !embedded ? (
                <NewAnalysisFooter
                  allowanceLabel={
                    minutesOut && !purchasesAllowed ? null : allowanceLine
                  }
                  moreMinutesHref={
                    minutesOut && purchasesAllowed ? "/plans" : undefined
                  }
                />
              ) : null}
              {embedded && !submission && !report && !deletionOnlyId && (
                <AcquisitionLowerPanels compact={displayFileSelected} />
              )}
              {!embedded &&
                entry?.enabled === true &&
                access?.authenticated === true &&
                !displayFileSelected &&
                !submission &&
                !report &&
                !deletionOnlyId && <CallsLibrary preview />}
            </div>
            {/* The standalone sheet's inspector replaces the guide rail. */}
            {embedded && !report && !deletionOnlyId && !submission && (
              <AcquisitionGuideRail
                stage={displayFileSelected ? "selected" : "empty"}
                stagedFiles={stagedFiles}
                maximumFileBytes={policy?.maximum_file_bytes}
              />
            )}
          </div>
          {result && report && (
            <SourceWaveformProvider
              submissionId={submission?.id}
              audioRef={audio}
              activeRange={moment}
            >
              <section
                className={`studio-report panel ${styles.report}`}
                aria-label="Sales call report"
                data-reveal={
                  submission && watchedId === submission.id ? "" : undefined
                }
                data-lx-surface={resolvedTheme === "dark" ? undefined : "light"}
              >
                <ReportHeader
                  key={submission?.id ?? "unbound"}
                  label={result.label ?? null}
                  lead={shownLead}
                  fallbackTitle={computedTitle ?? undefined}
                  rename={
                    submission
                      ? {
                          save: (name, revision, signal) =>
                            renameCall(submission.id, name, revision, signal),
                          refresh: (signal) =>
                            readCallLabel(submission.id, signal),
                          // Apply only to the call it was issued for.
                          confirmed: (label) =>
                            setResult((current) =>
                              current && bindingRef.current === submission.id
                                ? { ...current, label }
                                : current,
                            ),
                        }
                      : undefined
                  }
                  durationMs={result.transcript.duration_ms}
                  languageLabel={
                    plan?.report_language && plan.report_run_id === result.runId
                      ? reportLanguageLabels[plan.report_language]
                      : null
                  }
                  sourceLabel={report.source_label}
                  claimed={result.claimed}
                  busy={!!busy}
                  canDownload={!!submission}
                  canRequestDeletion={!!submission}
                  deletionDisabled={analysisWriteBlocked}
                  onAnalyseAnother={startAnotherCall}
                  onOpenTranscript={() => setTranscriptReaderOpen(true)}
                  // Plays on from where the call stands.
                  onPlay={() =>
                    playFrom((audio.current?.currentTime ?? 0) * 1_000)
                  }
                  visual={
                    <CallMap
                      callId={submission?.id ?? null}
                      transcript={result.transcript}
                      report={report}
                      durationMs={result.transcript.duration_ms}
                      onSelectEvidence={seek}
                      onSeek={playFrom}
                    />
                  }
                  context={
                    <CallContext
                      callId={submission?.id ?? null}
                      report={report}
                      transcript={result.transcript}
                    />
                  }
                  compactVisual={
                    <CallMapMini
                      report={report}
                      durationMs={result.transcript.duration_ms}
                      onSeek={playFrom}
                    />
                  }
                  onDownload={() => void downloadReport()}
                  onRequestDeletion={() => setDeleteConfirm(true)}
                />
                {submission && deleteConfirm && (
                  <div className={styles.reportDeleteConfirm} role="alert">
                    <p>
                      Remove this recording and its report? This cannot be
                      undone.
                    </p>
                    <div>
                      <button
                        data-sx-feature="analysis_studio_delete_recording_and_report"
                        className={`${styles.reportAction} ${styles.reportActionDanger}`}
                        type="button"
                        disabled={!!busy || analysisWriteBlocked}
                        onClick={() => void erase()}
                      >
                        Delete recording and report
                      </button>
                      <button
                        data-sx-feature="analysis_studio_keep_call"
                        className={styles.reportAction}
                        type="button"
                        disabled={!!busy}
                        onClick={() => setDeleteConfirm(false)}
                      >
                        Keep call
                      </button>
                    </div>
                  </div>
                )}
                <ReportModes
                  label="Explore your sales report"
                  onViewChange={setReportView}
                  onSelectEvidence={seek}
                  onSelectContextualPlayback={seekWithContext}
                  structure="pillars"
                  prospectControls={
                    submission && !embedded ? (
                      <ProspectLinkControl
                        submissionId={submission.id}
                        transcript={result.transcript}
                        onSelectEvidence={seek}
                      />
                    ) : undefined
                  }
                  lightSurface={resolvedTheme !== "dark"}
                  boundCallId={submission?.id}
                  documentData={{
                    report,
                    transcript: result.transcript,
                    callRecord: result.callRecord,
                    title: callTitle(
                      result.label,
                      sentFile?.name ?? "Sales XRay call report",
                    ),
                    callType: result.callRecord?.call_type ?? undefined,
                    callLength: formatClock(result.transcript.duration_ms),
                    analysisBasis: {
                      recordingLength: formatClock(
                        result.transcript.duration_ms,
                      ),
                      transcriptRevision: report.transcript_revision,
                    },
                  }}
                  panels={[
                    {
                      id: "overview",
                      label: "Overview",
                      content: (
                        <>
                          <OverviewHook
                            report={report}
                            transcript={result.transcript}
                            callId={submission?.id ?? null}
                            onSeek={playFrom}
                            onUnlock={() => router.push("/login")}
                          />
                          {/* A lead's call: the report ends in the next
                              action (round-2 board 1). */}
                          {shownLead && !embedded ? (
                            <ReportCallNext
                              leadId={shownLead.leadId}
                              name={shownLead.name}
                            />
                          ) : null}
                        </>
                      ),
                    },
                    {
                      id: "moments",
                      label: "Moments",
                      content: (
                        <ReportMoments
                          report={report}
                          callId={submission?.id ?? null}
                          transcript={result.transcript}
                          onSelectEvidence={seek}
                          onSelectContextualPlayback={seekWithContext}
                          onUnlock={() => router.push("/login")}
                        />
                      ),
                    },
                    {
                      id: "prospect",
                      label: "Prospect",
                      content: (
                        <>
                          {submission && !embedded && (
                            <ProspectLinkControl
                              submissionId={submission.id}
                              transcript={result.transcript}
                              onSelectEvidence={seek}
                            />
                          )}
                          <KeyFacts
                            callId={submission?.id ?? null}
                            transcript={result.transcript}
                            report={report}
                            durationMs={result.transcript.duration_ms}
                            onSeek={playFrom}
                          />
                          <ProspectSnapshot
                            report={report}
                            callId={submission?.id ?? null}
                            transcript={result.transcript}
                            onSelectEvidence={seek}
                            onUnlock={() => router.push("/login")}
                          />
                        </>
                      ),
                    },
                    {
                      id: "next-call-plan",
                      label: "Next-call plan",
                      compactLabel: "Next-call",
                      content: (
                        <NextCallPlan
                          report={report}
                          callId={submission?.id ?? null}
                          transcript={result.transcript}
                          onSelectEvidence={seek}
                          onUnlock={() => router.push("/login")}
                        />
                      ),
                    },
                    {
                      id: "skills",
                      label: "Sales skills",
                      compactLabel: "Skills",
                      content: (
                        <SalesSkills
                          dimensions={report.dimensions}
                          callId={submission?.id ?? null}
                          transcript={result.transcript}
                          onSelectEvidence={seek}
                        />
                      ),
                    },
                    {
                      id: "signals",
                      label: "Call signals",
                      content: (
                        <CallSignals
                          callId={submission?.id ?? null}
                          transcript={result.transcript}
                          onSeek={playFrom}
                        />
                      ),
                    },
                    {
                      id: "transcript",
                      label: "Transcript",
                      content: (
                        <ReportTranscript
                          transcript={result.transcript}
                          callId={submission?.id ?? null}
                          language="en"
                          onSelect={(segment) =>
                            seekTo({
                              segment_id: segment.id,
                              quote: segment.text,
                              start_ms: segment.start_ms,
                              end_ms: segment.end_ms,
                            })
                          }
                        />
                      ),
                    },
                    {
                      id: "raw-data",
                      label: "Raw data",
                      content: (
                        <ReportRawData
                          callId={submission?.id ?? null}
                          transcript={result.transcript}
                          report={report}
                          durationMs={result.transcript.duration_ms}
                          runId={result.runId}
                          onSeek={playFrom}
                        />
                      ),
                    },
                  ]}
                />
                {!embedded ? <ReportScrollRail /> : null}
                <TranscriptReader
                  isOpen={transcriptReaderOpen}
                  onClose={() => setTranscriptReaderOpen(false)}
                  transcript={result.transcript}
                  report={report}
                  callId={submission?.id ?? null}
                  callTitle={callTitle(
                    result.label,
                    sentFile?.name ?? "Sales XRay call report",
                  )}
                  onSeek={playFrom}
                  audioAvailable={Boolean(audio.current)}
                />
              </section>
              <CallAudioDock
                audioRef={audio}
                src={source}
                durationMs={result.transcript.duration_ms}
                title={
                  sentFile?.name ??
                  callTitle(result.label, "Your saved sales call")
                }
                embedded={embedded}
                onPlay={() => setMoment(null)}
                onTimeUpdate={() => {
                  if (
                    moment &&
                    audio.current &&
                    audio.current.currentTime >= moment.end_ms / 1000
                  ) {
                    audio.current.pause();
                  }
                }}
                onSeek={() => setMoment(null)}
                onError={() =>
                  setPlaybackMessage(
                    "Audio playback is unavailable. Your report remains below.",
                  )
                }
              />
            </SourceWaveformProvider>
          )}
        </div>
      </div>
    );

    // Speaker profiles belong to the report. Keying them on the transcript
    // while the call is still analysing rebuilt the whole page when the
    // result arrived, so the panel's wave restarted during "Your report is
    // ready" (owner, 19 Oct: old waveform flashes).
    const reportContent = !report ? (
      content
    ) : (
      <SpeakerServerProfiles
        key={`${submission?.id}:${result?.transcript.revision}:${result?.claimed}:${access?.context?.personId}:${access?.context?.sessionId}:${access?.context?.tenantId}:${access?.authenticated}`}
        callId={submission?.id ?? null}
        transcriptRevision={result?.transcript.revision ?? ""}
        enabled={Boolean(result?.claimed && access?.authenticated === true)}
        transcript={result?.transcript}
      >
        {content}
      </SpeakerServerProfiles>
    );
    if (embedded) return reportContent;
    return (
      <AcquisitionShell
        active={activeRequestedCallId || reportReady ? "calls" : "analyse"}
        authenticated={access?.authenticated === true}
        homeHref={homeHref}
        mobileFit
        allowance={allowance}
        pageName={
          // A saved call is a Report from its first frame, never "Calls".
          reportReady || activeRequestedCallId
            ? reportView === "prospect"
              ? "Prospect"
              : reportView === "coaching"
                ? "Coaching"
                : "Report"
            : undefined
        }
        heroStage={
          !result && !busy && !deletionOnlyId
            ? submission
              ? processingNeedsAttention || progress?.run_state === "failed"
                ? "attention"
                : waitingForApproval && !plan?.accepted
                  ? "ready"
                  : "processing"
              : "welcome"
            : undefined
        }
      >
        {reportContent}
      </AcquisitionShell>
    );
  }
}

function errorTitle(error: unknown, statusOnly: boolean) {
  if (statusOnly && !isFinalStatusAnswer(error))
    return "Can’t refresh this call’s status";
  if (error instanceof AcquisitionError) {
    if (error.status === 401) return "You’re signed out";
    if (error.reason === "call_too_long") return "This call is too long";
    if (error.reason === "trial_allowance_insufficient")
      return "Not enough analysis minutes";
    if (error.reason === "trial_ended") return "Your free trial has ended";
    if (error.reason === "trial_used") return "Your 3 free hours are used";
    if (error.status === 403) return "Access needs a check";
    if (error.status === 404) return "Call not found";
    if (error.status === 429) return "One moment";
  }
  return "That didn’t go through";
}

/** The message, with any request reference as a small copyable chip. */
function ErrorMessage({ message }: { message: string }) {
  const [copied, setCopied] = useState(false);
  const match = /\s*Request reference: ([^\s]+?)\.?$/.exec(message);
  const text = match ? message.slice(0, match.index) : message;
  const reference = match?.[1];
  return (
    <>
      <p className={styles.errorText}>{text}</p>
      {reference ? (
        <button
          data-sx-feature="analysis_studio_copied"
          type="button"
          className={styles.errorRef}
          title={`Request reference: ${reference}`}
          onClick={() => {
            void navigator.clipboard
              ?.writeText(reference)
              .then(() => setCopied(true))
              .catch(() => {});
          }}
        >
          <Copy size={12} aria-hidden="true" />
          {copied ? "Reference copied" : `Ref ${reference.slice(0, 8)}`}
        </button>
      ) : null}
    </>
  );
}
