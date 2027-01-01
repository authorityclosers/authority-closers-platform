"use client";

/**
 * One lead, made for calling from a phone: a big Call button, then "How did
 * the call go?" the moment the seller is back from the dialer, then the
 * details, the owner and the history. CallingLoop is NeoDove's "Start": one
 * lead at a time, and the next one appears only after this one is saved.
 */

import { useCompanyArea } from "../company-areas";
import { isCompanyApp, useCompanyApp } from "../company-app";
import { CallWhen, calledWords } from "./call-when";
import { MISSED } from "./missed-word";
import type { NextUp } from "./next-up";
import { appOrigin } from "../app-origin";
import { identityOf } from "../calls-cache";
import { WhatsAppLogo } from "./brand-glyphs";
import { StageGlyph } from "./journey/stage-glyph";
import { Fold } from "./lead-fold";
import { lastCallOf, wantsOf } from "./lead-now";
import { LeadWants, StageTrack } from "./lead-now-parts";
import now from "./lead-now.module.css";
import { SlideText } from "../report-library/call-parts";
import { InterestPick } from "./interest-pick";
import {
  notifyLeadEvidenceChanged,
  usePhoneEvidenceRefresh,
} from "./use-phone-evidence-refresh";
import { AutoCaptureState } from "./auto-capture-state";
import {
  UsersRound,
  MapPin,
  ChevronDown,
  ArrowLeft,
  ArrowRightLeft,
  ArrowUp,
  BellPlus,
  Ban,
  CalendarCheck,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronRight,
  CircleX,
  Clock,
  FileText,
  History as HistoryIcon,
  Link2,
  Mail,
  MessageCircle,
  MessageSquareText,
  Mic,
  MoreHorizontal,
  MoreVertical,
  NotebookPen,
  Pencil,
  Phone,
  PhoneMissed,
  PhoneCall,
  PhoneOff,
  Repeat,
  Shuffle,
  Trash2,
  Workflow,
  X,
  Info,
  Plus,
  ListChecks,
  ListPlus,
  Sparkles,
  ThumbsUp,
  Upload,
  UserPlus,
  Inbox,
  CalendarPlus,
  RefreshCw,
  UserCheck,
  type LucideIcon,
  ClipboardList,
  ListTree,
  MessagesSquare,
} from "lucide-react";
import Link from "next/link";
import {
  Fragment,
  isValidElement,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type CSSProperties,
  useMemo,
} from "react";

import { createPortal, flushSync } from "react-dom";

import { storyHref, type UploadPolicy } from "../acquisition-client";
import { dismissNotice, notify } from "../notice-center";
import { unsentWrites, useWrites } from "../sync/write-queue";
import { rememberOpened } from "../pick-up";
import { useDesktopUi } from "../shell/calm/desktop-ui";
import { OlderDetailLine } from "../shell/calm/older/bring-back";
import { refusedKept } from "../shell/kept-data";
import { keepLead, keptLead, keptLeadName, sameLead } from "./lead-kept";
import { plainTap } from "../shell/step-back";
import { useCanHere } from "../workspace-role";
import { useWorkspaceAccess } from "../workspace-access";
import {
  answerAccount,
  answerLater,
  answeredCallFor,
  askAgain,
  callAnswered,
  endedBefore,
  leadDidntOpen,
  leadOpened,
  releaseCallToAnswer,
  useCallToAnswer,
  useLaterAnswers,
  type PendingAnswer,
} from "./pending-answer";
import {
  ANSWER_STATE_EVENT,
  answerKey,
  clearAnswerState,
  keepAnswerState,
  readAnswerState,
  type AnswerPicks,
} from "./after-call-draft";
import { noteStageUsed, usedMost } from "./used-stages";
import { haptic } from "../ui/haptics";
import { isPlaying, playSound } from "../sounds/player";
import { playsFor } from "../sounds/prefs";

/** A done thing felt and heard (owner, live bench, 12 Dec 2026): a success
 *  haptic and the person's own Success sound (Settings, Sounds; "None" is
 *  quiet), never over a ringing call. */
function cheer() {
  haptic("success");
  if (isPlaying(playsFor("sx.incoming_call"))) return;
  playSound(playsFor("sx.report_ready"));
}
import { useFlow } from "../telemetry-flows";
import { KnownCard } from "../ai-memory/known-card";
import { shortName } from "../ai-memory/words";
import { CallFacts } from "../call-engine/call-facts";
import { Avatar, Badge, Button, Empty, Field } from "../ui/kit";
import { look, one } from "../ui/one/one";
import {
  commandId,
  leadLink,
  addNote,
  ago,
  agoShort,
  dialPhone,
  dispose,
  displayPhone,
  editLead,
  FIELD_LABELS,
  followUpPassed,
  isNewestCall,
  leadHasCall,
  HELD_MESSAGE,
  LeadsError,
  localInputValue,
  logPhoneCall,
  confirmPhoneCall,
  markCallMistake,
  movePipeline,
  setCallPrivacy,
  undoCallMistake,
  nextCallTime,
  peekPendingCall,
  readLead,
  readInterests,
  undoAppChange,
  readNext,
  rememberCall,
  takePendingCall,
  when,
  type CallTime,
  type Desk,
  type Disposition,
  type LeadDetail,
  type LeadEvent,
  type LeadRow,
  type OutreachGuard,
  type Stage,
  heldByLimits,
  leadAfterMove,
  logTouch,
  readOutreach,
  setFollowUp,
  undoResult,
} from "./leads-client";
import { PersonAvatar } from "../people/person-avatar";
import { ReassignSheet } from "./reassign-sheet";
import { GiveLead, GiveLeadSheet } from "./give-lead";
import { CallLink } from "./call-link";
import type { FirstTapEvent } from "./first-tap";
import { callStep } from "./phone-call-steps";
import { CompanyCallStrip, useCompanyCall } from "./company-call";
import { LeadTasks } from "./lead-tasks";
import { LeadEmail } from "../email/lead-email";
import { AddTaskSheet } from "./add-task-sheet";
import { ReminderTime, reminderAt } from "./reminder-time";
import {
  isLaterPreset,
  isReminderPreset,
  laterTime,
  tomorrowMorning,
  type LaterPreset,
  type ReminderPreset,
} from "./reminder-times";
import { AskDipakSheet } from "../shell/ask-deepak";
import {
  EMPTY_MEETING,
  MeetingBlock,
  ReasonBlock,
  meetingReady,
  meetingStart,
  type MeetingDraft,
} from "./pipeline/blocks";
import { RemindSheet } from "./remind-sheet";
import {
  chatDays,
  chatDayTitle,
  runningChat,
  useLeadConversations,
  type ChatDay,
} from "./lead-chats";
import { chatFacts, chatOrigin } from "./chat-origin";
import { SocialThread } from "./social-thread";
import { WhatsAppThread } from "./whatsapp-thread";
import {
  lastTouchChannel,
  OutreachLine,
  OverrideSheet,
  TouchLine,
  TouchSheet,
  canPass,
  isHeld,
  whyWords,
} from "./outreach";
import { MaybeSame, MergedInto } from "./lead-same";
import { contactSoFar, LeadSignals, ReEnquiry } from "./lead-signals";
import { dueWords, whyLine } from "./desk-view";
import { onLeadPage } from "./task-words";
import type { Kind, StageView } from "./journey/journey-client";
import { stageTone as stageDot } from "./journey/stage-look";
import { firstContactWords, inOneLine, ownerNote } from "./owner-words";
import { arrivedAt, cameInWords, fullTime, metaWhen } from "./arrival";
import { eventText, upperFirst } from "./event-text";
export { eventText };
import { several, usePipelines } from "./use-pipelines";
import { afterCall, isAnswered, unanswered } from "./after-call";
import type { LeadShown } from "./lead-handoff";
import {
  afterCallStart,
  AUTO_ANALYSIS_SETTINGS_HREF,
  markNudged,
  notNow,
} from "./auto-start";
import {
  readAutoAnalysis,
  type AutoAnalysis,
} from "../settings/auto-analysis-client";
import { AutoAnalysisSheet } from "../settings/auto-analysis-sheet";
import { uploadsByItself } from "../settings/call-uploads/call-uploads-rules";
import { resumeAfterAgreeing } from "../settings/resume-after-agreeing";
import {
  MessageSetup,
  MessageSheet,
  OpenMessage,
  type MessageTarget,
} from "./message-sheet";
import {
  askCallAccess,
  autoCaptureStatus,
  buzz,
  callLogStatus,
  checkWarning,
  forgetCall,
  inPhoneApp,
  missedReason,
  onPhoneCall,
  onPhoneSignal,
  pendingRecordings,
  phoneStatus,
  readLastCall,
  readPhoneRecording,
  recordingHandled,
  setupOpen,
  startPhoneCall,
  type NativeCall,
  type NativeRecording,
  type PendingRecording,
} from "./native-phone";
import {
  forgetIPhoneCall,
  hasIPhoneTools,
  lastIPhoneCall,
  onIPhoneCall,
  placeIPhoneCall,
} from "../shell/iphone-tools";
import { leaveAtRow, leftAtRow, useBackAtRow } from "./notes/left-at";
import {
  pickSimulation,
  readUploadPolicy,
  runRecordingUpload,
  type AppCallRecordingTarget,
  type UploadConsent,
  runSimulatedCall,
  STEP_LABELS,
  type SimulationPick,
  type SimulationStep,
} from "./simulated-call";
import { SuggestedStage, SuggestionHint } from "./journey/stage-suggestion";
import { amountOf, RUPEES } from "./pipeline/blocks";
import { inr } from "../dashboard/revenue-client";
import { MeetingCard } from "./pipeline/meeting-card";
import type { Moved } from "./pipeline/pipeline-client";
import pipe from "./pipeline/pipeline.module.css";
import { StageSheet } from "./pipeline/stage-sheet";
import { sourceBadge } from "./pipeline/timeline";
import { askFeedback } from "../feedback/ask";
import { DeleteLeadsSheet, type Doomed } from "./delete-leads";
import { Sheet } from "./sheet-frame";
import { useBackClose } from "../ui/back-close";
import { Sheet as Picker } from "../ui/sheet";
import deleteStyles from "./delete-leads.module.css";
import { keepDraft, readDraft, wordsLeft } from "./drafts";
import {
  hasRecording,
  LinkUploadedCall,
  recordingPickWords,
  uploadProblem,
} from "./another-recording";
import styles from "./leads.module.css";
import { leadComingStands } from "./lead-coming";
import { LeadOpeningSkeleton } from "./lead-opening-skeleton";
import lens from "../ui/call-lens/call-lens.module.css";
import { LeadBrief } from "./lead-brief";
import { LeadPageFrame } from "./lead-page-frame";
import page from "./lead-page.module.css";
import wrap from "./wrap-up.module.css";
import { WrapBack, WrapUpDone, WrapUpFrame } from "./wrap-up";
import { openThings, useAgreed, type OpenThings } from "./call-agreed";
import { CallDoor } from "./call-door";
import { CallThings } from "./call-things";
import type { Commitment } from "../call-engine/call-data-client";
import { MissReasons, NextTry } from "./not-connected";
import { PriceAsk } from "./price-ask";
import { PriceLine, PriceSheet, usePriceHeard } from "./price-line";
import {
  NO_PRICE,
  priceOf,
  recordingAsked,
  type PriceDraft,
} from "./price-talk";
import { headerSource, sourceKind, SourceMark } from "./source-mark";
import { mainPath, StageStepper } from "./stage-stepper";
import { wallClock } from "./zone-clock";
import { SteadyWord } from "./steady-word";
import { useTradeWords } from "./trade-words";
import { LeadTagsLine } from "./tag-sheet";

// Sources whose leads arrive with a form's own answers worth showing.
/**
 * A picked form answer as words. Meta sends the option's key, not its text:
 * "sales_head_/_sales_manager" → "Sales head / sales manager". Anything with a
 * space, a capital, an @ or a web address is what the person typed, and stays.
 */
export function formAnswer(value: string): string {
  const typed = /[\s@]|:\/\/|^www\./.test(value);
  if (typed || !value.includes("_") || value !== value.toLowerCase())
    return value;
  const words = value.replace(/_+/g, " ").trim();
  return words ? words[0].toUpperCase() + words.slice(1) : value;
}

const FORM_SOURCES = new Set(["meta", "webhook", "sheet", "csv", "google_ads"]);

const NO_RETRY = new Set([
  "invalid_number",
  "incoming_not_available",
  "not_in_use",
]);

/* ---------- After the call ---------- */

type Talk = "talked" | "missed" | null;
/** A follow-up's time: the shared reminder presets (owner, 22 Nov 2026), an
 *  older chip ("This evening", "Next week"), or a picked date and time. */
type Pick = CallTime | ReminderPreset | LaterPreset | "custom";

const NEXT: { key: Stage; label: string; sub: string; tone: string }[] = [
  {
    key: "interested",
    label: "Interested",
    sub: "Wants to buy or see more",
    tone: "warm",
  },
  {
    key: "follow_up",
    label: "Call back later",
    sub: "Asked to talk another time",
    tone: "later",
  },
  { key: "won", label: "Won", sub: "They bought", tone: "good" },
  { key: "lost", label: "Not interested", sub: "Close this lead", tone: "bad" },
];

const TONES: Record<string, string> = {
  interested: "warm",
  follow_up: "later",
  won: "good",
  lost: "bad",
};

type Choice = {
  id: string;
  key: Stage;
  step?: string;
  label: string;
  sub: string;
  tone: string;
};

/** Pressed at the touch itself, before React paints (production 161, 3 Nov
 *  2026): the button shows it took the tap, and the CSS reads data-pressed.
 *  The press leaves the focus in the field, so the phone's keyboard stays up
 *  until the save lands: the field losing focus closed the keyboard and
 *  brought the call bar back under the finger, and the first tap missed. */
const pressMark = {
  onPointerDown: (event: {
    currentTarget: HTMLElement;
    preventDefault: () => void;
  }) => {
    event.preventDefault();
    event.currentTarget.setAttribute("data-pressed", "");
  },
  onPointerUp: (event: { currentTarget: HTMLElement }) =>
    event.currentTarget.removeAttribute("data-pressed"),
  onPointerCancel: (event: { currentTarget: HTMLElement }) =>
    event.currentTarget.removeAttribute("data-pressed"),
  onPointerLeave: (event: { currentTarget: HTMLElement }) =>
    event.currentTarget.removeAttribute("data-pressed"),
};

/** What a seller picks after a call that connected: the business's own stages
 *  (Lead stages), else the desk's four. */
export function stageChoices(detail: {
  stage_choices?: LeadDetail["stage_choices"];
}): Choice[] {
  const own = (detail.stage_choices ?? []).filter((item) => TONES[item.kind]);
  if (!own.length) return NEXT.map((item) => ({ ...item, id: item.key }));
  return own.map((item) => ({
    id: item.key,
    key: item.kind,
    step: item.key,
    label: item.label,
    sub: item.meaning,
    tone: TONES[item.kind],
  }));
}

/** The stage a lead already has, chosen again after "We talked" (UX study item 6). */
export function stageAfterTalk(stage: Stage): Stage | null {
  return stage === "interested" || stage === "follow_up" ? stage : null;
}

function timeOf(
  pick: Pick | null,
  custom: string,
  hours: TeamHours | null = null,
  now: Date = new Date(),
): Date | null {
  if (pick === null) return null;
  if (pick === "custom" || isReminderPreset(pick))
    return reminderAt(pick, custom, now, hours);
  // "This evening", picked before six and saved after it: still ahead.
  if (pick === "evening" && laterTime(pick, now) <= now)
    return nextCallTime(pick, now);
  if (isLaterPreset(pick)) return laterTime(pick, now, hours);
  return nextCallTime(pick, now);
}

/** A next call's time that is over already (half a minute's grace). */
const isPast = (at: Date | null) =>
  at !== null && at.getTime() < Date.now() - 30_000;

/** The follow-up time outside the wrap-up: the shared reminder picker. */
function TimePicker({
  label,
  pick,
  custom,
  hours,
  onPick,
  onCustom,
  later = false,
}: {
  label: string;
  pick: Pick;
  custom: string;
  hours: TeamHours | null;
  onPick: (pick: Pick) => void;
  onCustom: (value: string) => void;
  /** After a talk: This evening, In 2 days and Next week too. */
  later?: boolean;
}) {
  return (
    <div className={styles.outcomeStep}>
      <ReminderTime
        label={label}
        pick={pick}
        custom={custom}
        hours={hours}
        other={timeOf(pick, custom, hours)}
        onPick={onPick}
        onCustom={onCustom}
        onLater={later ? onPick : undefined}
      />
    </div>
  );
}

/** A stage's name may break after a "/" ("Meeting/Demo scheduled" ran to the
 *  tile's edge on a 360 px phone, persona QA 31 Oct 2026); the words stay whole. */
function breakable(label: string): ReactNode {
  return label.split("/").map((part, at) => (
    <Fragment key={at}>
      {at > 0 ? (
        <>
          /<wbr />
        </>
      ) : null}
      {part}
    </Fragment>
  ));
}

/** On a touch screen, true while a field is being typed into: the call bar
 *  steps aside for the keyboard (ph2-20, 1 Nov 2026). Exported for tests. */
export function useTyping(): boolean {
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    if (!window.matchMedia?.("(pointer: coarse)").matches) return;
    const editable = (target: EventTarget | null) =>
      target instanceof HTMLTextAreaElement ||
      (target instanceof HTMLInputElement &&
        !["checkbox", "radio", "button", "submit"].includes(target.type)) ||
      (target instanceof HTMLElement && target.isContentEditable);
    // The bug reporter's own box doesn't count: its picture shows the page
    // as it was at the shake, Call bar and all (Dipak, 20 Dec 2026).
    const reporter = (target: EventTarget | null) =>
      target instanceof Element && !!target.closest("[data-bug-reporter]");
    const onIn = (event: FocusEvent) => {
      if (!reporter(event.target)) setTyping(editable(event.target));
    };
    const onOut = (event: FocusEvent) => {
      if (!reporter(event.relatedTarget))
        setTyping(editable(event.relatedTarget));
    };
    document.addEventListener("focusin", onIn);
    document.addEventListener("focusout", onOut);
    return () => {
      document.removeEventListener("focusin", onIn);
      document.removeEventListener("focusout", onOut);
    };
  }, []);
  return typing;
}

/** The lead's tries, one count for its page: the call history's "Tried 5
 *  times" and the after-call question's "Tries: 5" (Redmi QA batch 12, 13 Nov
 *  2026: the question said 3 under a history that said 5). Its attempts, its
 *  calls, or the calls the phone logged by itself, whichever is most. */
export function triesOf(detail: {
  events: LeadDetail["events"];
  // Written out: this file's own Pick (the follow-up picker's) hides TypeScript's.
  lead: { attempts?: number | null; calls?: number | null };
}): number {
  const phoneTalks = detail.events.filter(
    (event) =>
      event.kind === "call" && event.via === "phone" && event.connected,
  ).length;
  return Math.max(answersOf(detail), detail.lead.calls ?? 0, phoneTalks);
}

/** The answers that stand: one taken back with Undo and given again is one
 *  try, not two (the server counts both). */
export function answersOf(detail: {
  events: LeadDetail["events"];
  lead: { attempts?: number | null };
}): number {
  const takenBack = detail.events.filter(
    (event) => event.kind === "result" && event.answer_undone,
  ).length;
  return Math.max(0, (detail.lead.attempts ?? 0) - takenBack);
}

/** The seller's own newest call out that their phone logged, while nothing was said of it. */
export function unansweredCall(
  detail: { events: LeadDetail["events"] } | null,
): { startedMs: number; appCallId?: string } | null {
  const last = detail?.events.find(
    (event) =>
      (event.kind === "call" && !event.mistake) ||
      (event.kind === "result" && !event.answer_undone),
  );
  if (
    last?.kind !== "call" ||
    last.via !== "phone" ||
    last.direction !== "outgoing" ||
    !last.can_hide ||
    last.private
  )
    return null;
  return {
    startedMs: Date.parse(last.at),
    ...(last.app_call_id ? { appCallId: last.app_call_id } : {}),
  };
}

/** The history with ``call`` marked as made by mistake, before the server has said so. */
export function withMistake(
  events: LeadDetail["events"],
  call: { startedMs: number; appCallId?: string } | null,
): LeadDetail["events"] {
  const at = events.findIndex(
    (event) =>
      event.kind === "call" &&
      event.can_hide &&
      (call?.appCallId
        ? event.app_call_id === call.appCallId
        : !!call && Date.parse(event.at) === call.startedMs),
  );
  return events.map((event, index) =>
    // No Undo yet: there is nothing on the server to take back.
    index === at ? { ...event, mistake: true, can_hide: false } : event,
  );
}

/**
 * The after-call sheet's two lines of context (competitor teardown 17, 1 Nov
 * 2026; NeoDove's dispose popup, HubSpot's call header): the last answer and
 * what was said, and the tries so far. Nothing to tap: no extra step.
 */
export function lastWord(
  detail: { events: LeadDetail["events"]; lead: LeadDetail["lead"] },
  now: Date = new Date(),
): { last: string | null; tries: string | null } {
  const answer = detail.events.find(
    (event) => event.kind === "result" && !event.answer_undone,
  );
  const said = answer?.note?.replace(/\s+/g, " ").trim();
  const last = answer
    ? [
        `Last: ${
          answer.connected
            ? (answer.stage_label ?? "Talked")
            : (answer.reason_label ?? "No answer")
        }`,
        said ? `“${said.length > 40 ? `${said.slice(0, 39)}…` : said}”` : null,
        dayLabel(answer.at, now),
      ]
        .filter(Boolean)
        .join(" · ")
    : null;
  const count = triesOf(detail);
  const tries = count
    ? [
        `Tries: ${count}`,
        answer && !answer.connected
          ? `last ${(answer.reason_label ?? "no answer").toLowerCase()} ${clockTime(answer.at)}`
          : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : null;
  return { last, tries };
}

/** The question's two answers. What belongs to each comes after it. */
const WRAP_ANSWERS: {
  key: "talked" | "no_answer";
  label: string;
  tone: string;
  icon: LucideIcon;
}[] = [
  { key: "talked", label: "We talked", tone: "good", icon: CheckCircle2 },
  { key: "no_answer", label: "Not connected", tone: "info", icon: PhoneMissed },
];

/** Not connected with no reason said: the history's "No answer", as before. */
const PLAIN_MISS = "did_not_pick";

/** The saved answer in its words, for one kept on this phone. */
export function wrapLabel(talk: Talk, reason: string | null): string {
  if (talk === "talked") return "We talked";
  return MISSED.find((item) => item.key === reason)?.label ?? "Didn't talk";
}

/** One of the wrap-up's next steps after "We talked" (round-2 board 1, option
 *  B, step 2): plain words over the organisation's own stages. */
export type WrapNext = {
  id: "interested" | "send-details" | "meeting" | "call-back" | "lost";
  label: string;
  icon: LucideIcon;
  stage: Stage;
  step: string | null;
  /** Send details: the note says what was promised (as the quick answer did). */
  note?: string;
  /** Not interested: its reason, when the organisation's Lost has it. */
  reason?: string;
};

/**
 * The wrap-up's small 2x2 set (v1.93, owner 22 Nov 2026): Interested, Send
 * details, Meeting booked (a stage whose move asks for a meeting) or else Call
 * back, and Not interested; each lands on a stage the server already offers, and
 * a set without one of them is just smaller. The rest stay behind Change stage.
 */
export function wrapNexts(detail: {
  stage_choices?: LeadDetail["stage_choices"];
  moves?: LeadDetail["moves"];
}): WrapNext[] {
  const choices = stageChoices(detail);
  const moves = detail.moves ?? [];
  const meetingStep = (step?: string) =>
    !!step &&
    moves.some((move) => move.step === step && move.needs.includes("meeting"));
  const on = (choice: Choice) => ({
    stage: choice.key,
    step: choice.step ?? null,
  });
  const interested = choices.find(
    (item) => item.key === "interested" && !meetingStep(item.step),
  );
  const later = choices.find((item) => item.key === "follow_up");
  const meeting = choices.find((item) => meetingStep(item.step));
  const lost = choices.find((item) => item.key === "lost");
  const lostReasons =
    moves.find((move) => move.step === lost?.step)?.reasons ?? [];
  const out: WrapNext[] = [];
  if (interested)
    out.push({
      id: "interested",
      label: "Interested",
      icon: ThumbsUp,
      ...on(interested),
    });
  if (later)
    out.push({
      id: "send-details",
      label: "Send details",
      icon: FileText,
      ...on(later),
      note: "Asked for the details: send them.",
    });
  if (meeting)
    out.push({
      id: "meeting",
      label: "Meeting booked",
      icon: CalendarCheck,
      ...on(meeting),
    });
  else if (later)
    out.push({
      id: "call-back",
      label: "Call back",
      icon: Clock,
      ...on(later),
    });
  if (lost)
    out.push({
      id: "lost",
      label: "Not interested",
      icon: CircleX,
      ...on(lost),
      reason: lostReasons.some((item) => item.key === "not_interested")
        ? "not_interested"
        : undefined,
    });
  return out;
}

/**
 * The most likely next step, chosen before the seller taps (v1.93): the stage
 * the last call suggests, else the lead's own open stage, else Interested. Send
 * details is never assumed (it writes a note). Null: nothing in the set fits
 * the lead's stage, which then stays chosen with the other stages open.
 */
export function likelyNext(
  nexts: WrapNext[],
  {
    suggested,
    stage,
    step,
  }: { suggested: string | null; stage: Stage | null; step: string | null },
): WrapNext | null {
  const plain = nexts.filter((item) => item.id !== "send-details");
  return (
    (suggested ? plain.find((item) => item.step === suggested) : undefined) ??
    (stage
      ? (plain.find((item) => item.stage === stage && item.step === step) ??
        null)
      : (plain.find((item) => item.id === "interested") ?? null))
  );
}

/** The team's hours as the after-call screen reads them (the lead's
 *  ``work_hours``): days (0 is Monday), "HH:MM" start and end, their clock, and
 *  the company's days off ("2026-12-25"). */
export type TeamHours = {
  days: number[];
  start: string;
  end: string;
  timezone?: string;
  days_off?: string[];
};

/** No hours set: the common working day, every day, in the phone's own clock
 *  (v1.93's rule, kept as the fallback). */
const COMMON_DAY: TeamHours = {
  days: [0, 1, 2, 3, 4, 5, 6],
  start: "09:30",
  end: "19:30",
};

/** The moment a wall clock (a date, then minutes into it) is in a time zone. */
function fromWallClock(
  year: number,
  month: number,
  day: number,
  minutes: number,
  timeZone?: string,
): Date {
  const wanted = Date.UTC(year, month - 1, day, 0, minutes);
  let at = wanted;
  for (let round = 0; round < 2; round += 1) {
    const seen = wallClock(new Date(at), timeZone);
    const got = Date.UTC(seen.year, seen.month - 1, seen.day, 0, seen.minutes);
    at += wanted - got;
  }
  return new Date(at);
}

const clockMinutes = (value: string) => {
  const [hours, minutes] = value.split(":").map(Number);
  return (hours ?? 0) * 60 + (minutes ?? 0);
};

/**
 * The first moment from ``at`` the team works (v1.93.1, owner 22 Nov 2026: the
 * team's real hours, days off skipped, in the team's clock): ``at`` itself when
 * it is inside the hours, else the next open day's 10:00, or its opening when
 * that is later (never before it opens). A day the company is off counts as a
 * weekday it doesn't work (23 Dec 2026).
 */
export function inTeamHours(at: Date, hours: TeamHours | null = null): Date {
  const team = hours?.days.length ? hours : null;
  const day = team ?? COMMON_DAY;
  const zone = team ? (team.timezone ?? "Asia/Kolkata") : undefined;
  const opens = clockMinutes(day.start);
  const closes = clockMinutes(day.end);
  const here = wallClock(at, zone);
  const off = new Set(team?.days_off ?? []);
  const works = (date: Date) =>
    day.days.includes((date.getUTCDay() + 6) % 7) &&
    !off.has(date.toISOString().slice(0, 10));
  if (
    works(new Date(Date.UTC(here.year, here.month - 1, here.day))) &&
    here.minutes >= opens &&
    here.minutes <= closes
  )
    return at;
  const slot = 10 * 60 > opens && 10 * 60 < closes ? 10 * 60 : opens;
  // Every week has a working day; a day off takes away one of them at most.
  for (let ahead = 0; ahead <= 7 * (1 + off.size); ahead += 1) {
    const date = new Date(
      Date.UTC(here.year, here.month - 1, here.day + ahead),
    );
    if (!works(date)) continue;
    const begins = fromWallClock(
      date.getUTCFullYear(),
      date.getUTCMonth() + 1,
      date.getUTCDate(),
      slot,
      zone,
    );
    if (begins.getTime() > at.getTime()) return begins;
  }
  return at;
}

/** A time for the follow-up field: the Tomorrow morning chip's own when it
 *  is that (the team's opening, owner 22 Nov 2026). */
function asPick(
  at: Date,
  now: Date,
  hours: TeamHours | null = null,
): { pick: Pick; custom: string } {
  const tomorrow = tomorrowMorning(now, hours);
  return {
    pick: at.getTime() === tomorrow.getTime() ? "morning" : "custom",
    custom: localInputValue(at),
  };
}

/**
 * A missed call's next try, chosen for the seller and sent as the follow-up
 * (v1.93 judge round 3: the desk's own retry fell at 4 am; v1.93.1: in the
 * team's real hours). The desk's gap (1 hour the first time, then a day) when
 * it lands inside the hours, else the next open slot (``inTeamHours``).
 */
export function daytimeRetry(
  attempts: number,
  now: Date = new Date(),
  hours: TeamHours | null = null,
): { pick: Pick; custom: string } {
  const gapHours = attempts ? 24 : 1;
  const at = new Date(now.getTime() + gapHours * 60 * 60 * 1000);
  at.setSeconds(0, 0);
  const chosen = inTeamHours(at, hours);
  if (chosen.getTime() === at.getTime() && gapHours === 1)
    return { pick: "hour", custom: localInputValue(at) };
  // A day later falls outside the hours (called at 9 pm): tomorrow morning, not
  // the morning after the day it would have skipped.
  if (chosen.getTime() !== at.getTime() && gapHours === 24)
    return talkedNext(now, hours);
  return asPick(chosen, now, hours);
}

/** After a talk, the next call: tomorrow morning (the team's opening, else
 *  10:00), moved into the team's hours. */
export function talkedNext(
  now: Date = new Date(),
  hours: TeamHours | null = null,
): { pick: Pick; custom: string } {
  return asPick(inTeamHours(tomorrowMorning(now, hours), hours), now, hours);
}

/**
 * The wrap-up's follow-up time (v1.93; owner 22 Nov 2026: the shared presets,
 * 1 minute to tomorrow morning, or any date and time, and the exact time it
 * reminds). Null (a missed call's default) leaves the next try to the desk.
 */
function WrapTime({
  label,
  pick,
  custom,
  hours,
  onPick,
  onCustom,
  later = false,
}: {
  label?: string;
  pick: Pick | null;
  custom: string;
  hours: TeamHours | null;
  onPick: (pick: Pick) => void;
  onCustom: (value: string) => void;
  /** After a talk: This evening, In 2 days and Next week too. */
  later?: boolean;
}) {
  return (
    <div className={wrap.time}>
      <ReminderTime
        label={label}
        pick={pick}
        custom={custom}
        hours={hours}
        other={timeOf(pick, custom, hours)}
        onPick={onPick}
        onCustom={onCustom}
        onLater={later ? onPick : undefined}
      />
    </div>
  );
}

/** The wrap-up's note: a white field with a hairline (v1.93); elsewhere as it was. */
function NoteWrap({ on, children }: { on: boolean; children: ReactNode }) {
  return on ? <div className={wrap.note}>{children}</div> : <>{children}</>;
}

/** The follow-up times a kept pick may hold (Pick). */
const KEPT_PICKS: ReadonlySet<string> = new Set([
  "hour",
  "evening",
  "morning",
  "days2",
  "week",
  "someday",
  "m1",
  "m2",
  "m5",
  "m15",
  "m30",
  "custom",
]);
const KEPT_MEETING_PICKS: ReadonlySet<string> = new Set([
  "tomorrow_11",
  "tomorrow_17",
  "in_2_days",
  "custom",
]);

/**
 * The picks kept for this call (B03, after-call-draft.ts), when they still fit
 * this lead: the lead hasn't moved since, no answer was saved since, and each
 * pick is one this question offers. Anything else starts fresh.
 */
function keptPicks(
  found: (AnswerPicks & { savedAt: number }) | null,
  detail: LeadDetail,
): AnswerPicks | null {
  if (!found) return null;
  if (
    (found.leadStage ?? null) !== (detail.lead.stage ?? null) ||
    (found.leadStep ?? null) !== (detail.lead.step ?? null)
  )
    return null;
  if (
    detail.events.some(
      (event) =>
        event.kind === "result" && (Date.parse(event.at) || 0) >= found.savedAt,
    )
  )
    return null;
  const choices = stageChoices(detail);
  const stageOk =
    found.stage === undefined ||
    found.stage === null ||
    choices.some(
      (item) =>
        item.key === found.stage &&
        (item.step ?? null) === (found.step ?? null),
    );
  return {
    ...found,
    reason:
      found.reason && MISSED.some((item) => item.key === found.reason)
        ? found.reason
        : found.reason === null
          ? null
          : undefined,
    stage: stageOk ? found.stage : undefined,
    step: stageOk ? found.step : undefined,
    next: found.next && KEPT_PICKS.has(found.next) ? found.next : undefined,
    retry:
      found.retry === null
        ? null
        : found.retry && KEPT_PICKS.has(found.retry)
          ? found.retry
          : undefined,
    meeting:
      found.meeting &&
      (found.meeting.pick === null ||
        KEPT_MEETING_PICKS.has(found.meeting.pick))
        ? found.meeting
        : undefined,
  };
}

/** "Did a price come up?" as it was left on this call, or null. */
function keptPrice(found: AnswerPicks | null): PriceDraft | null {
  const said = found?.priceSaid;
  return said === "none" || said === "budget" || said === "quoted"
    ? { said, text: found?.priceText ?? "" }
    : null;
}

/**
 * Where a saved answer put the lead and when its next call is, with Undo while
 * the server allows it: right after Save, or once an answer kept on this phone
 * arrives.
 */
function tellOutcome(
  saved: LeadDetail,
  before: Readonly<{
    stage: LeadDetail["lead"]["stage"];
    step?: LeadDetail["lead"]["step"];
  }>,
  {
    noted,
    onUndone,
  }: {
    /** A note went with it: Undo keeps it, in Notes (ph2-26, 1 Nov 2026). */
    noted: boolean;
    onUndone?: (back: LeadDetail) => void;
  },
) {
  const id = `outcome-${saved.lead.lead_id}`;
  // Says where the lead went and when the next call is (persona QA, 31 Oct
  // 2026: "All changes saved" didn't say where the lead went).
  const moved =
    saved.lead.step !== before.step || saved.lead.stage !== before.stage;
  notify({
    id,
    tone: "success",
    // Where it is, as the title: over the Call bar the card folds to its
    // title alone (Redmi QA batch 10, 13 Nov 2026: "Still Interested · n…").
    title: `${moved ? "Moved to" : "Still"} ${saved.lead.stage_label}`,
    message: [
      saved.lead.next_action_at
        ? `Next call ${when(saved.lead.next_action_at)}`
        : null,
      saved.lead.name,
    ]
      .filter(Boolean)
      .join(" · "),
    timeout: saved.undo_result ? 10000 : 6000,
    // A moment to take it back (the server's undo supersedes; 5 minutes, its seller).
    action: saved.undo_result
      ? {
          label: "Undo",
          run: () => {
            const answer = saved.undo_result;
            if (!answer) return;
            void undoResult(saved.lead, answer.event_id).then(
              (back) => {
                onUndone?.(back);
                notify({
                  id,
                  tone: "info",
                  title: `Undone: back to ${back.lead.stage_label}`,
                  message: noted
                    ? `${back.lead.name} · your note is kept in Notes`
                    : back.lead.name,
                  timeout: 6000,
                });
              },
              (failure: unknown) =>
                notify({
                  id,
                  tone: "error",
                  title:
                    failure instanceof LeadsError
                      ? failure.message
                      : "Can't undo now.",
                  message: saved.lead.name,
                }),
            );
          },
        }
      : undefined,
  });
}

/** This lead's after-call answer still waits on this phone (sync/write-queue.ts). */
const answerWaits = (leadId: string | null) =>
  !!leadId &&
  unsentWrites().some(
    (item) => item.lead === leadId && item.url.endsWith("/dispose"),
  );

/** The moment an answer was kept: its save is looked for from then on. */
const keptAt = () => Date.now();

/** How long Save waits for the call's own answer to be confirmed; the result
 *  is saved then, whatever became of the confirmation. */
export const CONFIRM_WAIT_MS = 3_000;

/** A save on its way this long says that the answer is on this phone. */
export const SLOW_SAVE_MS = 2_500;

/** Done once `step` is, or after `ms`: a line that stalls holds nothing up. */
async function atMost(step: Promise<unknown>, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    step.catch(() => undefined),
    new Promise((resolve) => {
      timer = setTimeout(resolve, ms);
    }),
  ]);
  clearTimeout(timer);
}

/** An answer kept on this phone, in the words the Saved screen says. */
export type KeptAnswer = Readonly<{
  talked: boolean;
  /** The stage picked, as the organisation calls it, or why nobody talked. */
  what: string;
  /** The next call it asked for; null when none was picked. */
  next: string | null;
  noted: boolean;
  /** This phone couldn't store it: it goes only while the app stays open. */
  held?: boolean;
}>;

/** The company's "Interested in" values as last read, while the app runs: the
 *  next question opens with them. */
let interestsKept: { identity: string | null; values: string[] } | null = null;

/** A refused after-call Save in plain words: what went wrong and what to do
 *  next (SX-AFTERCALL, 19 Dec 2026). Null when nothing is wrong: an answer
 *  kept on this phone goes by itself. */
export function saveTrouble(failure: unknown): {
  title: string;
  message: string;
  next: "reload" | "retry" | null;
} | null {
  if (!(failure instanceof LeadsError))
    return {
      title: "Not saved",
      message: "Something went wrong. Your answer is still here: try again.",
      next: "retry",
    };
  if (failure.kept) return null;
  if (failure.status === 409)
    return {
      title: "Someone changed this lead",
      message:
        "Your answer is still here. Reload to see the latest, then Save.",
      next: "reload",
    };
  if (failure.status === 422)
    return {
      title: "Not saved yet",
      message: failure.message,
      next: /reload/i.test(failure.message) ? "reload" : null,
    };
  if (failure.status === 403)
    return {
      title: "You can't save this call",
      message: `${failure.message} Ask your manager.`,
      next: null,
    };
  if (failure.status === 404)
    return {
      title: "This lead is gone",
      message:
        "It was deleted or taken off your desk, so this answer can't be saved.",
      next: null,
    };
  return {
    title: "Not saved",
    message: `${failure.message} Your answer is still here: try again.`,
    next: "retry",
  };
}

/** The same as one line above Save: after a call the question is the whole
 *  screen, and a card would lie over the reason. */
export function troubleLine(failure: unknown): string {
  const said = saveTrouble(failure);
  if (!(failure instanceof LeadsError))
    return `${said?.title}. ${said?.message}`;
  if (!said) return failure.message;
  // Save itself is the way to try again.
  return `${said.title}. ${said.next === "retry" ? failure.message : said.message}`;
}

export function CallOutcome({
  detail,
  submitLabel,
  attention,
  beforeSave,
  onSaved,
  onKept,
  onSaving,
  heard = null,
  onStop,
  upNext = null,
  ask = false,
  onSkip,
  placed = null,
  onMistake,
  onUndone,
  onTouched,
  wrapUp = false,
  manual = null,
  again = null,
}: {
  detail: LeadDetail;
  submitLabel: string;
  /** A call logged by hand: it asks when it was ("Just now", or earlier), and
   *  offers no "I didn't call". */
  manual?: {
    onWhen: (at: number | null) => void;
    /** The id it is saved with, once it is. */
    callId: () => string | undefined;
  } | null;
  /** The saved answer of this call was taken back: it says so, and the same
   *  call gets the new one. */
  again?: { appCallId?: string } | null;
  /** The wrap-up screen after a call: two big answers and a real "I didn't
   *  call", then "What happens next?" alone after a talk. */
  wrapUp?: boolean;
  /** L on a computer: this is the step to fill (it comes into view, focused). */
  ask?: boolean;
  /** Call mode: save and end the round here ("Save and stop here"). */
  onStop?: (next: LeadDetail) => void;
  /** Call mode: who comes after this lead, shown above Save. */
  upNext?: ReactNode;
  /** The seller just came back from the dialer: this card asks first. */
  attention: boolean;
  /** What the phone app saw of the call: it pre-fills the answer. */
  heard?: NativeCall | null;
  /** Logs a call still waiting to be logged; returns the lead as it now is. */
  beforeSave: () => Promise<LeadDetail>;
  onSaved: (next: LeadDetail) => void;
  /** The answer is safe on this phone and goes by itself (no internet): the
   *  seller goes on as after a save. Without it the question stays open and
   *  ends once the answer arrives. */
  onKept?: (answer: KeptAnswer) => void;
  /** This answer is on its way (true), and no longer (false): the question
   *  stays on screen between the two. */
  onSaving?: (on: boolean) => void;
  /** "I didn't call": close the question, saving nothing (ph2-16). */
  onSkip?: () => void;
  /** The call this phone placed, for "Called by mistake"; null when unsure there
   *  was one ("I didn't call" is offered then). */
  placed?: { startedMs: number; appCallId?: string } | null;
  /** "Called by mistake" is saved: the lead as it is now (null: it waits on this
   *  phone and goes by itself). */
  onMistake?: (next: LeadDetail | null) => void;
  /** The saved answer's Undo went through: the lead as it is again. */
  onUndone?: (back: LeadDetail) => void;
  /** The seller began to answer: what arrives now must not start it afresh. */
  onTouched?: () => void;
}) {
  const id = useId();
  const ref = useRef<HTMLElement>(null);
  const companyApp = useCompanyApp();
  const context = lastWord(detail);
  // B03 (10 Dec 2026 sweep): the picks this seller had made on this call's
  // question before Android killed the app or the lead reloaded, kept per
  // person, workspace and call; the question opens where they were.
  const keepIdentity = answerAccount(useWorkspaceAccess()?.context ?? null);
  const keepKey = answerKey(detail.lead.lead_id, heard);
  const [restored] = useState(() =>
    keptPicks(readAnswerState(keepIdentity, keepKey), detail),
  );
  // The phone knows nobody talked: Not connected is chosen, Save one tap away.
  const silent = heard !== null && unanswered(heard);
  const heardMiss = silent ? (missedReason(heard.result) ?? PLAIN_MISS) : null;
  const [talk, setTalk] = useState<Talk>(
    restored?.talk !== undefined
      ? restored.talk
      : silent
        ? "missed"
        : heard?.connected === true
          ? "talked"
          : null,
  );
  // Open Leads: why it is still open, if the seller says (Dipak's handoff).
  const [openReason, setOpenReason] = useState<string | null>(
    restored?.openReason ?? null,
  );
  // Meeting Scheduled asks when; Lost or Junk asks why (persona QA, 31 Oct 2026).
  const [meeting, setMeeting] = useState<MeetingDraft>(
    (restored?.meeting as MeetingDraft | undefined) ?? EMPTY_MEETING,
  );
  const [closeReason, setCloseReason] = useState<string | null>(
    restored?.closeReason ?? null,
  );
  const [closeNote, setCloseNote] = useState(restored?.closeNote ?? "");
  // "Interested in" (SX-AFTERCALL): the lead's own until another is picked.
  const [interest, setInterest] = useState<string | null>(
    restored?.interest !== undefined
      ? restored.interest
      : (detail.lead.interest ?? null),
  );
  const [interestOther, setInterestOther] = useState(
    restored?.interestOther ?? false,
  );
  // "Did a price come up?" (24 Dec 2026): only where the server keeps it.
  const [price, setPrice] = useState<PriceDraft>(
    () => keptPrice(restored) ?? NO_PRICE,
  );
  // An amount this call's report heard already: offered, never filled in.
  const priceHeard = usePriceHeard(
    detail.lead.lead_id,
    detail.takes_price ? recordingAsked(detail.events, heard?.appCallId) : null,
  );
  const tradeWords = useTradeWords(Boolean(detail.takes_price));
  // Null while they are read the first time: the pills' room is kept then, so
  // nothing below moves when they come.
  const [interests, setInterests] = useState<string[] | null>(() =>
    interestsKept?.identity === keepIdentity ? interestsKept.values : null,
  );
  const talked = talk === "talked";
  useEffect(() => {
    if (!talked) return;
    const controller = new AbortController();
    readInterests(controller.signal).then(
      (values) => {
        interestsKept = { identity: keepIdentity, values };
        setInterests(values);
      },
      () => setInterests((now) => now ?? []),
    );
    return () => controller.abort();
  }, [talked, keepIdentity]);
  const [reason, setReason] = useState<string | null>(
    restored?.reason !== undefined ? restored.reason : heardMiss,
  );
  // Plain Not connected: the reasons past the common ones stay behind Other reason.
  const [quick, setQuick] = useState(restored?.quick ?? silent);
  const lastStage = stageAfterTalk(detail.lead.stage);
  const choices = stageChoices(detail);
  const lastStep =
    lastStage &&
    detail.lead.step &&
    choices.some((item) => item.step === detail.lead.step)
      ? detail.lead.step
      : null;
  // What the last call suggests, when it is one of the choices (Lead stages).
  const suggested =
    detail.stage_suggestion &&
    choices.some((item) => item.step === detail.stage_suggestion?.step)
      ? detail.stage_suggestion
      : null;
  // The wrap-up's next steps, the likely one chosen before any tap (v1.93,
  // board 1 option B: "the result chip and follow-up time pre-filled").
  const nexts = wrapUp ? wrapNexts(detail) : [];
  // Not in the company app: what they said is the seller's to say, and a next
  // step nobody picked was saved with the call.
  const firstNext =
    wrapUp && !companyApp
      ? likelyNext(nexts, {
          suggested: suggested?.step ?? null,
          stage: lastStage,
          step: lastStep,
        })
      : null;
  const talkedFirst = heard?.connected === true && !silent;
  const keptNext =
    restored?.nextId === null ||
    nexts.some((item) => item.id === restored?.nextId)
      ? (restored?.nextId as WrapNext["id"] | null | undefined)
      : undefined;
  const [nextId, setNextId] = useState<WrapNext["id"] | null>(
    keptNext !== undefined
      ? keptNext
      : talkedFirst
        ? (firstNext?.id ?? null)
        : null,
  );
  // The organisation's other stages, one tap down (Change stage).
  const [allStages, setAllStages] = useState(restored?.allStages ?? false);
  const [stage, setStage] = useState<Stage | null>(
    restored?.stage !== undefined
      ? (restored.stage as Stage | null)
      : companyApp
        ? null
        : talkedFirst && firstNext
          ? firstNext.stage
          : lastStage,
  );
  const [step, setStep] = useState<string | null>(
    restored?.step !== undefined
      ? restored.step
      : companyApp
        ? null
        : talkedFirst && firstNext
          ? firstNext.step
          : lastStep,
  );
  // The team's hours, read on the lead (v1.93.1): the wrap-up's next try falls
  // in them, skipping days off; none set, the common working day.
  const teamHours = detail.work_hours ?? null;
  // After a talk: tomorrow 10:00, moved into the hours (the Tomorrow chip when
  // it stays there).
  const [firstTalked] = useState(() =>
    wrapUp ? talkedNext(new Date(), teamHours) : null,
  );
  const [next, setNext] = useState<Pick>(
    (restored?.next as Pick | undefined) ?? firstTalked?.pick ?? "morning",
  );
  // Whether the seller set that time. Left as the question opened, it gives way
  // to a day the customer named on the call. Picks kept before this was asked
  // count as set.
  const [nextChosen, setNextChosen] = useState(
    restored ? (restored.nextChosen ?? true) : false,
  );
  const pickNext = (pick: Pick) => {
    setNext(pick);
    setNextChosen(true);
  };
  // A missed call's next try, chosen in the working day (v1.93).
  const [firstRetry] = useState(() =>
    heardMiss && !NO_RETRY.has(heardMiss)
      ? daytimeRetry(answersOf(detail), new Date(), teamHours)
      : null,
  );
  // Change, on that time.
  const [retryOpen, setRetryOpen] = useState(false);
  const [retry, setRetry] = useState<Pick | null>(
    restored?.retry !== undefined
      ? (restored.retry as Pick | null)
      : (firstRetry?.pick ?? null),
  );
  const [custom, setCustom] = useState(
    () =>
      restored?.custom ??
      firstRetry?.custom ??
      firstTalked?.custom ??
      localInputValue(nextCallTime("morning")),
  );
  const retryInHours = () => {
    const chosen = daytimeRetry(answersOf(detail), new Date(), teamHours);
    setCustom(chosen.custom);
    setRetry(chosen.pick);
  };
  const talkedInHours = () => {
    const chosen = talkedNext(new Date(), teamHours);
    setCustom(chosen.custom);
    setNext(chosen.pick);
    setNextChosen(false);
  };
  // The after-call note, kept on the phone until saved (ph2-19).
  const draftKey = `after-call:${detail.lead.lead_id}`;
  const [note, setNoteState] = useState(
    () => readDraft(draftKey) || restored?.note || "",
  );
  const [noteOpen, setNoteOpen] = useState(note !== "");
  const setNote = (next: string | ((current: string) => string)) => {
    setNoteOpen(true);
    setNoteState((current) => {
      const text = typeof next === "function" ? next(current) : next;
      keepDraft(draftKey, text);
      return text;
    });
  };
  const [deal, setDeal] = useState(restored?.deal ?? "");
  // Every change to the picks is kept (B03): here at once, and on the phone,
  // on disk, a moment later (a note is typed letter by letter). Not the picks
  // the question opened with: only what the seller changed.
  const keepTimer = useRef<number | null>(null);
  const keepNow = useRef<(() => void) | null>(null);
  const opened = useRef(true);
  // Something was picked on this question since it opened.
  const changed = useRef(false);
  const touched = useRef(onTouched);
  useEffect(() => {
    touched.current = onTouched;
  });
  const leadStage = detail.lead.stage ?? null;
  const leadStep = detail.lead.step ?? null;
  const leadId = detail.lead.lead_id;
  const appCallId = heard?.appCallId;
  const startedMs = heard?.startedMs;
  useEffect(() => {
    if (opened.current) {
      opened.current = false;
      return;
    }
    changed.current = true;
    touched.current?.();
    if (keepTimer.current !== null) window.clearTimeout(keepTimer.current);
    keepNow.current = () =>
      keepAnswerState(
        keepIdentity,
        { key: keepKey, leadId, appCallId, startedMs },
        {
          talk,
          reason,
          quick,
          nextId,
          allStages,
          stage,
          step,
          next,
          nextChosen,
          retry,
          custom,
          closeReason,
          closeNote,
          openReason,
          meeting,
          deal,
          note,
          interest,
          interestOther,
          priceSaid: price.said,
          priceText: price.text,
          leadStage,
          leadStep,
        },
      );
    keepTimer.current = window.setTimeout(() => {
      keepTimer.current = null;
      keepNow.current?.();
      keepNow.current = null;
    }, 250);
  }, [
    keepIdentity,
    keepKey,
    leadId,
    appCallId,
    startedMs,
    talk,
    reason,
    quick,
    nextId,
    allStages,
    stage,
    step,
    next,
    nextChosen,
    retry,
    custom,
    closeReason,
    closeNote,
    openReason,
    meeting,
    deal,
    note,
    interest,
    interestOther,
    price,
    leadStage,
    leadStep,
  ]);
  useEffect(
    () => () => {
      // Leaving the question (closed, or the lead reloaded): what was picked
      // is kept now, not lost with the timer.
      if (keepTimer.current !== null) window.clearTimeout(keepTimer.current);
      keepTimer.current = null;
      keepNow.current?.();
      keepNow.current = null;
    },
    [],
  );
  // Saved, queued or skipped: nothing more to keep for this call.
  const forgetKept = () => {
    if (keepTimer.current !== null) window.clearTimeout(keepTimer.current);
    keepTimer.current = null;
    keepNow.current = null;
    clearAnswerState(keepIdentity, keepKey);
    // Begun before the phone said which call it was: kept under the lead alone.
    const before = answerKey(detail.lead.lead_id, null);
    if (before !== keepKey) clearAnswerState(keepIdentity, before);
  };
  // "I didn't call": nothing saved, and nothing kept for this call either.
  const skipCall = () => {
    forgetKept();
    onSkip?.();
  };
  // A copy from the phone arrived after the question opened (the next launch
  // after a kill): taken only while nothing was picked here yet.
  useEffect(() => {
    const take = () => {
      if (changed.current) return;
      const found = keptPicks(readAnswerState(keepIdentity, keepKey), detail);
      if (!found) return;
      if (found.talk !== undefined) setTalk(found.talk);
      if (found.reason !== undefined) setReason(found.reason);
      if (found.quick !== undefined) setQuick(found.quick);
      if (found.stage !== undefined) setStage(found.stage as Stage | null);
      if (found.step !== undefined) setStep(found.step);
      if (found.next !== undefined) setNext(found.next as Pick);
      setNextChosen(found.nextChosen ?? true);
      if (found.retry !== undefined) setRetry(found.retry as Pick | null);
      if (found.custom !== undefined) setCustom(found.custom);
      if (found.closeReason !== undefined) setCloseReason(found.closeReason);
      if (found.closeNote !== undefined) setCloseNote(found.closeNote);
      if (found.openReason !== undefined) setOpenReason(found.openReason);
      if (found.meeting !== undefined)
        setMeeting(found.meeting as MeetingDraft);
      if (found.deal !== undefined) setDeal(found.deal);
      if (found.interest !== undefined) setInterest(found.interest);
      if (found.interestOther !== undefined)
        setInterestOther(found.interestOther);
      const foundPrice = keptPrice(found);
      if (foundPrice) setPrice(foundPrice);
      if (found.note && !readDraft(draftKey)) setNoteState(found.note);
    };
    window.addEventListener(ANSWER_STATE_EVENT, take);
    return () => window.removeEventListener(ANSWER_STATE_EVENT, take);
  }, [keepIdentity, keepKey, detail, draftKey]);
  // A next step chosen in the wrap-up: its stage, and what it says for itself.
  const chooseNext = (item: WrapNext, tapped: boolean) => {
    setNextId(item.id);
    setStage(item.stage);
    setStep(item.step);
    if (item.reason) setCloseReason(item.reason);
    if (tapped && item.note) setNote((current) => current || item.note || "");
  };
  // Back to the four answers, nothing saved: everything as it first was.
  const backToStart = () => {
    setTalk(null);
    setReason(null);
    setRetry(null);
    setQuick(false);
    setRetryOpen(false);
    setNextId(null);
    setAllStages(false);
    setStage(lastStage);
    setStep(lastStep);
  };
  // In the wrap-up the frame's one back arrow goes back to step 1 (v1.93: two
  // arrows were stacked, "<" and "←").
  const wrapBack = useContext(WrapBack);
  const backLatest = useRef(backToStart);
  useEffect(() => {
    backLatest.current = backToStart;
  });
  // ph2-16 (1 Nov 2026): plain answers, each on the organisation's own stage,
  // when What happens next lists its stages (the desk's four say them already).
  const ownLost = choices.find((item) => item.step && item.key === "lost");
  const ownLater = choices.find(
    (item) => item.step && item.key === "follow_up",
  );
  const lostReasons =
    (detail.moves ?? []).find((move) => move.step === ownLost?.step)?.reasons ??
    [];
  const answers: {
    id: string;
    label: string;
    tone: string;
    pick: () => void;
  }[] = [];
  if (ownLost)
    answers.push({
      id: "not-interested",
      label: "Not interested",
      tone: "bad",
      pick: () => {
        setStage("lost");
        setStep(ownLost.step ?? null);
        if (lostReasons.some((item) => item.key === "not_interested"))
          setCloseReason("not_interested");
      },
    });
  if (ownLater)
    answers.push(
      {
        id: "call-back",
        label: "Call back",
        tone: "later",
        pick: () => {
          setStage("follow_up");
          setStep(ownLater.step ?? null);
        },
      },
      {
        id: "send-details",
        label: "Send details",
        tone: "warm",
        pick: () => {
          setStage("follow_up");
          setStep(ownLater.step ?? null);
          setNext("morning");
          setNote((current) => current || "Asked for the details: send them.");
        },
      },
    );
  const [saving, setSaving] = useState(false);
  // The one-tap answer on its way: its tile says so (saveMiss).
  const [quickSaving, setQuickSaving] = useState<string | null>(null);
  // Slow to answer: what is on this phone already is said, not only "Saving…".
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!saving) return;
    const timer = window.setTimeout(() => setSlow(true), SLOW_SAVE_MS);
    return () => {
      window.clearTimeout(timer);
      setSlow(false);
    };
  }, [saving]);
  const backShown = wrapUp && talk === "talked" && !saving;
  useEffect(() => {
    if (!wrapBack) return;
    wrapBack(backShown ? () => backLatest.current() : null);
    return () => wrapBack(null);
  }, [wrapBack, backShown]);
  // Set at the tap itself: a second tap before the next paint never saves twice
  // (production 161, 3 Nov 2026: taps landing twice on Save & Close).
  const busy = useRef(false);
  const [error, setError] = useState<string | null>(null);

  // "How did it go?" in the weekly friction report: started when the seller
  // is back from a call (or answers), where they stop, Save refused for
  // something missing. Closing the lead without saving is left half way.
  const flow = useFlow("log_result", {
    active: attention,
    via: attention ? "after_call" : "lead",
  });
  const formStep =
    talk === null
      ? null
      : talk === "missed"
        ? reason === null
          ? "talk"
          : "reason"
        : stage === null
          ? "talk"
          : "stage";
  useEffect(() => {
    if (formStep) flow.step(formStep);
  }, [flow, formStep]);

  useEffect(() => {
    const box = ref.current;
    // After a call the question is a screen of its own: it opens at its top,
    // with the lead's name in view.
    if (!box || wrapUp || (!attention && !ask)) return;
    // The lead's name and Call stay in view (Redmi at 360 px, 22 Oct 2026): the
    // sheet opens at its top and moves only when the question is out of sight,
    // below or above (Redmi QA C3, 10 Nov 2026: Log a call, tapped lower down,
    // opened the question above the screen and nothing seemed to happen).
    // Its answers in sight too (Redmi QA C2, 10 Nov 2026: opened from Home's
    // Pending action, the question's buttons were under the fold).
    const rect = box.getBoundingClientRect();
    const place = questionPlace(rect.top, window.innerHeight, 64, rect.bottom);
    if (place) box.scrollIntoView({ behavior: "smooth", block: place });
    if (ask)
      box
        .querySelector<HTMLButtonElement>("button")
        ?.focus({ preventScroll: true });
  }, [attention, ask, wrapUp]);
  // Whose call this is, in the question itself (the name may be above the fold).
  const first = detail.lead.name.split(" ")[0];

  // Behind Change stage: only the stages none of the set's tiles is (v1.93
  // judge round 2: "Interested" showed twice, both lit).
  const otherStages = wrapUp
    ? choices.filter(
        (item) =>
          !nexts.some(
            (next) =>
              next.id !== "send-details" &&
              next.stage === item.key &&
              next.step === (item.step ?? null),
          ),
      )
    : [];
  // This seller's most used stages of those, in sight under the set
  // (SX-KAVITA-1222: "Finding stages takes too long"); Change stage keeps the
  // full list as it was. Read as the question opens, so it never reshuffles.
  const [used] = useState(() =>
    usedMost(
      keepIdentity,
      otherStages.map((item) => ({ ...item, kind: item.key })),
    ),
  );
  const usedPicked = used.some((item) => !!step && item.step === step);
  // The wrap-up's stage list stays open while the chosen stage is none of the
  // set's (the lead's own stage kept, or one picked from the list), unless it
  // is one of the most used, in sight already.
  const stageKept = wrapUp && stage !== null && nextId === null && !usedPicked;
  const showStages = !wrapUp || !nexts.length || allStages || stageKept;
  const closes = stage === "won" || stage === "lost";
  // What the picked stage's move needs, by the server's rules.
  const chosenMove =
    talk === "talked" && step
      ? (detail.moves ?? []).find((move) => move.step === step)
      : undefined;
  const wantsMeeting = !!chosenMove?.needs.includes("meeting");
  const wantsReason =
    !!chosenMove &&
    (chosenMove.group === "lost" || chosenMove.group === "junk") &&
    chosenMove.reasons.length > 0;
  const reasonReady =
    closeReason !== null &&
    (closeReason !== "other" || closeNote.trim() !== "");
  const meetingAt = wantsMeeting ? meetingStart(meeting) : null;
  const needsTime =
    talk === "talked" && stage !== null && !closes && !wantsMeeting;
  // Counted again at Save: "In 2 min" is two minutes from the tap.
  const timeNow = () =>
    needsTime
      ? timeOf(next, custom, teamHours)
      : talk === "missed"
        ? timeOf(retry, custom, teamHours)
        : null;
  const at = timeNow();
  const passed = companyApp && isPast(at);
  // A Won deal says what it was worth (revenue targets, owner meeting 28 Oct 2026).
  const worth = amountOf(deal);
  const needsAmount = talk === "talked" && stage === "won" && worth === null;
  // A call that didn't connect needs only why (Dipak for Kavita's sellers, 22
  // Dec 2026): its next try is optional; with none chosen, the desk picks it
  // and the line under the time says when.
  const valid = passed
    ? false
    : talk === "missed"
      ? reason !== null
      : talk === "talked" &&
        stage !== null &&
        (!needsTime || at !== null) &&
        (!wantsMeeting || meetingReady(meeting)) &&
        (!wantsReason || reasonReady) &&
        !needsAmount;
  // Owner, 22 Oct 2026: Save looked dead after "We talked" until a next step
  // was picked, and nothing said so. It now says what is missing, and a tap
  // on it scrolls there.
  const missing = valid
    ? null
    : passed
      ? "Pick a later time to save"
      : talk === "missed"
        ? "Pick what happened to save"
        : stage === null
          ? "Pick what happens next to save"
          : wantsMeeting && !meetingReady(meeting)
            ? "Pick when the meeting is to save"
            : wantsReason && !reasonReady
              ? "Pick why to save"
              : needsAmount
                ? "Add the deal amount to save"
                : "Pick when to call next to save";
  // Each Save tap with a step missing lights that step once (Redmi, 22 Oct
  // 2026: the hint was on screen already; the step itself should say "here").
  const [nudges, setNudges] = useState(0);
  const nudged = nudges > 0;
  const nudge = nudges ? (nudges % 2 ? "odd" : "even") : undefined;
  const stepRef = useRef<HTMLDivElement>(null);
  const autoRetry =
    reason === null
      ? null
      : NO_RETRY.has(reason)
        ? "No automatic retry for a bad number."
        : `It comes back on the desk ${detail.lead.attempts ? "tomorrow" : "in 1 hour"}.`;

  // The picked stage's own reasons, when it is an open one (Open Leads).
  const stillOpen =
    talk === "talked" && step
      ? (detail.moves ?? []).find(
          (move) =>
            move.step === step &&
            move.group === "active" &&
            move.reasons.length > 0,
        )
      : undefined;
  const openMessage = useContext(OpenMessage);
  // The answer arrived: say where the lead went and when the next call is,
  // with Undo while the server allows it, then go on.
  const finish = (
    saved: LeadDetail,
    before: LeadDetail["lead"],
    after: (next: LeadDetail) => void,
  ) => {
    buzz("done");
    flow.done({ step: "save" });
    keepDraft(draftKey, "");
    forgetKept();
    tellOutcome(saved, before, { noted: note.trim() !== "", onUndone });
    // The stage this seller chose, for their most used (used-stages.ts).
    if (talk === "talked") noteStageUsed(keepIdentity, step, stage);
    after(saved);
    // Reviews engine (owner, 23 Oct 2026): asks later, when nothing is in the way.
    askFeedback("call_outcome");
  };
  // An answer kept on this phone (sync/write-queue.ts) that arrives later, by
  // itself or by Send now, ends as a first-try save does: where the lead went,
  // with Undo (QA robot J221, 2 Nov 2026: it kept saying "Not sent yet").
  const [kept, setKept] = useState<{
    before: LeadDetail["lead"];
    at: number;
    after: (next: LeadDetail) => void;
  } | null>(null);
  const writes = useWrites();
  const arrived =
    kept !== null &&
    writes.savedAt >= kept.at &&
    !answerWaits(kept.before.lead_id);
  const finishLatest = useRef(finish);
  useEffect(() => {
    finishLatest.current = finish;
  });
  useEffect(() => {
    if (!arrived || !kept) return;
    let live = true;
    readLead(kept.before.lead_id).then(
      (saved) => {
        if (!live) return;
        setKept(null);
        // Only an answer that is there: a change thrown away leaves the lead as it was.
        if (saved.lead.revision <= kept.before.revision) return;
        setError(null);
        finishLatest.current(saved, kept.before, kept.after);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [arrived, kept]);
  // A Save the server refused for a real reason (SX-AFTERCALL, 19 Dec 2026):
  // a card in plain words with the next step, and a buzz, not only the red
  // line. The picks and the note stay as they are.
  const [latest, setLatest] = useState<LeadDetail | null>(null);
  // After a call: the lead moved on, so its line above Save has Reload.
  const [stale, setStale] = useState(false);
  const troubleRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    // Save stands over the question's foot: the reason comes into view.
    if (error && wrapUp)
      troubleRef.current?.scrollIntoView?.({ block: "center" });
  }, [error, wrapUp]);
  const saveAgain = useRef<(after?: (next: LeadDetail) => void) => void>(
    () => undefined,
  );
  const leadNow = detail.lead.lead_id;
  const reload = () => {
    void readLead(leadNow).then(
      (fresh) => {
        setLatest(fresh);
        setError(null);
        setStale(false);
        // The open lead shows it too, with this answer left as it is.
        notifyLeadEvidenceChanged(leadNow);
        notify({
          id: `outcome-${leadNow}`,
          tone: "info",
          title: "This is the latest",
          message: "Your answer is still here. Check it, then Save.",
          timeout: 6000,
        });
      },
      () =>
        notify({
          id: `outcome-${leadNow}`,
          tone: "error",
          title: "The latest didn't load",
          message: "Check your internet, then try again.",
          action: { label: "Try again", run: reload },
        }),
    );
  };
  const tellTrouble = (failure: unknown, after: (next: LeadDetail) => void) => {
    const said = saveTrouble(failure);
    if (!said) return;
    haptic("error");
    if (wrapUp) {
      setStale(said.next === "reload");
      return;
    }
    notify({
      id: `outcome-${leadNow}`,
      tone: "error",
      title: said.title,
      message: said.message,
      action:
        said.next === "reload"
          ? { label: "Reload", run: reload }
          : said.next === "retry"
            ? { label: "Try again", run: () => saveAgain.current(after) }
            : undefined,
    });
  };
  // `quick`: an answer given in one tap (No answer), sent as it is; refused
  // or kept on the phone, its fallback opens step 2 with that answer in it.
  const submit = async (
    after: (next: LeadDetail) => void = onSaved,
    quick?: { answer: Disposition; fallback: () => void },
  ) => {
    if ((!quick && !valid) || saving || busy.current) return;
    busy.current = true;
    touched.current?.();
    setSaving(true);
    onSaving?.(true);
    setQuickSaving(quick?.answer.reason ?? null);
    setError(null);
    setStale(false);
    let current: LeadDetail | null = null;
    const callOf = () =>
      heard?.appCallId ?? again?.appCallId ?? manual?.callId();
    // The time of the next call it asks for, counted at this tap.
    const nextAt = quick
      ? (quick.answer.follow_up_at ?? null)
      : at
        ? (timeNow() ?? at).toISOString()
        : meetingAt
          ? meetingAt.toISOString()
          : null;
    try {
      current = await beforeSave().catch((failure: unknown) => {
        // The call itself waits on this phone: its answer waits right behind it.
        if (failure instanceof LeadsError && failure.kept) return detail;
        throw failure;
      });
      // Reloaded after "Someone changed this lead": saves on the latest.
      if (latest && latest.lead.revision > current.lead.revision)
        current = latest;
      const unconfirmed = current.events.find(
        (event) =>
          event.kind === "call" &&
          (event.confirmation === "not_confirmed" ||
            (again !== null && event.confirmation === "manual")) &&
          event.event_id &&
          (!callOf() || event.app_call_id === callOf()),
      );
      if (unconfirmed?.event_id) {
        // A failed confirmation never stops the save (SX-AFTERCALL, 19 Dec
        // 2026): the phone may have measured the call meanwhile, and its result
        // stays. The answer always goes on the revision the sheet has, never
        // the newer one the confirmation hands back: the server lets the
        // phone's own writes through and still refuses over a person's change.
        // Nor does one that gets no answer: the result is on this phone, or on
        // the server, a few seconds after the tap on a line that stalls too.
        await atMost(
          confirmPhoneCall(
            current.lead.lead_id,
            unconfirmed.event_id,
            // One tap answers before the question has redrawn.
            quick ? quick.answer.connected : talk === "talked",
          ),
          CONFIRM_WAIT_MS,
        );
      }
      const saved = await dispose(
        current.lead,
        quick?.answer ?? {
          connected: talk === "talked",
          reason: talk === "missed" ? (reason ?? undefined) : undefined,
          stage: talk === "talked" ? (stage ?? undefined) : undefined,
          step: talk === "talked" ? (step ?? undefined) : undefined,
          outcome_reason: wantsReason
            ? (closeReason ?? undefined)
            : stillOpen && openReason
              ? openReason
              : undefined,
          reason_note:
            wantsReason && closeReason === "other"
              ? closeNote.trim() || undefined
              : undefined,
          meeting:
            wantsMeeting && meetingAt && meeting.mode
              ? {
                  starts_at: meetingAt.toISOString(),
                  mode: meeting.mode,
                  link: meeting.link.trim() || undefined,
                  location: meeting.location.trim() || undefined,
                }
              : undefined,
          follow_up_at: nextAt ?? undefined,
          follow_up_chosen:
            needsTime && nextAt && !nextChosen && detail.takes_follow_up_chosen
              ? false
              : undefined,
          remark: note.trim() || undefined,
          deal_value: worth !== null ? String(worth) : deal.trim() || undefined,
          interest:
            talk === "talked" &&
            interest?.trim() &&
            interest.trim() !== (current.lead.interest ?? "")
              ? interest.trim()
              : undefined,
          // A Won deal says its amount instead.
          price:
            detail.takes_price && talk === "talked" && stage !== "won"
              ? (priceOf(price) ?? undefined)
              : undefined,
        },
      );
      setKept(null);
      finish(saved, current.lead, after);
    } catch (failure) {
      // Kept on this phone: the write queue holds the answer and its note now,
      // so neither is asked for or offered again, and nobody is held for it.
      if (failure instanceof LeadsError && failure.kept && current) {
        keepDraft(draftKey, "");
        forgetKept();
        answeredCallFor(keepIdentity, leadId);
        if (onKept) {
          buzz("done");
          flow.done({ step: "save" });
          const connected = quick ? quick.answer.connected : talk === "talked";
          if (connected) noteStageUsed(keepIdentity, step, stage);
          onKept({
            talked: connected,
            what:
              (connected
                ? choices.find((item) =>
                    item.step ? item.step === step : item.key === stage,
                  )?.label
                : null) ??
              wrapLabel(
                connected ? "talked" : "missed",
                quick ? (quick.answer.reason ?? null) : reason,
              ),
            next: nextAt,
            noted: note.trim() !== "",
            held: failure.message === HELD_MESSAGE,
          });
          return;
        }
        // It ends here once it arrives (`kept` above).
        setKept({ before: current.lead, at: keptAt(), after });
      }
      quick?.fallback();
      setError(
        wrapUp
          ? troubleLine(failure)
          : failure instanceof LeadsError
            ? failure.message
            : "Not saved. Try again.",
      );
      tellTrouble(failure, after);
    } finally {
      busy.current = false;
      setSaving(false);
      onSaving?.(false);
      setQuickSaving(null);
    }
  };
  // "No answer" in one tap (Dipak for Kavita's sellers, 22 Dec 2026: about
  // nine calls in ten end so): saved at once, no step 2 and no time to pick.
  // The next try is the one step 2 would have chosen, in the working day; a
  // wrong number has none. The Saved screen says when, with Undo. A note typed
  // for this call goes with it.
  const saveMiss = (reasonKey: string) => {
    const chosen = NO_RETRY.has(reasonKey)
      ? null
      : daytimeRetry(answersOf(detail), new Date(), teamHours);
    const nextTry = chosen
      ? timeOf(chosen.pick, chosen.custom, teamHours)
      : null;
    void submit(undefined, {
      answer: {
        connected: false,
        reason: reasonKey,
        follow_up_at: nextTry?.toISOString(),
        remark: note.trim() || undefined,
      },
      fallback: () => {
        setTalk("missed");
        setQuick(true);
        setReason(reasonKey);
        setStage(null);
        setStep(null);
        if (chosen) setCustom(chosen.custom);
        setRetry(chosen?.pick ?? null);
      },
    });
  };
  // The one-tap save as of the latest render, called from the tap (as
  // backLatest and finishLatest are).
  const missLatest = useRef(saveMiss);
  useEffect(() => {
    missLatest.current = saveMiss;
  });
  const tapTalked = () => {
    setTalk("talked");
    setReason(null);
    setRetry(null);
    if (companyApp) {
      talkedInHours();
      setNextId(null);
      setStage(null);
      setStep(null);
      return;
    }
    if (!wrapUp) {
      // The next try wrote its own date over the picked one: start afresh.
      if (talk === "missed" && next === "custom") talkedInHours();
      setStage((current) => current ?? lastStage);
      return;
    }
    // The likely next step and its time, chosen already: Save is ready.
    talkedInHours();
    if (firstNext) chooseNext(firstNext, false);
    else setStage((current) => current ?? lastStage);
  };
  // Not connected, chosen but not saved yet: its next try planned already.
  const chooseMiss = (reasonKey: string | null, plain: boolean) => {
    setTalk("missed");
    setQuick(plain);
    setReason(reasonKey);
    setStage(null);
    setStep(null);
    if (reasonKey && NO_RETRY.has(reasonKey)) setRetry(null);
    else if (retry === null) retryInHours();
  };
  // Not connected, or why: on the wrap-up one tap saves it, unless it is
  // chosen already and Save is there.
  const tapMiss = (reasonKey: string | null) => {
    if (wrapUp && talk === null)
      missLatest.current(reasonKey ?? heardMiss ?? PLAIN_MISS);
    else if (reasonKey) chooseMiss(reasonKey, quick);
    else chooseMiss(reason ?? heardMiss ?? PLAIN_MISS, true);
  };
  const missReasons = (
    <MissReasons
      all={MISSED}
      open={talk === "missed" && !quick}
      chosen={talk === "missed" ? reason : null}
      saving={quickSaving}
      disabled={saving}
      onPick={tapMiss}
      onMore={() => chooseMiss(null, false)}
    />
  );

  // "Called by mistake" (owner and Dipak, 19 Dec 2026): one tap, nothing more to
  // fill. The call leaves the tries and counts; the lead stays as it was.
  const mistake = placed && onMistake ? onMistake : null;
  const sayMistake = async () => {
    if (!mistake || saving || busy.current) return;
    busy.current = true;
    setSaving(true);
    setError(null);
    const leadId = detail.lead.lead_id;
    const name = detail.lead.name;
    const notice = `mistake-${leadId}`;
    const said = (message: string, undo?: () => void) =>
      notify({
        id: notice,
        tone: "success",
        title: "Called by mistake",
        message,
        timeout: undo ? 10000 : 6000,
        action: undo ? { label: "Undo", run: undo } : undefined,
      });
    // A dial this phone still meant to log is this very call: the server logs it.
    if (peekPendingCall()?.leadId === leadId) takePendingCall();
    try {
      const saved = await markCallMistake(leadId, placed);
      const eventId = saved.events.find(
        (event) => event.kind === "call" && event.mistake && event.can_hide,
      )?.event_id;
      buzz("done");
      forgetKept();
      said(
        `${name} · not counted as a call`,
        eventId
          ? () =>
              void undoCallMistake(eventId).then(
                (back) => {
                  onUndone?.(back);
                  notify({
                    id: notice,
                    tone: "info",
                    title: "Undone: it counts as a call",
                    message: name,
                    timeout: 6000,
                  });
                },
                (failure: unknown) =>
                  notify({
                    id: notice,
                    tone: "error",
                    title: "Not undone",
                    message:
                      failure instanceof LeadsError
                        ? failure.message
                        : "Try again.",
                  }),
              )
          : undefined,
      );
      mistake(saved);
    } catch (failure) {
      if (failure instanceof LeadsError && failure.kept) {
        // It waits on this phone and goes by itself: nobody is held for it.
        forgetKept();
        said(failure.message);
        mistake(null);
        return;
      }
      setError(
        failure instanceof LeadsError
          ? failure.message
          : "Not saved. Try again.",
      );
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };
  const mistakeButton = (className: string) => (
    <button
      type="button"
      className={className}
      data-sx-feature="wrap_up_mistake"
      disabled={saving}
      onClick={() => void sayMistake()}
    >
      Called by mistake
    </button>
  );

  // Save, or say what is still missing and light that step.
  const trySave = (after?: (next: LeadDetail) => void) => {
    if (valid) {
      void submit(after);
      return;
    }
    flow.blocked(
      talk === "missed" ? "reason" : stage === null ? "stage" : "next",
    );
    setNudges((count) => count + 1);
    stepRef.current?.scrollIntoView?.({
      block: "center",
      behavior: "smooth",
    });
  };
  // "Try again" on the card saves what the sheet holds then, not at the error.
  useEffect(() => {
    saveAgain.current = trySave;
  });

  const slowLine = (className: string) =>
    slow && answerWaits(leadId) ? (
      <p className={className} role="status">
        {writes.storageFull
          ? "Slow internet. Keep Sales XRay open: your answer goes by itself."
          : "Slow internet. Your answer is safe on this phone and goes by itself."}
      </p>
    ) : null;

  return (
    <section
      ref={ref}
      className={
        wrapUp ? `${styles.outcome} ${wrap.screenCard}` : styles.outcome
      }
      // The corner's news waits while this is open (notice-center.tsx).
      data-after-call=""
      data-attention={attention || undefined}
      aria-labelledby={`${id}-q`}
    >
      {wrapUp && heard?.confirmation === "call_log" ? (
        // The phone's call history logged this call already; the wrap-up only
        // adds to it (Play review video, 13 Dec 2026).
        <p className={wrap.timeNote} data-sx-feature="wrap_up_auto_logged">
          {AUTO_LOGGED}
        </p>
      ) : null}
      {wrapUp && talk === "talked" ? (
        // Only a talk has a second step: where it is, and the answer given
        // (v1.93, board 1 option B).
        <div className={wrap.stepBar}>
          {!wrapBack ? (
            <button
              type="button"
              className={wrap.back}
              aria-label="Change how it went"
              disabled={saving}
              onClick={backToStart}
            >
              <ArrowLeft size={20} aria-hidden="true" />
            </button>
          ) : null}
          <span className={wrap.stepCount}>Step 2 of 2</span>
          <span className={wrap.answer} data-tone="good">
            We talked
          </span>
          <span className={wrap.progress} aria-hidden="true">
            <i data-done="" />
            <i data-done="" />
          </span>
        </div>
      ) : null}
      <h3 id={`${id}-q`} className={wrapUp ? wrap.title : styles.outcomeTitle}>
        {wrapUp
          ? talk === "talked"
            ? "What happens next?"
            : `How did the call with ${first} go?`
          : attention
            ? `Back from the call with ${first}. How did it go?`
            : `How did the call with ${first} go?`}
      </h3>
      {again ? (
        <p className={wrap.timeNote} role="status">
          Your answer was taken back.
        </p>
      ) : null}
      {manual && talk !== "talked" ? <CallWhen onWhen={manual.onWhen} /> : null}
      {!wrapUp && (context.last || context.tries) ? (
        <p className={styles.lastWord}>
          {context.last ? <span>{context.last}</span> : null}
          {context.tries ? <span>{context.tries}</span> : null}
        </p>
      ) : null}
      {heard &&
      heard.confirmation !== "dialer" &&
      heard.confirmation !== "lead_start" ? (
        <PhoneCallEvidence key={keepKey} call={heard} />
      ) : null}
      {wrapUp && talk !== "talked" ? (
        // Two big answers in their colours; Not connected saves in its own tap.
        <div
          className={wrap.tiles}
          role="group"
          aria-label="How did the call go?"
        >
          {WRAP_ANSWERS.map((each) => {
            const miss = each.key === "no_answer";
            const answer =
              miss && companyApp ? { ...each, label: "No answer" } : each;
            const going = miss && quickSaving === (heardMiss ?? PLAIN_MISS);
            return (
              <button
                key={answer.key}
                type="button"
                className={wrap.tile}
                data-tone={answer.tone}
                data-sx-feature={`wrap_up_${answer.key}`}
                disabled={saving}
                aria-pressed={miss && talk === "missed"}
                aria-busy={going || undefined}
                onClick={() => (miss ? tapMiss(null) : tapTalked())}
              >
                <answer.icon size={28} aria-hidden="true" />
                <SteadyWord busy={going} rest={answer.label} going="Saving…" />
              </button>
            );
          })}
        </div>
      ) : null}
      {wrapUp ? null : (
        <div
          className={styles.choiceRow}
          role="group"
          aria-label="Did you talk to them?"
        >
          <button
            type="button"
            className={styles.choiceTile}
            data-kind="talked"
            aria-pressed={talk === "talked"}
            onClick={tapTalked}
          >
            <CheckCircle2 size={20} aria-hidden="true" />
            We talked
          </button>
          <button
            type="button"
            className={styles.choiceTile}
            data-kind="missed"
            aria-pressed={talk === "missed"}
            onClick={() => tapMiss(null)}
          >
            <PhoneMissed size={20} aria-hidden="true" />
            {companyApp ? "No answer" : "Not connected"}
          </button>
        </div>
      )}
      {wrapUp && talk === null ? missReasons : null}
      {!wrapUp && mistake && talk === null ? (
        mistakeButton(styles.skipLink)
      ) : !wrapUp && onSkip && !manual && !again && talk === null ? (
        <button type="button" className={styles.skipLink} onClick={skipCall}>
          I didn&apos;t call
        </button>
      ) : null}

      {talk === "missed" ? (
        <div
          ref={stepRef}
          className={styles.outcomeStep}
          data-nudge={missing ? nudge : undefined}
        >
          {missReasons}
          {/* The app plans the next try; Change is there, not a question. */}
          {reason === null ? null : retryOpen && !NO_RETRY.has(reason) ? (
            <WrapTime
              label="Next try"
              pick={retry}
              custom={custom}
              hours={teamHours}
              onPick={setRetry}
              onCustom={setCustom}
            />
          ) : (
            <NextTry
              at={at}
              fallback={autoRetry}
              onChange={
                NO_RETRY.has(reason) ? undefined : () => setRetryOpen(true)
              }
            />
          )}
        </div>
      ) : null}
      {/* "Called by mistake" (19 Dec 2026), or "I didn't call" when no call is
          known, quiet under the answers. */}
      {wrapUp &&
      talk !== "talked" &&
      (mistake || (onSkip && !manual && !again && talk === null)) ? (
        <div className={wrap.otherRow}>
          {mistake ? (
            mistakeButton(wrap.didntCall)
          ) : (
            <button
              type="button"
              className={wrap.didntCall}
              data-sx-feature="wrap_up_didnt_call"
              onClick={skipCall}
            >
              I didn&apos;t call
            </button>
          )}
        </div>
      ) : null}

      {/* Under all that is on screen, so nothing moves. */}
      {wrapUp && talk === null ? slowLine(wrap.timeNote) : null}

      {talk === "talked" ? (
        <div
          ref={stepRef}
          className={styles.outcomeStep}
          data-nudge={missing ? nudge : undefined}
        >
          {wrapUp ? null : (
            <span className={styles.stepLabel}>What happens next?</span>
          )}
          {wrapUp && nexts.length ? (
            // One clear group (v1.93, board 1 option B): the small set, the
            // likely one chosen; the other stages one tap down.
            <div className={wrap.nexts} role="group" aria-label="Next step">
              {nexts.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={wrap.next}
                  aria-pressed={nextId === item.id}
                  data-sx-feature={`wrap_up_next_${item.id}`}
                  onClick={() => chooseNext(item, true)}
                >
                  <span className={wrap.nextIcon}>
                    <item.icon size={20} aria-hidden="true" />
                  </span>
                  <span>{item.label}</span>
                </button>
              ))}
            </div>
          ) : null}
          {/* Send details is a message: its counter first (v1.95). */}
          {wrapUp && nextId === "send-details" ? (
            <ContactBefore detail={detail} />
          ) : null}
          {wrapUp && used.length ? (
            <div className={wrap.stages}>
              <span className={wrap.timeLabel} id={`${id}-used`}>
                Used most
              </span>
              <div
                className={wrap.stageChips}
                role="group"
                aria-labelledby={`${id}-used`}
              >
                {used.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={wrap.stage}
                    data-sx-feature="wrap_up_used_stage"
                    aria-pressed={nextId === null && step === item.step}
                    onClick={() => {
                      setStage(item.key);
                      setStep(item.step ?? null);
                      setNextId(null);
                    }}
                  >
                    {breakable(item.label)}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
          {wrapUp && nexts.length && otherStages.length && !stageKept ? (
            <button
              type="button"
              className={wrap.moreStages}
              aria-expanded={showStages}
              onClick={() => setAllStages((open) => !open)}
            >
              Change stage
              <ChevronDown size={16} aria-hidden="true" />
            </button>
          ) : null}
          {!wrapUp && answers.length ? (
            // Plain answers over the organisation's own stages (ph2-16).
            <div
              className={styles.quickAnswers}
              role="group"
              aria-label="Quick answers"
            >
              {answers.map((answer) => (
                <button
                  key={answer.id}
                  type="button"
                  className={styles.quickAnswer}
                  data-tone={answer.tone}
                  onClick={answer.pick}
                >
                  {answer.label}
                </button>
              ))}
            </div>
          ) : null}
          {suggested && !wrapUp ? (
            <SuggestionHint
              suggestion={suggested}
              active={step === suggested.step}
              onUse={() => {
                setStage(suggested.kind);
                setStep(suggested.step);
              }}
            />
          ) : null}
          {wrapUp && showStages && otherStages.length ? (
            // The other stages, under their own small heading, in the same
            // look as the set above; lit only when chosen here.
            <div className={wrap.stages}>
              <span className={wrap.timeLabel} id={`${id}-stage`}>
                Stage
              </span>
              <div
                className={wrap.stageChips}
                role="group"
                aria-label="What happens next"
              >
                {otherStages.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={wrap.stage}
                    aria-pressed={
                      nextId === null &&
                      (item.step
                        ? step === item.step
                        : stage === item.key && step === null)
                    }
                    onClick={() => {
                      setStage(item.key);
                      setStep(item.step ?? null);
                      setNextId(null);
                    }}
                  >
                    {breakable(item.label)}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
          {!wrapUp ? (
            <div
              className={styles.stageGrid}
              role="group"
              aria-label="What happens next"
            >
              {choices.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={styles.stageTile}
                  data-tone={item.tone}
                  aria-pressed={
                    item.step
                      ? step === item.step
                      : stage === item.key && step === null
                  }
                  onClick={() => {
                    setStage(item.key);
                    setStep(item.step ?? null);
                    // The same stage as a tile in the set lights that tile.
                    setNextId(
                      nexts.find(
                        (next) =>
                          next.id !== "send-details" &&
                          next.stage === item.key &&
                          next.step === (item.step ?? null),
                      )?.id ?? null,
                    );
                  }}
                >
                  <strong>{breakable(item.label)}</strong>
                  <small>{item.sub}</small>
                </button>
              ))}
            </div>
          ) : null}
          {wantsMeeting ? (
            <MeetingBlock draft={meeting} onChange={setMeeting} />
          ) : null}
          {wantsReason && chosenMove ? (
            <ReasonBlock
              label={
                chosenMove.group === "junk"
                  ? "Why is it junk?"
                  : "Why was it lost?"
              }
              reasons={chosenMove.reasons}
              value={closeReason}
              note={closeNote}
              required
              onPick={setCloseReason}
              onNote={setCloseNote}
            />
          ) : null}
          {stillOpen ? (
            <div
              className={styles.reasonGrid}
              role="group"
              aria-label="Why it is still open (optional)"
            >
              {stillOpen.reasons.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  className={styles.reasonTile}
                  aria-pressed={openReason === item.key}
                  onClick={() =>
                    setOpenReason(openReason === item.key ? null : item.key)
                  }
                >
                  {item.label}
                </button>
              ))}
            </div>
          ) : null}
          {needsTime && wrapUp ? (
            <WrapTime
              label="Next call"
              pick={next}
              custom={custom}
              hours={teamHours}
              onPick={pickNext}
              onCustom={setCustom}
              later
            />
          ) : needsTime ? (
            <TimePicker
              label="Next call"
              pick={next}
              custom={custom}
              hours={teamHours}
              onPick={pickNext}
              onCustom={setCustom}
              later
            />
          ) : null}
          {closes ? (
            <p className={styles.hint}>
              This closes the lead. It reopens if they get in touch again.
            </p>
          ) : null}
          {/* A lead closed as lost or junk wants nothing now. */}
          {closes && stage !== "won" ? null : (
            <InterestPick
              values={interests}
              current={detail.lead.interest ?? null}
              value={interest}
              other={interestOther}
              onChange={(value, other) => {
                setInterest(value);
                setInterestOther(other);
              }}
            />
          )}
          {/* Under the next call's times, which stay as they are. */}
          {detail.takes_price && stage !== "won" ? (
            <PriceAsk
              value={price}
              heard={priceHeard}
              onChange={setPrice}
              words={tradeWords}
            />
          ) : null}
          {/* The wrap-up asks only what Save needs: an optional deal value
              waits for the lead's stage sheet (v1.93, board 1 option B). */}
          {(stage === "interested" && !wrapUp && !detail.takes_price) ||
          stage === "won" ? (
            <Field
              label={
                stage === "won" ? "Deal amount (₹)" : "Deal value (₹, optional)"
              }
            >
              <input
                inputMode="decimal"
                placeholder="60,000"
                value={deal}
                maxLength={24}
                aria-invalid={stage === "won" && needsAmount && deal !== ""}
                onChange={(event) => setDeal(event.target.value)}
              />
            </Field>
          ) : null}
          {/* The amount read back, as the Move sheet does: a phone's number
              keypad has no L (phone personas, 1 Nov 2026). */}
          {stage === "won" && worth !== null ? (
            <p className={styles.hint} aria-live="polite">
              {RUPEES.format(worth)}
            </p>
          ) : null}
        </div>
      ) : null}

      {/* A call that didn't connect asks for no note, unless one was begun or
          its reason is being told. */}
      {talk === "talked" || (talk === "missed" && (!quick || noteOpen)) ? (
        <NoteWrap on={wrapUp}>
          <Field
            label={
              talk === "talked"
                ? wrapUp
                  ? "What did they say? (optional)"
                  : "What did they say?"
                : "Note (optional)"
            }
            wide
          >
            <textarea
              rows={2}
              value={note}
              maxLength={1000}
              placeholder={
                talk === "talked"
                  ? "What they need, what you promised"
                  : "Anything to know before the next try"
              }
              onChange={(event) => setNote(event.target.value)}
            />
          </Field>
        </NoteWrap>
      ) : null}

      {error ? (
        <p className={styles.error} role="alert" ref={troubleRef}>
          {error}
          {stale ? (
            <>
              {" "}
              <button
                type="button"
                className={styles.linkButton}
                onClick={reload}
              >
                Reload
              </button>
            </>
          ) : null}
        </p>
      ) : null}
      {/* The wrap-up starts ready to save: what is missing shows only once
          Save was tapped (v1.93: the amber line read as an error at once). */}
      {talk !== null &&
      missing &&
      !(wrapUp && companyApp) &&
      (!wrapUp || nudged) ? (
        <p
          className={styles.saveHint}
          data-nudged={nudged || undefined}
          role="status"
        >
          {missing}
        </p>
      ) : null}
      {talk !== null ? upNext : null}
      {talk !== null ? (
        <div className={wrapUp ? wrap.saveRow : styles.saveRow}>
          {/* With Save, which stays in sight: under it, it was not seen. */}
          {wrapUp && companyApp && missing && nudged ? (
            <p className={`${styles.saveHint} ${wrap.saveNeeds}`} role="status">
              {missing}
            </p>
          ) : null}
          {openMessage && detail.phone ? (
            <button
              type="button"
              className={styles.saveMessage}
              aria-label={talk === "missed" ? "Message them" : "Send details"}
              onClick={() =>
                openMessage(talk === "missed" ? "missed_call" : "as_promised")
              }
            >
              <MessageCircle size={18} aria-hidden="true" />
              <span className={styles.saveMessageWords}>
                {talk === "missed" ? "Message them" : "Send details"}
              </span>
            </button>
          ) : null}
          <button
            type="button"
            className={wrapUp ? wrap.save : styles.saveButton}
            data-incomplete={!valid || undefined}
            onClick={() => trySave()}
            disabled={saving}
            {...pressMark}
          >
            {saving ? "Saving…" : submitLabel}
          </button>
          {/* Over what is above Save, so Save stays where it is. */}
          {wrapUp ? slowLine(wrap.slow) : null}
        </div>
      ) : null}
      {talk !== null && !wrapUp ? slowLine(styles.hint) : null}
      {talk !== null && onStop ? (
        <button
          type="button"
          className={`${styles.linkButton} ${styles.stopLink}`}
          disabled={saving}
          onClick={() => trySave(onStop)}
        >
          Save and stop here
        </button>
      ) : null}
    </section>
  );
}

/* ---------- Log this ---------- */

/**
 * The light way in to the call's question (owner, 23 Oct 2026: "progressive
 * rather than in your face"): after a WhatsApp, an email, a missed call or a
 * call whose end the page couldn't see, and on any lead at any time. One quiet
 * line under Call (owner, #31, 26 Oct 2026: "Log a call" was a lone button
 * further down): "Called from another phone? Log it".
 */
export function LogThis({
  justAdded = false,
  hint,
  onOpen,
}: {
  justAdded?: boolean;
  /** What just happened, when something did: then the line says "Log this". */
  hint: string | null;
  onOpen: () => void;
}) {
  const id = useId();
  if (justAdded)
    return <Button onClick={onOpen}>Already had a call? Add it</Button>;
  return (
    <p className={styles.logThis}>
      <span id={id} className={styles.logThisHint}>
        {hint ?? "Called elsewhere?"}
      </span>
      <button
        type="button"
        className={styles.logThisButton}
        data-sx-feature="lead_log_call"
        aria-describedby={id}
        onClick={onOpen}
      >
        <NotebookPen size={16} aria-hidden="true" />
        <span className={page.dockWords}>Log a call</span>
      </button>
    </p>
  );
}

/** A question put off with "Later", waiting on its lead. */
export function AnswerWaits({
  call,
  onAnswer,
}: {
  call: { startedMs: number };
  onAnswer: () => void;
}) {
  return (
    <p className={styles.logThis}>
      <span className={styles.logThisHint}>
        Called {calledWords(new Date(call.startedMs)).toLowerCase()}
      </span>
      <button
        type="button"
        className={styles.logThisButton}
        data-sx-feature="lead_answer_later"
        onClick={onAnswer}
      >
        How did it go?
      </button>
    </p>
  );
}

/** Where the call's question scrolls to when it opens: under the screen's
 *  last third, to the middle; above the screen or under its top bar, to the
 *  top; in sight, nowhere. */
export function questionPlace(
  top: number,
  viewport: number,
  bar = 64,
  /** Its foot: under the Call and the tab bar, it moves up to the top. */
  bottom: number | null = null,
  foot = 140,
): "center" | "start" | null {
  if (top > viewport * 0.7) return "center";
  if (top < bar) return "start";
  if (bottom !== null && bottom > viewport - foot) return "start";
  return null;
}

/* ---------- Back from the dialer ---------- */

/** A call the phone app placed from this page: when the phone can't say how
 *  it ended (no call history, some phones), coming back asks how it went, as
 *  Home's Pending action does (Redmi QA C2, 10 Nov 2026: back from a call,
 *  nothing showed on the lead). The call is on the lead already; nothing more
 *  is logged. */
const APP_CALL = "sx-leads-app-call";
const APP_CALL_MAX_MS = 30 * 60 * 1000;

export function rememberAppCall(leadId: string, now: number = Date.now()) {
  try {
    localStorage.setItem(APP_CALL, JSON.stringify({ leadId, at: now }));
  } catch {
    // Storage blocked: the phone's own end of the call still asks.
  }
}

/** The app's call to this lead, once it has been away 4 s or more; taken, so it
 *  is said once. Null when there is none, it is fresh, or it is too old. */
export function takeAppCall(
  leadId: string,
  now: number = Date.now(),
): { leadId: string; at: number } | null {
  try {
    const raw = localStorage.getItem(APP_CALL);
    if (!raw) return null;
    const value = JSON.parse(raw) as { leadId?: unknown; at?: unknown };
    if (typeof value.leadId !== "string" || typeof value.at !== "number") {
      localStorage.removeItem(APP_CALL);
      return null;
    }
    if (now - value.at > APP_CALL_MAX_MS) {
      localStorage.removeItem(APP_CALL);
      return null;
    }
    if (value.leadId !== leadId || now - value.at < 4_000) return null;
    localStorage.removeItem(APP_CALL);
    return { leadId: value.leadId, at: value.at };
  } catch {
    return null;
  }
}

/** The phone told us how the call ended: nothing to say from here. */
export function forgetAppCall(leadId: string) {
  try {
    const raw = localStorage.getItem(APP_CALL);
    if (raw && (JSON.parse(raw) as { leadId?: unknown }).leadId === leadId)
      localStorage.removeItem(APP_CALL);
  } catch {
    // Nothing to clear.
  }
}

/**
 * Calls `onReturn` with the seconds away when the seller comes back to the
 * page after tapping Call for this lead (the dialer hid the page). It also
 * runs once on open, for a phone that reloaded the page while calling.
 */
export function useCallReturn(
  leadId: string | null,
  onReturn: (seconds: number) => void,
) {
  const latest = useRef(onReturn);
  useEffect(() => {
    latest.current = onReturn;
  });
  useEffect(() => {
    if (!leadId) return;
    const check = () => {
      if (document.visibilityState !== "visible") return;
      const pending = peekPendingCall();
      if (!pending || pending.leadId !== leadId) return;
      const seconds = (Date.now() - pending.at) / 1000;
      if (seconds < 4) return;
      takePendingCall();
      latest.current(seconds);
    };
    const timer = window.setTimeout(check, 0);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    // The phone app's own "back in front": its WebView may never say it was
    // hidden and shown again (Redmi QA batch 12, 13 Nov 2026, production:
    // back from a real call, nothing followed and the lead didn't refresh).
    const stopResume = onPhoneSignal((event) => {
      if (event === "resume") check();
    });
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
      stopResume();
    };
  }, [leadId]);
}

/** A call tapped on a computer (no dialer came up) is logged when its result is saved. */
async function logWaitingCall(detail: LeadDetail): Promise<LeadDetail> {
  const pending = peekPendingCall();
  if (!pending || pending.leadId !== detail.lead.lead_id) return detail;
  takePendingCall();
  return logPhoneCall(detail.lead.lead_id, (Date.now() - pending.at) / 1000);
}

// The phone app's last call is asked about once, and only while it is fresh
// (Redmi sweep, 24 Oct 2026: opening a lead asked about a call from days ago).
const ASKED_CALLS = "sx-leads-asked-calls";
const FRESH_CALL_MS = 30 * 60 * 1000;

/** Whether this call ended lately and nobody has been asked about it on this phone. */
export function askAboutCall(
  // ("Pick" here is the follow-up time picker's type.)
  call: {
    leadId: string;
    startedMs: number;
    endedMs: number | null;
    appCallId?: string;
  },
  now: number = Date.now(),
): boolean {
  if (call.appCallId) return !!call.endedMs;
  if (!call.endedMs || now - call.endedMs > FRESH_CALL_MS) return false;
  const key = `${call.leadId}:${call.startedMs}`;
  try {
    const asked = JSON.parse(
      localStorage.getItem(ASKED_CALLS) ?? "[]",
    ) as unknown;
    const keys = Array.isArray(asked)
      ? asked.filter((item) => typeof item === "string")
      : [];
    if (keys.includes(key)) return false;
    localStorage.setItem(
      ASKED_CALLS,
      JSON.stringify([...keys, key].slice(-50)),
    );
  } catch {
    // Storage blocked: freshness alone decides.
  }
  return true;
}

/** The seconds of talk to log: an answered or unclear call whose length an
 *  iPhone didn't hear has none, which is not 0. */
function talkSeconds(call: NativeCall): number | null {
  if (call.durationSeconds !== null) return call.durationSeconds;
  return hasIPhoneTools() && call.connected !== false ? null : 0;
}

/** The phone app's call, once it has ended, for the open lead. */
export function usePhoneAppCall(
  leadId: string | null,
  onCall: (call: NativeCall) => void,
  /** Back from the app's call (C2): asked at once, whatever the phone still has
   *  to say about it; `onCall` follows when it does. */
  onBack: () => void = () => undefined,
) {
  const latest = useRef(onCall);
  const back = useRef(onBack);
  useEffect(() => {
    latest.current = onCall;
    back.current = onBack;
  });
  useEffect(() => {
    if (!leadId) return;
    const take = (call: NativeCall) => {
      if (call.leadId !== leadId || !call.endedMs) return;
      forgetAppCall(leadId);
      latest.current(call);
    };
    // The iPhone app: iOS says the call ended, and the app says it here, also
    // when the page comes back later. No call history, no recording.
    if (hasIPhoneTools()) {
      const ended = (call: NativeCall) => {
        if (call.leadId !== leadId || !call.endedMs) return;
        forgetIPhoneCall(leadId);
        take(call);
      };
      void lastIPhoneCall(leadId).then((call) => {
        if (call && askAboutCall(call)) ended(call);
      });
      return onIPhoneCall((call) => {
        // Marked as asked, so opening the lead again doesn't ask again.
        if (call.leadId === leadId) askAboutCall(call);
        ended(call);
      });
    }
    if (!inPhoneApp()) return;
    // Opening the lead isn't coming back: the phone is asked first then, as the
    // call may be an answered one.
    let watching = false;
    // On opening or coming back: the last call only if it is new to this phone.
    // The app's own call-ended events (again when the recording is final) pass.
    const check = () => {
      if (document.visibilityState !== "visible") return;
      // Back in front after the call this page placed: the question is drawn
      // now. Reading the call from the phone can take seconds, and fills it in.
      if (watching && takeAppCall(leadId)) back.current();
      watching = true;
      void readLastCall(leadId).then((call) => {
        if (call && askAboutCall(call)) take(call);
        else if (!call?.endedMs && takeAppCall(leadId)) back.current();
      });
    };
    const stop = onPhoneCall((call) => {
      // Marked as asked, so opening the lead again doesn't ask about it again.
      if (call.leadId === leadId) askAboutCall(call);
      take(call);
    });
    check();
    document.addEventListener("visibilitychange", check);
    // And on the app's own "back in front" (batch 12): see useCallReturn.
    const stopResume = onPhoneSignal((event) => {
      if (event === "resume") check();
    });
    return () => {
      stop();
      document.removeEventListener("visibilitychange", check);
      stopResume();
    };
  }, [leadId]);
}

/**
 * Inside the phone app: this lead's newest call the phone logged by itself and
 * the recording it found for it (owner, 22 Oct 2026), and whether the phone
 * hides its recordings. Nothing in a browser or an older app.
 */
function usePendingRecording(leadId: string) {
  const limited = !!useCompanyArea();
  const [item, setItem] = useState<PendingRecording | null>(null);
  const [hidden, setHidden] = useState(false);
  const read = useCallback(() => {
    void pendingRecordings().then((pending) => {
      if (!pending) return;
      const mine = pending.items.filter((row) => row.leadId === leadId);
      setItem(mine.find((row) => row.recording) ?? null);
      setHidden(pending.needsAllFiles && pending.allFilesSupported);
    });
  }, [leadId]);
  useEffect(() => {
    if (limited || !inPhoneApp()) return;
    read();
    return onPhoneSignal((event) => {
      if (event === "recordings" || event === "calls" || event === "resume")
        read();
    });
  }, [read, limited]);
  const done = useCallback(() => {
    if (!item) return;
    void recordingHandled(item.eventId).then(() => setItem(null));
  }, [item]);
  return { item, hidden, done };
}

// Each number keeps its unit on the same line ("1 min 22 s" never leaves "s." alone
// at 390 px; builder, 24 Oct 2026).
function talkTime(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  return whole < 60
    ? `${whole}\u00a0seconds`
    : `${Math.floor(whole / 60)}\u00a0min ${whole % 60}\u00a0s`;
}

const HEARD_MISSED: Partial<Record<NativeCall["result"], string>> = {
  no_answer: "nobody answered",
  busy: "the line was busy",
  rejected: "they cut the call",
  failed: "the call didn't go through",
  no_network: "it had no network",
};

/** Above the wrap-up's step, for a call the phone's call history logged. */
export const AUTO_LOGGED =
  "Call logged automatically from call history. Add notes (optional).";

function heardLine(call: NativeCall): string {
  if (call.confirmation === "not_confirmed")
    return "Not confirmed. Your phone did not say whether the call was answered. Pick what happened below.";
  if (call.connected === true && call.durationSeconds === null)
    return "Your phone says they picked up.";
  if (call.connected === true)
    return `Your phone says you talked for ${talkTime(call.durationSeconds ?? 0)}.`;
  if (call.connected === false)
    return `Your phone says ${HEARD_MISSED[call.result] ?? "the call didn't connect"}.`;
  return "";
}

function PhoneCallEvidence({ call }: { call: NativeCall }) {
  const [historyOff, setHistoryOff] = useState(false);
  const unknown = call.confirmation === "not_confirmed";
  useEffect(() => {
    if (!unknown) return;
    let current = true;
    let revision = 0;
    const refresh = async () => {
      const read = ++revision;
      const status = await callLogStatus();
      if (current && read === revision && status)
        setHistoryOff(status.historyAccess === false);
    };
    void refresh();
    const stop = onPhoneSignal((signal) => {
      if (signal === "resume" || signal === "setup") void refresh();
    });
    return () => {
      current = false;
      stop();
    };
  }, [unknown]);
  if (unknown && historyOff)
    return (
      <div className={styles.heard}>
        <HistoryIcon size={14} aria-hidden="true" />
        <span>Call history is off</span>
        <Button onClick={() => void setupOpen("appSettings")}>
          Open app settings
        </Button>
      </div>
    );
  const line = heardLine(call);
  return line ? (
    <p className={styles.heard}>
      <HistoryIcon size={14} aria-hidden="true" />
      {line}
    </p>
  ) : null;
}

/* ---------- Timeline ---------- */

/**
 * When the lead came in, was added, last changed and given out (owner, 16 Nov
 * 2026: "when did this lead actually generate? ... without cluttering, add
 * these in icons"): each a date and time and how long ago, as far as they are
 * known. Owners and managers see all four; a seller sees when it was received.
 */
export function LeadTimeline({
  lead,
  full,
  now = new Date(),
  meta = null,
  children,
}: {
  lead: LeadRow;
  full: boolean;
  now?: Date;
  /** Beside the title: the honest count, "Called 3 times, talked once". */
  meta?: string | null;
  /** Every update, under the four rows (the lead's history). */
  children?: ReactNode;
}) {
  const rows: {
    key: string;
    icon: LucideIcon;
    label: string;
    at: string | null;
  }[] = [
    { key: "received", icon: Inbox, label: "Received", at: arrivedAt(lead) },
    ...(full
      ? [
          {
            key: "added",
            icon: CalendarPlus,
            label: "Added to Sales XRay",
            at: lead.created_at,
          },
          {
            key: "updated",
            icon: RefreshCw,
            label: "Last updated",
            at: lead.updated_at ?? null,
          },
          {
            key: "assigned",
            icon: UserCheck,
            label: "Assigned",
            at: lead.owner_person_id ? (lead.assigned_at ?? null) : null,
          },
        ]
      : []),
  ];
  // A moment nobody recorded has no row: "Last updated —" says nothing.
  const said = rows.filter(
    ({ key, at }) => at || (key === "assigned" && !lead.owner_person_id),
  );
  return (
    <section
      className={styles.timeline}
      aria-label="Timeline"
      data-lead-timeline=""
    >
      <div className={page.cardHead}>
        <h3 className={styles.timelineTitle}>Timeline</h3>
        {meta ? <span className={page.cardMeta}>{meta}</span> : null}
      </div>
      <dl className={styles.timelineRows}>
        {said.map(({ key, icon: Icon, label, at }) => (
          <div key={key} data-timeline={key}>
            <Icon size={16} aria-hidden="true" />
            <dt>{label}</dt>
            <dd>
              {at ? (
                <>
                  <time dateTime={at}>{fullTime(at)}</time>
                  <small>{ago(at, now)}</small>
                </>
              ) : (
                <small>Not assigned yet</small>
              )}
            </dd>
          </div>
        ))}
      </dl>
      {children}
    </section>
  );
}

/* ---------- History ---------- */

/** Whether the viewer did it: their own name reads "You" on the lead's page. */
function isOwn(event: LeadEvent, me: string | null | undefined): boolean {
  return !!me && event.actor_person_id === me;
}

/** A line of the history as its viewer reads it. An owner comes as a name
 *  alone, so it is "you" only where the lead is theirs (`mine`, that name). */
function toViewer(
  event: LeadEvent,
  me: string | null,
  mine: string | null,
): LeadEvent {
  const owner = (name: string | null) => (mine && name === mine ? "you" : name);
  return {
    ...event,
    actor_name: isOwn(event, me) ? "You" : event.actor_name,
    owner_name: owner(event.owner_name),
    previous_owner_name: owner(event.previous_owner_name),
  };
}

/** Undo a change an AI app made (7 days): a note stops showing, a task is cancelled. */
function UndoAppButton({
  event,
  leadId,
  onChanged,
}: {
  event: LeadEvent;
  leadId: string;
  onChanged: (next: LeadDetail) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (!event.can_undo || !event.change_id) return null;
  const changeId = event.change_id;
  const undo = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await undoAppChange(changeId);
      onChanged(await readLead(leadId));
    } catch (reason) {
      setProblem(
        reason instanceof LeadsError
          ? reason.message
          : "Not undone. Try again.",
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button
        type="button"
        className={styles.linkButton}
        disabled={busy}
        onClick={() => void undo()}
      >
        <SteadyWord busy={busy} rest="Undo" going="Undoing…" />
      </button>
      {problem ? (
        <span className={styles.error} role="alert">
          {problem}
        </span>
      ) : null}
    </>
  );
}

/** Mark private (Salestrail's untracked call): the seller's own phone-logged call; on one
 *  called by mistake, its Undo. */
function PrivacyButton({
  event,
  onChanged,
}: {
  event: LeadEvent;
  onChanged: (next: LeadDetail) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (!event.can_hide || !event.event_id) return null;
  const eventId = event.event_id;
  const flip = async () => {
    setBusy(true);
    setProblem(null);
    try {
      onChanged(
        await (event.mistake
          ? undoCallMistake(eventId)
          : setCallPrivacy(eventId, !event.private)),
      );
    } catch (reason) {
      setProblem(
        reason instanceof LeadsError ? reason.message : "Not saved. Try again.",
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button
        type="button"
        className={styles.linkButton}
        disabled={busy}
        onClick={() => void flip()}
      >
        {event.mistake
          ? "Undo"
          : event.private
            ? "Show to my team"
            : "Make private"}
      </button>
      {problem ? (
        <span className={styles.error} role="alert">
          {problem}
        </span>
      ) : null}
    </>
  );
}

/**
 * The lead's story in a few lines, before its history (the ease-of-use wave, 22 Oct
 * 2026: "a lead timeline that reads like a story"): where it came from, how often it
 * was tried and talked to, how the last call went, and where it stands now.
 */
export function storyLines(
  detail: LeadDetail,
  now: Date = new Date(),
): string[] {
  const lead = detail.lead;
  const when_ = ago(arrivedAt(lead), now);
  const lines = [
    lead.source === "manual"
      ? `Added by hand ${when_}.`
      : lead.source === "referral"
        ? `Came in ${when_} as a referral.`
        : `Came in ${when_} from ${
            lead.source_label.startsWith("File:")
              ? "a file import"
              : lead.source_label
          }.`,
  ];
  // An answer taken back with Undo is no longer what happened.
  const results = detail.events.filter(
    (event) => event.kind === "result" && !event.answer_undone,
  );
  // Calls the phone logged by itself (its dialler, incoming calls) count too: the
  // question above the story may be about one (Redmi #12, 23 Oct 2026).
  const phoneTalks = detail.events.filter(
    (event) =>
      event.kind === "call" && event.via === "phone" && event.connected,
  );
  // One rule with Home's numbers (phone personas, 1 Nov 2026: a call with its
  // transcript read "not reached yet"): the phone measured talk, said connected,
  // or the call has a transcript; a dial counts through "We talked" (results).
  const talkedCall = (event: (typeof detail.events)[number]) =>
    event.kind === "call" &&
    !event.mistake &&
    // What the seller said of a call is told by its answer.
    event.confirmation !== "manual" &&
    (event.connected === true ||
      !!event.submission_id ||
      (!!event.via && (event.duration_seconds ?? 0) > 0));
  const talks = Math.max(
    results.filter((event) => event.connected).length,
    detail.events.filter(talkedCall).length,
  );
  const tries = triesOf(detail);
  // One word for it all over the page: "Called" once somebody talked to them,
  // as the chip under the name says, and "Tried" while nobody has.
  const times = tries === 1 ? "once" : `${tries} times`;
  if (!tries) lines.push("Not called yet.");
  else
    lines.push(
      talks
        ? `Called ${times}, talked ${talks === 1 ? "once" : `${talks} times`}.`
        : isCompanyApp()
          ? `Tried ${times}, no answer yet.`
          : `Tried ${times}, not reached yet.`,
    );
  const last = results[0];
  const lastPhone = phoneTalks[0];
  if (lastPhone && (!last || Date.parse(lastPhone.at) > Date.parse(last.at)))
    lines.push(
      `Last talk ${ago(lastPhone.at, now)}: ${talkTime(lastPhone.duration_seconds ?? 0)} on the phone.`,
    );
  else if (last)
    lines.push(
      last.connected
        ? `Last talk ${ago(last.at, now)}: ${last.stage_label ?? "talked"}.`
        : `Last try ${ago(last.at, now)}: ${(last.reason_label ?? "not reached").toLowerCase()}.`,
    );
  lines.push(
    `Now: ${lead.stage_label}${
      lead.next_action_at ? `, next call ${when(lead.next_action_at, now)}` : ""
    }.`,
  );
  return lines;
}

/** "Today", "Yesterday" or "Mon 20 Oct": the history's day headers. */
/** The stage chip's colour: Won good, Lost and Junk bad, open stages accent. */
export function stageTone(stage: Stage): "good" | "bad" | "accent" {
  if (stage === "won") return "good";
  return stage === "lost" || stage === "junk" ? "bad" : "accent";
}

export function dayLabel(iso: string, now: Date = new Date()): string {
  const at = new Date(iso);
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (at.toDateString() === now.toDateString()) return "Today";
  if (at.toDateString() === yesterday.toDateString()) return "Yesterday";
  return at.toLocaleDateString("en-IN", {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
}

/** The lead's contact line, with calls made before the log began, and how the
 *  last contact was made. */
function contactLine(detail: LeadDetail) {
  const contact = contactSoFar(detail);
  return [
    contact,
    !contact
      ? undefined
      : contact === detail.outreach
        ? lastTouchChannel(
            contact,
            detail.events.map((event) => event.touch),
          )
        : "call",
  ] as const;
}

/** Before a message is sent: how often they were contacted so far. */
function ContactBefore({ detail }: { detail: LeadDetail }) {
  const [contact, last] = contactLine(detail);
  return contact ? <OutreachLine guard={contact} last={last} /> : null;
}

/** A line's time under its day header: "4:30 pm". */
export function clockTime(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-IN", {
    hour: "numeric",
    minute: "2-digit",
  });
}

type DiscTone = "accent" | "good" | "warn" | "bad" | "plain";

/** Each event's disc on the call history (lead page P5): its kind's tint and
 *  a 14 dp glyph. Calls and stage work teal, chats green, notes amber, a call
 *  missed or not answered red, the rest plain. */
export function historyDisc(event: LeadEvent): {
  tone: DiscTone;
  icon: ReactNode;
} {
  const size = 14;
  switch (event.kind) {
    case "call":
      if (event.mistake)
        return { tone: "plain", icon: <PhoneOff size={size} /> };
      return event.direction === "missed" || event.direction === "rejected"
        ? { tone: "bad", icon: <PhoneMissed size={size} /> }
        : { tone: "accent", icon: <Phone size={size} /> };
    case "result":
      return event.connected
        ? { tone: "accent", icon: <PhoneCall size={size} /> }
        : { tone: "bad", icon: <PhoneOff size={size} /> };
    case "note":
      return { tone: "warn", icon: <NotebookPen size={size} /> };
    case "message":
      return {
        tone: "good",
        icon:
          event.channel === "whatsapp" ? (
            <MessageCircle size={size} />
          ) : (
            <MessageSquareText size={size} />
          ),
      };
    case "scheduled":
      return { tone: "accent", icon: <CalendarClock size={size} /> };
    case "task":
      return { tone: "accent", icon: <ListChecks size={size} /> };
    case "stage":
      return { tone: "accent", icon: <ArrowRightLeft size={size} /> };
    case "meeting":
      return { tone: "accent", icon: <CalendarCheck size={size} /> };
    case "captured":
      return { tone: "plain", icon: <UserPlus size={size} /> };
    case "repeat":
      return { tone: "warn", icon: <Repeat size={size} /> };
    case "assigned":
    case "reassigned":
      return { tone: "plain", icon: <Shuffle size={size} /> };
    case "edited":
      return { tone: "plain", icon: <Pencil size={size} /> };
    default:
      return { tone: "plain", icon: <Sparkles size={size} /> };
  }
}

/** Why the lead went to this person. A phone shows it at a tap on the line,
 *  the time staying in sight; wider screens show it at once. */
function WhyPicked({ words }: { words: string }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <>
      <button
        type="button"
        className={page.tlWhy}
        aria-expanded={open}
        aria-controls={id}
        aria-label="Why this person"
        data-sx-feature="lead_history_why_picked"
        onClick={() => setOpen((shown) => !shown)}
      >
        <ChevronDown size={16} aria-hidden="true" />
      </button>
      <span
        id={id}
        className={page.tlDetail}
        data-why=""
        data-open={open ? "" : undefined}
      >
        {words}
      </span>
    </>
  );
}

/**
 * The lead's call history (lead page P5, spec §3): today's history in one
 * column, newest first, each event a tinted disc on a 2 dp line, its title
 * and under it the detail and the time. The follow-up still to come is pinned
 * first with a mint "Upcoming". A call with a Report opens it from anywhere
 * on its row ("View report" at its end); the newest call's recording in and
 * not analysed offers "Generate report". The capture state says why a call
 * has no recording. Day headers come back past five events.
 */
export function History({
  events,
  me = null,
  mine = null,
  onChanged,
  leadId,
  chats = [],
  focusAt = null,
  label = "History",
  upcoming = null,
  onGenerate,
  onTouches,
  shown,
}: {
  /** A touch line's Details: the lead's touch sheet (v1.95). */
  onTouches?: () => void;
  events: LeadEvent[];
  /** The viewer: what they did themselves says "You", as Assigned to does. */
  me?: string | null;
  /** Their name, on a lead of their own: "Assigned to you". */
  mine?: string | null;
  onChanged?: (next: LeadDetail) => void;
  /** For Undo on a change an AI app made: the lead is read again after. */
  leadId?: string;
  /** The lead's chats, one line per app per day (lead hub, 22 Oct 2026). */
  chats?: ChatDay[];
  /** Opened from My work: the line made at this time is scrolled to and lit. */
  focusAt?: string | null;
  /** What a screen reader calls the list. */
  label?: string;
  /** The follow-up still to come, pinned first. */
  upcoming?: { at: string; note: string | null } | null;
  /** The newest call's recording is in but not analysed: make its Report. */
  onGenerate?: () => void;
  /** How many lines show before See more (the lead page: Dipak's bug 198,
   *  10 Nov 2026, "this should not look full": the three newest, then See
   *  more for all of them). The follow-up to come is pinned and not counted. */
  shown?: number;
}) {
  const list = useRef<HTMLOListElement>(null);
  const [all, setAll] = useState(false);
  const [pulse, setPulse] = useState(0);
  // Back from a call's report opens the lead anew where its page wasn't kept
  // (the Android app, the page the app was opened on): at the call it was
  // opened from again, not at the lead's top.
  const [leftAt] = useState(leftAtRow);
  useBackAtRow(list, events.length > 0);
  // The lines past the first `shown` (and their day chips), for See more's
  // entrance and See less's exit (owner, live bench, 12 Dec 2026).
  const extraLines = () => {
    const rows = [...(list.current?.children ?? [])] as HTMLElement[];
    let seen = 0;
    return rows.filter((row) => {
      if (row.dataset.at) seen += 1;
      return (
        shown !== undefined && (row.dataset.at ? seen > shown : seen >= shown)
      );
    });
  };
  useLayoutEffect(() => {
    if (!all) return;
    const rows = extraLines();
    rows.forEach((row, index) => {
      row.style.setProperty("--i", String(index));
      row.dataset.enter = "";
    });
    const timer = window.setTimeout(
      () => rows.forEach((row) => delete row.dataset.enter),
      900 + rows.length * 60,
    );
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [all]);
  const toggleAll = () => {
    haptic("tap");
    setPulse((count) => count + 1);
    if (!all) {
      setAll(true);
      return;
    }
    const rows = extraLines().reverse();
    const still = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    if (still || !rows.length) {
      setAll(false);
      return;
    }
    rows.forEach((row, index) => {
      row.style.setProperty("--i", String(Math.min(index, 6)));
      row.dataset.leave = "";
    });
    window.setTimeout(() => setAll(false), 260 + Math.min(rows.length, 6) * 40);
  };
  useEffect(() => {
    if (!focusAt) return;
    const line = [
      ...(list.current?.querySelectorAll<HTMLElement>("li[data-at]") ?? []),
    ].find((item) => item.dataset.at === focusAt);
    if (!line) return;
    line.scrollIntoView?.({ block: "center", behavior: "smooth" });
    line.dataset.focus = "";
    const timer = window.setTimeout(() => delete line.dataset.focus, 2600);
    return () => window.clearTimeout(timer);
  }, [focusAt, events.length]);
  // Newest first, calls and chats in one line of time.
  const items: { at: string; index: number; chat?: ChatDay }[] = [
    ...events.map((event, index) => ({ at: event.at, index })),
    ...chats.map((chat, index) => ({
      at: chat.at,
      index: events.length + index,
      chat,
    })),
  ];
  if (chats.length)
    items.sort(
      (a, b) => Date.parse(b.at) - Date.parse(a.at) || a.index - b.index,
    );
  const days = items.length > 5;
  // Opened at an older line (My work, Back from its report): all of it, so
  // that line can show.
  const asked = items.findIndex((item) =>
    focusAt
      ? item.at === focusAt
      : !!leftAt && !item.chat && events[item.index].submission_id === leftAt,
  );
  const folded =
    shown !== undefined && items.length > shown && !all && asked < shown;
  const lines = folded ? items.slice(0, shown) : items;
  const newestCall = events.findIndex(
    (event) => event.kind === "call" && !event.mistake,
  );
  // Under a day header the time alone; without headers, the day too.
  const stamp = (at: string) =>
    days ? clockTime(at) : `${dayLabel(at)}, ${clockTime(at)}`;
  return (
    <>
      <ol className={page.timeline} aria-label={label} ref={list}>
        {upcoming ? (
          <li className={page.tlRow} data-kind="upcoming">
            <span className={page.disc} data-tone="now" aria-hidden="true">
              <CalendarClock size={14} />
            </span>
            <span className={page.tlBody}>
              <span className={page.tlTitle}>
                Follow-up
                <span className={page.upcoming}>Upcoming</span>
              </span>
              <span className={page.tlDetail}>
                {[upperFirst(when(upcoming.at)), upcoming.note]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </span>
          </li>
        ) : null}
        {lines.map((item, position) => {
          const day = dayLabel(item.at);
          const header =
            days &&
            (position === 0 || dayLabel(lines[position - 1].at) !== day) ? (
              <li className={page.tlDay} aria-hidden="true">
                <span>{day}</span>
              </li>
            ) : null;
          if (item.chat)
            return (
              <Fragment key={item.chat.key}>
                {header}
                <li className={page.tlRow} data-kind="chat" data-opens="">
                  <span
                    className={page.disc}
                    data-tone="good"
                    aria-hidden="true"
                  >
                    <MessageCircle size={14} />
                  </span>
                  <span className={page.tlBody}>
                    <span className={page.tlTitle}>
                      {chatDayTitle(item.chat)}
                    </span>
                    <span className={page.tlDetail}>
                      {item.chat.last
                        ? `${item.chat.last.mine ? "You: " : ""}${item.chat.last.text}`
                        : stamp(item.at)}
                    </span>
                  </span>
                  <Link
                    className={page.tlAction}
                    href={item.chat.href}
                    prefetch={false}
                  >
                    Open chat
                  </Link>
                </li>
              </Fragment>
            );
          const event = events[item.index];
          const index = item.index;
          const text = eventText(toViewer(event, me, mine));
          const disc = historyDisc(event);
          const report = event.kind === "call" ? event.submission_id : null;
          const generate =
            event.kind === "call" &&
            index === newestCall &&
            !!event.recording &&
            !event.submission_id &&
            !!onGenerate;
          const words = event.private
            ? "Only you see this call. It isn't counted."
            : text.detail;
          const picked =
            (event.kind === "assigned" || event.kind === "reassigned") &&
            /\bPicked automatically\b/.test(words ?? "");
          return (
            <Fragment key={`${event.at}-${index}`}>
              {header}
              <li
                className={page.tlRow}
                data-kind={event.kind}
                data-at={event.at}
                data-report={report ? "" : undefined}
                data-left-row={report ?? undefined}
                data-opens={
                  report || (event.touch && onTouches) ? "" : undefined
                }
                data-missed={
                  event.direction === "missed" || event.direction === "rejected"
                    ? true
                    : undefined
                }
              >
                <span
                  className={page.disc}
                  data-tone={disc.tone}
                  aria-hidden="true"
                >
                  {disc.icon}
                </span>
                <span className={page.tlBody}>
                  <span className={page.tlTitle}>
                    {text.title}
                    {event.private ? (
                      <span className={styles.privateTag}>Private</span>
                    ) : null}
                    {sourceBadge(event) ? (
                      <span className={pipe.badge}>{sourceBadge(event)}</span>
                    ) : null}
                    {event.app_label ? (
                      <span className={pipe.badge}>via {event.app_label}</span>
                    ) : null}
                  </span>
                  {/* The time keeps a line of its own: long words are cut
                      after two lines, and it went with them. */}
                  {words && picked ? (
                    <WhyPicked words={words} />
                  ) : words ? (
                    <span className={page.tlDetail}>{words}</span>
                  ) : null}
                  <span className={page.tlDetail}>
                    <time dateTime={event.at}>{stamp(event.at)}</time>
                  </span>
                  {event.touch ? (
                    <TouchLine touch={event.touch} actor={event.actor_name} />
                  ) : null}
                  {event.kind === "call" && !event.mistake ? (
                    <AutoCaptureState
                      eventId={event.event_id}
                      connected={event.connected}
                      confirmation={event.confirmation}
                    />
                  ) : null}
                  {onChanged ? (
                    <PrivacyButton event={event} onChanged={onChanged} />
                  ) : null}
                  {onChanged && leadId ? (
                    <UndoAppButton
                      event={event}
                      leadId={leadId}
                      onChanged={onChanged}
                    />
                  ) : null}
                </span>
                {report ? (
                  <Link
                    className={page.tlAction}
                    href={storyHref(report)}
                    onClick={(tap) => {
                      if (plainTap(tap)) leaveAtRow(report);
                    }}
                  >
                    View report
                  </Link>
                ) : event.touch && onTouches ? (
                  <button
                    type="button"
                    className={page.tlAction}
                    data-sx-feature="outreach_touch_details"
                    onClick={onTouches}
                  >
                    Details
                  </button>
                ) : generate ? (
                  <button
                    type="button"
                    className={page.tlAction}
                    onClick={onGenerate}
                  >
                    Generate report
                  </button>
                ) : null}
              </li>
            </Fragment>
          );
        })}
      </ol>
      {shown !== undefined && items.length > shown && (all || folded) ? (
        <button
          type="button"
          className={page.textAction}
          aria-expanded={!folded}
          data-more-toggle=""
          onClick={toggleAll}
        >
          <span key={folded ? "more" : "less"} className={page.moreWords}>
            {folded ? "See more" : "See less"}
          </span>
          <ChevronDown
            size={16}
            className={page.moreChevron}
            aria-hidden="true"
          />
          {pulse ? (
            <span key={pulse} className={page.morePulse} aria-hidden="true" />
          ) : null}
        </button>
      ) : null}
    </>
  );
}

/* ---------- Simulated call ---------- */

const STEPS: SimulationStep[] = [
  "recording",
  "saving",
  "linking",
  "checking",
  "starting",
];

/** The terms version a person agreed to on this device: asked once, not per call. */
const termsKey = (sha: string) => `sx.recording-terms.${sha}`;
function agreedBefore(sha: string): boolean {
  try {
    return window.localStorage.getItem(termsKey(sha)) === "1";
  } catch {
    return false;
  }
}
function rememberAgreed(sha: string) {
  try {
    window.localStorage.setItem(termsKey(sha), "1");
  } catch {
    // A private window keeps nothing: the tick is asked again next time.
  }
}

/**
 * A test workspace's call recording (owner, live bench, 12 Dec 2026: "show
 * the card a normal user actually sees"): the same Call recording card a
 * phone workspace has after a call, with a sample recording in the place of
 * the phone's own. The terms are agreed once for their version; after that
 * the card only says so.
 */
function SimulatedCall({
  detail,
  onDone,
  onBusy,
}: {
  detail: LeadDetail;
  onDone: (next: LeadDetail) => void;
  /** The card is past its first row: the call dock steps aside. */
  onBusy?: (busy: boolean) => void;
}) {
  const [state, setState] = useState<
    "idle" | "loading" | "ready" | "running" | "done" | "error"
  >("idle");
  const [pick, setPick] = useState<SimulationPick | null>(null);
  const [policy, setPolicy] = useState<UploadPolicy | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [known, setKnown] = useState(false);
  const [step, setStep] = useState<SimulationStep>("recording");
  const [error, setError] = useState<string | null>(null);
  const [submission, setSubmission] = useState<string | null>(null);
  const task = useRef<AbortController | null>(null);

  useEffect(() => () => task.current?.abort(), []);
  useEffect(() => {
    onBusy?.(state !== "idle" && state !== "done");
  }, [state, onBusy]);

  // Only an owner or admin starts one: nobody else sees a word about it.
  if (!detail.can_assign) return null;

  const prepare = async () => {
    setState("loading");
    setError(null);
    try {
      const [nextPick, nextPolicy] = await Promise.all([
        pickSimulation(detail.lead.lead_id),
        readUploadPolicy(),
      ]);
      const before = agreedBefore(nextPolicy.policy_sha256);
      setPick(nextPick);
      setPolicy(nextPolicy);
      setKnown(before);
      setAgreed(before);
      setState("ready");
    } catch (reason) {
      setError(
        reason instanceof LeadsError
          ? reason.message
          : "The sample recording couldn't load.",
      );
      setState("error");
    }
  };

  const run = async () => {
    if (!pick || !policy || !agreed) return;
    rememberAgreed(policy.policy_sha256);
    const controller = new AbortController();
    task.current = controller;
    setState("running");
    setError(null);
    try {
      const next = await runSimulatedCall({
        lead: detail,
        pick,
        policy,
        onStep: setStep,
        signal: controller.signal,
      });
      const call = next.events.find((event) => event.kind === "call");
      setSubmission(call?.submission_id ?? null);
      setState("done");
      onDone(next);
    } catch (reason) {
      if (controller.signal.aborted) return;
      setError(
        reason instanceof LeadsError
          ? reason.message
          : "The sample call stopped. Try again.",
      );
      setState("error");
    }
  };

  const minutes = pick
    ? Math.max(1, Math.round(pick.duration_seconds / 60))
    : null;

  return (
    <section
      className={styles.panel}
      aria-label="Call recording"
      aria-live="polite"
      data-sample=""
    >
      {state === "idle" ? (
        <h3 className={styles.srOnly}>Call recording</h3>
      ) : (
        <div className={styles.panelHead}>
          <h3>Call recording</h3>
          {state === "done" ? <Badge tone="good">Added</Badge> : null}
        </div>
      )}
      {state === "idle" ? (
        <button
          type="button"
          className={styles.recordPick}
          onClick={() => void prepare()}
        >
          <span className={styles.wayIcon}>
            <Mic size={20} aria-hidden="true" />
          </span>
          <span>
            <strong>Recorded this call?</strong>
            <small>Upload it to get its Report.</small>
          </span>
          <span className={styles.recordGo} aria-hidden="true">
            <Upload size={16} />
            Upload
          </span>
        </button>
      ) : null}
      {state === "loading" ? (
        <p className={styles.hint}>Getting a sample recording…</p>
      ) : null}
      {pick && (state === "ready" || state === "running") ? (
        <p className={styles.fileLine}>
          <strong>Sample call · {minutes} min</strong>
          <small>saved as {pick.owner_name}&apos;s call</small>
        </p>
      ) : null}
      {state === "ready" && policy ? (
        <>
          {known ? (
            <p className={styles.termsKnown}>
              <Check size={14} aria-hidden="true" />
              <span>
                On the terms you agreed to ·{" "}
                <details className={styles.termsInline}>
                  <summary>Read</summary>
                  <span>{policy.description}</span>
                </details>
              </span>
            </p>
          ) : (
            <>
              <details className={styles.terms}>
                <summary>{policy.title}</summary>
                <p>{policy.description}</p>
              </details>
              <label className={styles.toggle}>
                <input
                  type="checkbox"
                  checked={agreed}
                  onChange={(event) => setAgreed(event.target.checked)}
                />
                I agree to these terms (asked once)
              </label>
            </>
          )}
          <div className={styles.row}>
            <Button onClick={() => setState("idle")}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() => void run()}
              disabled={!agreed}
            >
              Analyse the call
            </Button>
          </div>
        </>
      ) : null}
      {state === "running" ? (
        <ol className={styles.steps}>
          {STEPS.map((item) => (
            <li
              key={item}
              data-state={
                STEPS.indexOf(item) < STEPS.indexOf(step)
                  ? "done"
                  : item === step
                    ? "now"
                    : "later"
              }
            >
              {STEP_LABELS[item]}
            </li>
          ))}
        </ol>
      ) : null}
      {state === "done" ? (
        <p className={styles.hint}>
          Analysis started. The call&apos;s Report appears in a few minutes;
          record what happened below in the meantime.{" "}
          {submission ? (
            <Link className={styles.historyLink} href={storyHref(submission)}>
              Open the call
            </Link>
          ) : null}
        </p>
      ) : null}
      {state === "error" ? (
        <>
          <p className={styles.error} role="alert">
            {error}
          </p>
          <div className={styles.row}>
            <Button onClick={() => void prepare()}>Try again</Button>
          </div>
        </>
      ) : null}
    </section>
  );
}

/* ---------- Call recording ---------- */

type Me = Desk["me"];

const UPLOAD_STEPS: SimulationStep[] = [
  "saving",
  "linking",
  "checking",
  "starting",
];
const AUDIO = "audio/*,.m4a,.mp3,.wav,.aac,.amr,.awb,.ogg,.opus,.3gp,.3ga";

function sizeLabel(bytes: number): string {
  return bytes >= 1_000_000
    ? `${(bytes / 1_000_000).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1_000))} KB`;
}

/** After a real call: the phone's own recording becomes this lead's analysed call. */
function RecordingUpload({
  detail,
  onDone,
  found = null,
  waiting = false,
  next = false,
  onNext,
  callEventId = null,
  appCall,
  hidden = false,
  onAttached,
  readFound,
}: {
  detail: LeadDetail;
  /** Reads `found` from elsewhere than the phone: a company-number call's recording. */
  readFound?: () => Promise<File>;
  onDone: (next: LeadDetail) => void;
  /** The call on this lead the recording belongs to (one the phone logged from its dialer). */
  callEventId?: string | null;
  appCall?: AppCallRecordingTarget;
  /** The phone hides its call recordings until All files access is allowed (Redmi audit #49). */
  hidden?: boolean;
  /** The recording is on the lead: the phone stops offering it. */
  onAttached?: () => void;
  /** The step after "How did the call go?": in view, with its own heading. */
  next?: boolean;
  /** Start calling: move on to the next lead, with or without analysing. */
  onNext?: () => void;
  /** The phone app found its own recording of the call that just ended. */
  found?: NativeRecording | null;
  /** The phone app is still looking for that recording. */
  waiting?: boolean;
}) {
  const [state, setState] = useState<
    "idle" | "reading" | "ready" | "running" | "done" | "error"
  >("idle");
  const [file, setFile] = useState<File | null>(null);
  // One attempt per chosen file, so trying again never saves the call twice.
  const [attempt, setAttempt] = useState("");
  const [policy, setPolicy] = useState<UploadPolicy | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [step, setStep] = useState<SimulationStep>("saving");
  const [error, setError] = useState<string | null>(null);
  const [submission, setSubmission] = useState<string | null>(null);
  const [target, setTarget] = useState<{
    callEventId: string | null;
    appCall?: AppCallRecordingTarget;
  } | null>(null);
  const thisCall = { callEventId, appCall };
  // Analyse my calls automatically (owner, 26 Oct 2026): with the seller's
  // standing consent the recording found for this call starts with no tap;
  // without a choice yet, the sheet asks once.
  const [automatic, setAutomatic] = useState(false);
  const [nativeCapture, setNativeCapture] = useState(false);
  const [asking, setAsking] = useState(false);
  const [canEnableAutomatic, setCanEnableAutomatic] = useState(false);
  const askedFor = useRef<string | null>(null);
  const turnedOn = useRef(false);
  const idleNow = useRef(true);
  const task = useRef<AbortController | null>(null);
  const panel = useRef<HTMLElement>(null);
  const warning = checkWarning(found);
  const silent = found?.check?.verdict === "silent";

  useEffect(() => () => task.current?.abort(), []);
  useEffect(() => {
    idleNow.current = state === "idle";
  }, [state]);
  useEffect(() => {
    if (next)
      panel.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [next]);

  const choose = async (picked: File | undefined, forCall: typeof target) => {
    if (!picked) return;
    setFile(picked);
    setTarget(forCall);
    setAgreed(false);
    setAttempt(crypto.randomUUID());
    setError(null);
    setState("ready");
    if (policy) return;
    try {
      setPolicy(await readUploadPolicy());
    } catch {
      setError("The recording terms didn't load. Try again.");
      setState("error");
    }
  };

  const takeFound = async () => {
    if (!found) return;
    setError(null);
    setState("reading");
    try {
      const file = readFound
        ? await readFound()
        : await readPhoneRecording(found);
      await choose(file, thisCall);
    } catch {
      setError(
        "Your phone didn't share the recording. Pick it from your files instead.",
      );
      setState("error");
    }
  };

  const send = async (
    chosen: File,
    terms: UploadPolicy,
    key: string,
    consent: UploadConsent,
    forCall: typeof target,
  ) => {
    const controller = new AbortController();
    task.current = controller;
    setState("running");
    setStep("saving");
    setError(null);
    try {
      const next = await runRecordingUpload({
        lead: detail,
        file: chosen,
        policy: terms,
        attempt: key,
        onStep: setStep,
        signal: controller.signal,
        callEventId: forCall?.callEventId,
        appCall: forCall?.appCall,
        consent,
      });
      const call = next.events.find(
        (event) =>
          event.kind === "call" &&
          event.recording &&
          (!forCall?.callEventId || event.event_id === forCall.callEventId) &&
          (!forCall?.appCall?.app_call_id ||
            event.app_call_id === forCall.appCall.app_call_id),
      );
      setSubmission(call?.submission_id ?? null);
      setState("done");
      if (forCall) onAttached?.();
      onDone(next);
    } catch (reason) {
      if (controller.signal.aborted) return;
      if (
        consent === "standing" &&
        reason instanceof LeadsError &&
        reason.status === 409
      ) {
        // Not on for this person here after all: today's tap, the same
        // recording, unticked.
        notify({
          id: "auto-analysis",
          tone: "info",
          title: "Analyse this call yourself",
          message: reason.message,
        });
        setAutomatic(false);
        setAgreed(false);
        setState("ready");
        return;
      }
      setError(
        reason instanceof LeadsError
          ? uploadProblem(reason)
          : "The recording didn't upload. Check your connection and try again.",
      );
      setState("error");
    }
  };

  const run = () => {
    if (file && policy && agreed)
      void send(file, policy, attempt, "accepted", target);
  };

  // The found recording, uploaded and started under the standing consent.
  const startOnItsOwn = async (view: AutoAnalysis, signal?: AbortSignal) => {
    if (!found || view.state !== "on" || !view.can_start) return;
    const [terms, capture] = await Promise.all([
      readUploadPolicy(signal).catch(() => null),
      readFound ? null : autoCaptureStatus(),
    ]);
    if (
      signal?.aborted ||
      !idleNow.current ||
      !terms ||
      !/^[a-f0-9]{64}$/i.test(terms.policy_sha256) ||
      view.terms_sha256 !== terms.policy_sha256
    )
      return;
    // The native queue owns dialler uploads and the Undo period, where this
    // phone allows all it needs; else the found recording stays one tap away.
    if (!readFound) {
      if (uploadsByItself(capture)) setNativeCapture(true);
      return;
    }
    setError(null);
    setState("reading");
    let chosen: File;
    try {
      chosen = await readFound();
    } catch {
      setError(
        "Your phone didn't share the recording. Pick it from your files instead.",
      );
      setState("error");
      return;
    }
    const key = crypto.randomUUID();
    setTarget(thisCall);
    setFile(chosen);
    setPolicy(terms);
    setAttempt(key);
    setAutomatic(true);
    await send(chosen, terms, key, "standing", thisCall);
  };

  // The latest start for the effect below, which runs once per recording.
  const startRef = useRef(startOnItsOwn);
  useEffect(() => {
    startRef.current = startOnItsOwn;
  });

  // Once per recording the phone found, before anything else was done with it.
  useEffect(() => {
    if (!found || silent || warning || askedFor.current === found.name) return;
    const controller = new AbortController();
    readAutoAnalysis(controller.signal).then(
      (view) => {
        if (controller.signal.aborted || !idleNow.current) return;
        askedFor.current = found.name;
        setCanEnableAutomatic(
          !view.can_start && (view.state === "ask" || view.state === "off"),
        );
        const choice = afterCallStart(view);
        if (choice === "start") void startRef.current(view, controller.signal);
        else if (choice === "ask") {
          // The day's one gentle ask (auto-start.ts nudgeDue).
          markNudged();
          setAsking(true);
        }
      },
      // Not read: today's tap.
      () => undefined,
    );
    return () => controller.abort();
  }, [found, silent, warning]);

  const picker = (
    label: string,
    sub: string,
    forCall: typeof target = null,
  ) => (
    <label className={styles.recordPick}>
      <span className={styles.wayIcon}>
        <Mic size={20} aria-hidden="true" />
      </span>
      <span>
        <strong>{label}</strong>
        <small>{sub}</small>
      </span>
      <span className={styles.recordGo} aria-hidden="true">
        <Upload size={16} />
        Upload
      </span>
      <input
        type="file"
        accept={AUDIO}
        aria-label={label}
        onChange={(event) => {
          void choose(event.target.files?.[0], forCall);
          event.target.value = "";
        }}
      />
    </label>
  );
  // A lead holds one recording per call (Rajesh, 11 Dec 2026): another call's
  // recording, from the files or a call already uploaded, is always one tap
  // away, also while the phone uploads this call's by itself.
  const words = recordingPickWords(detail, !!found && !nativeCapture, next);
  const another = hasRecording(detail);
  const linkUploaded =
    !next && (!found || nativeCapture) ? (
      <LinkUploadedCall detail={detail} onDone={onDone} />
    ) : null;

  if (nativeCapture && state === "idle")
    return (
      <section className={styles.panel} aria-label="Call recording">
        <h3>Automatic upload on</h3>
        <p>
          Matched lead recordings upload in the background. Use Undo in the
          upload notification to keep this call on your phone.
        </p>
        <AutoCaptureState eventId={callEventId} />
        {picker(
          another ? words.label : "Add another call’s recording",
          another
            ? words.sub
            : "Also from another number. It gets its own Report.",
        )}
        {linkUploaded}
      </section>
    );

  return (
    <section
      ref={panel}
      className={styles.panel}
      aria-label="Call recording"
      aria-live="polite"
    >
      <div className={styles.panelHead}>
        <h3>{next ? "Saved. Analyse the call?" : "Call recording"}</h3>
        {state === "done" ? <Badge tone="good">Added</Badge> : null}
      </div>
      {state === "idle" && hidden && !found ? (
        <>
          <p className={styles.recordWarn}>
            Your phone hides its call recordings. Allow All files access so
            Sales XRay can find this call&apos;s recording.
          </p>
          <div className={styles.row}>
            <Button onClick={() => void setupOpen("allFiles")}>
              Allow All files access
            </Button>
          </div>
        </>
      ) : null}
      {state === "idle" && found && warning ? (
        <p className={styles.recordWarn} role="status">
          {warning}
        </p>
      ) : null}
      {state === "idle" && found && !silent ? (
        <button
          type="button"
          className={styles.recordPick}
          data-found=""
          onClick={() => void takeFound()}
        >
          <span className={styles.wayIcon}>
            <Mic size={20} aria-hidden="true" />
          </span>
          <span>
            <strong>Analyse this call&apos;s recording</strong>
            <small>
              {readFound
                ? "Recorded on the company number"
                : "Your phone recorded it"}
              : {found.name}
              {found.durationMs
                ? ` · ${talkTime(found.durationMs / 1000)}`
                : ""}
            </small>
          </span>
        </button>
      ) : null}
      {state === "idle" && !found && waiting ? (
        <p className={styles.hint}>
          Looking for your phone&apos;s recording of this call…
        </p>
      ) : null}
      {state === "idle"
        ? picker(
            words.label,
            words.sub,
            next || (!!found && !nativeCapture) || !another ? thisCall : null,
          )
        : null}
      {state === "idle" ? linkUploaded : null}
      {state === "idle" && canEnableAutomatic ? (
        <Button variant="ghost" onClick={() => setAsking(true)}>
          Turn on automatic analysis
        </Button>
      ) : null}
      {state === "reading" ? (
        <p className={styles.hint}>Getting the recording from your phone…</p>
      ) : null}
      {file && (state === "ready" || state === "running") ? (
        <p className={styles.fileLine}>
          <strong>{file.name}</strong>
          <small>{sizeLabel(file.size)} · saved as your call</small>
        </p>
      ) : null}
      {state === "ready" ? (
        policy ? (
          <>
            <details className={styles.terms}>
              <summary>{policy.title}</summary>
              <p>{policy.description}</p>
            </details>
            <label className={styles.toggle}>
              <input
                type="checkbox"
                checked={agreed}
                onChange={(event) => setAgreed(event.target.checked)}
              />
              The customer knows this call is recorded, and I agree to these
              terms
            </label>
            <div className={styles.row}>
              <Button onClick={() => setState("idle")}>Choose another</Button>
              <Button variant="primary" onClick={run} disabled={!agreed}>
                Analyse the call
              </Button>
            </div>
          </>
        ) : (
          <p className={styles.hint}>Getting the recording terms…</p>
        )
      ) : null}
      {state === "running" ? (
        <>
          <ol className={styles.steps}>
            {UPLOAD_STEPS.map((item) => (
              <li
                key={item}
                data-state={
                  UPLOAD_STEPS.indexOf(item) < UPLOAD_STEPS.indexOf(step)
                    ? "done"
                    : item === step
                      ? "now"
                      : "later"
                }
              >
                {STEP_LABELS[item]}
              </li>
            ))}
          </ol>
          <p className={styles.hint}>
            {automatic ? (
              <>
                Analysing automatically ·{" "}
                <Link
                  className={styles.historyLink}
                  href={AUTO_ANALYSIS_SETTINGS_HREF}
                >
                  Turn off in Settings
                </Link>
              </>
            ) : (
              "Keep this open until the analysis starts."
            )}
          </p>
        </>
      ) : null}
      {state === "done" ? (
        <p className={styles.hint}>
          {automatic ? "Analysis started automatically." : "Analysis started."}{" "}
          The call&apos;s Report appears in a few minutes.{" "}
          {submission ? (
            <Link className={styles.historyLink} href={storyHref(submission)}>
              Open the call
            </Link>
          ) : null}
        </p>
      ) : null}
      {state === "error" ? (
        <>
          <p className={styles.error} role="alert">
            {error}
          </p>
          <div className={styles.row}>
            <Button onClick={() => setState("idle")}>Choose another</Button>
            {file && policy && agreed ? (
              <Button variant="primary" onClick={run}>
                Try again
              </Button>
            ) : null}
          </div>
        </>
      ) : null}
      <AutoAnalysisSheet
        open={asking}
        onSaved={(view) => {
          turnedOn.current = true;
          if (view.can_start) setCanEnableAutomatic(false);
          if (view.can_start && idleNow.current) void startOnItsOwn(view);
          // ...then a phone the 16 Nov terms change stopped turns back on (Android's Turn on words first),
          // so the next lead calls upload by themselves (SX-AUTOUPLOAD, 25 Nov 2026).
          if (view.state === "on") void resumeAfterAgreeing();
        }}
        onClose={() => {
          setAsking(false);
          if (!turnedOn.current) notNow();
          turnedOn.current = false;
        }}
      />
      {onNext && state !== "running" ? (
        <div className={styles.row}>
          <Button
            variant={state === "done" ? "primary" : "secondary"}
            onClick={onNext}
          >
            {state === "done" ? "Next lead" : "Skip, next lead"}
          </Button>
        </div>
      ) : null}
    </section>
  );
}

/* ---------- Edit details and notes ---------- */

const EDITABLE = [
  "name",
  "phone",
  "email",
  "company",
  "city",
  "language",
  "interest",
] as const;

type EditKey = (typeof EDITABLE)[number];

/** Which field a details row edits ("City" → city), if any. */
function editKeyOf(label: string): EditKey | null {
  const found = EDITABLE.find(
    (key) => FIELD_LABELS[key].toLowerCase() === label.trim().toLowerCase(),
  );
  return found ?? null;
}

const NOTE_MAX = 1000;

/** Words in a note, as a person counts them. */
export function wordCount(text: string): number {
  const words = text.trim();
  return words ? words.split(/\s+/).length : 0;
}

/**
 * The note composer (owner, #30, 26 Oct 2026: "the underline looks ugly…
 * micro-interactions… a word count and an animated counter"). The field grows
 * with what is typed (no resize grip); its foot counts words and characters,
 * each number easing in as it changes; the send button sits inside the field
 * and comes alive once there is text, with a press, a haptic and a "Saved"
 * check when the note is on the lead.
 */
export function NoteBox({
  leadId,
  onSaved,
}: {
  leadId: string;
  onSaved: (next: LeadDetail) => void;
}) {
  // A draft survives the app being closed (ph2-19, 1 Nov 2026: a 57-word note
  // was lost): kept on the phone until it is saved or cleared.
  const [note, setNoteState] = useState(() => readDraft(`note:${leadId}`));
  // The box as it is now: a save that ends later finds what was typed since.
  const latest = useRef(note);
  const setNote = (text: string) => {
    latest.current = text;
    setNoteState(text);
    keepDraft(`note:${leadId}`, text);
  };
  const [saving, setSaving] = useState(false);
  // A second tap before the next paint never adds the note twice (production 161).
  const busy = useRef(false);
  // Counts the notes saved here, so each "Saved" plays afresh.
  const [saved, setSaved] = useState(0);
  // The last one waits on this phone for the internet (sync/write-queue.ts).
  const [waits, setWaits] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const words = wordCount(note);
  const filled = note.trim().length > 0;

  // Grows with the note, up to about eight lines, then scrolls.
  useLayoutEffect(() => {
    const box = field.current;
    if (!box) return;
    box.style.height = "auto";
    box.style.height = `${Math.min(box.scrollHeight, 220)}px`;
  }, [note]);

  const save = async () => {
    if (!filled || saving || busy.current) return;
    busy.current = true;
    haptic("tap");
    setSaving(true);
    setError(null);
    try {
      onSaved(await addNote(leadId, note.trim()));
      setNote(wordsLeft(latest.current, note));
      setWaits(false);
      setSaved((count) => count + 1);
      haptic("success");
    } catch (reason) {
      if (reason instanceof LeadsError && reason.kept) {
        // Safe on this phone and sent by itself: the box is empty again, or the
        // same words would be there to save a second time.
        setNote(wordsLeft(latest.current, note));
        setWaits(true);
        setSaved((count) => count + 1);
        haptic("success");
        return;
      }
      haptic("error");
      setError(
        reason instanceof LeadsError ? reason.message : "Not saved. Try again.",
      );
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };

  return (
    <div className={styles.noteBox} data-filled={filled ? "" : undefined}>
      <textarea
        ref={field}
        id={`lead-note-${leadId}`}
        aria-label="Add a note"
        aria-describedby={`lead-note-count-${leadId}`}
        rows={2}
        value={note}
        maxLength={NOTE_MAX}
        placeholder="Type a note: what they said, what you agreed"
        onChange={(event) => setNote(event.target.value)}
        onKeyDown={(event) => {
          // Ctrl or ⌘ Enter adds it, as in a chat.
          if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            void save();
          }
        }}
      />
      <div className={styles.noteFoot}>
        <span
          id={`lead-note-count-${leadId}`}
          className={styles.noteCount}
          data-near={note.length > NOTE_MAX - 100 ? "" : undefined}
        >
          {filled ? (
            <>
              <span key={`w${words}`} className={styles.countPop}>
                {words}
              </span>{" "}
              {words === 1 ? "word" : "words"} ·{" "}
              <span key={`c${note.length}`} className={styles.countPop}>
                {note.length}
              </span>
              /{NOTE_MAX}
            </>
          ) : saved ? (
            <span key={saved} className={styles.noteSaved} role="status">
              <Check size={14} strokeWidth={2.5} aria-hidden="true" />
              {waits ? "Saved on this phone" : "Saved"}
            </span>
          ) : null}
        </span>
        <button
          type="button"
          className={styles.noteSend}
          aria-label={saving ? "Adding the note" : "Add note"}
          aria-busy={saving || undefined}
          disabled={saving || !filled}
          onClick={() => void save()}
          {...pressMark}
        >
          <ArrowUp size={18} strokeWidth={2.25} aria-hidden="true" />
        </button>
      </div>
      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** The lead's notes: a field to type into, the newest two, and all of them on
 *  Notes (owner, 25 Oct 2026: "a clear Notes section with a visible input"). */
function NotesSection({
  detail,
  me = null,
  onSaved,
  all = false,
}: {
  detail: LeadDetail;
  /** The viewer: their own notes say "You". */
  me?: string | null;
  onSaved: (next: LeadDetail) => void;
  /** In the lead's Notes sheet: every note, not the newest two. */
  all?: boolean;
}) {
  const notes = detail.events
    .filter((event) => event.kind === "note" && event.note)
    .slice(0, all ? undefined : 2);
  // "See all notes" (every lead's) closes it.
  return (
    <div className={styles.notesBlock}>
      {detail.can_edit ? (
        <NoteBox leadId={detail.lead.lead_id} onSaved={onSaved} />
      ) : null}
      {notes.length ? (
        <ul className={styles.noteList}>
          {notes.map((event, index) => (
            <li key={event.event_id ?? `${event.at}-${index}`}>
              <p>{event.note}</p>
              <small className={styles.noteBy}>
                {event.actor_name ? (
                  <PersonAvatar
                    personId={event.actor_person_id ?? null}
                    name={event.actor_name}
                    photoUrl={event.actor_photo_url}
                    size={20}
                  />
                ) : null}
                {[isOwn(event, me) ? "You" : event.actor_name, ago(event.at)]
                  .filter(Boolean)
                  .join(" · ")}
              </small>
            </li>
          ))}
        </ul>
      ) : detail.next_action_note ? (
        <ul className={styles.noteList}>
          <li>
            <p>{detail.next_action_note}</p>
            <small>With the next follow-up</small>
          </li>
        </ul>
      ) : (
        <p className={styles.hint}>No notes yet.</p>
      )}
      <Link
        className={`${styles.quietLink} ${styles.notesAll}`}
        href="/leads/notes"
        prefetch={false}
      >
        See all notes
        <ChevronRight size={16} aria-hidden="true" />
      </Link>
    </div>
  );
}

/** "tomorrow 10:00 AM" → "Tomorrow 10:00 AM", at the start of a line. */
/** A follow-up whose time has passed, in words: "2:00 pm", "yesterday
 *  6:00 pm", "31 Oct" (lead page P5); null when it is still to come. */
function lateFollowUp(at: string | null | undefined): string | null {
  if (!at || Date.parse(at) >= Date.now()) return null;
  return dueWords(at, new Date());
}

/** "Call Shrikant": the first word of the lead's name. */
const displayFirst = (name: string) => name.trim().split(/\s+/)[0] || name;

/** A label that may wrap at large text breaks where its words join
 *  ("Whats" "App"), never inside one ("WhatsAp" "p"); its words stay as
 *  written. */
function joinBreaks(label: string): ReactNode {
  const parts = label.split(/(?<=[a-z])(?=[A-Z])/);
  return parts.length < 2
    ? label
    : parts.map((part, index) => (
        <Fragment key={part}>
          {index ? <wbr /> : null}
          {part}
        </Fragment>
      ));
}

/** One of the lead's equal action boxes (owner, 25 Oct 2026: "on one grid,
 *  equal action boxes, nothing overflowing at any font size"). */
function ActionBox({
  kind,
  channel,
  label,
  name = label,
  icon,
  onClick,
  href,
  disabled = false,
  why,
  fix,
  round = false,
}: {
  /** The row of four (lead page P5): a 48 dp neutral circle, its word under it. */
  round?: boolean;
  /** The kind's colour: messages violet, notes amber, tasks blue, moves slate. */
  kind: "message" | "note" | "task" | "stage";
  channel: string;
  label: string;
  /** What a screen reader says, when it says more than the label. */
  name?: string;
  icon: ReactNode;
  onClick?: () => void;
  href?: string;
  disabled?: boolean;
  /** Why a box can't work now; it stays in its place, greyed, and a tap on it
   *  says so (competitor teardown 10, 2 Nov 2026: a disabled button said
   *  nothing on a phone), with what fixes it when something does. */
  why?: string;
  fix?: { label: string; run: () => void };
}) {
  const inside = round ? (
    <>
      <span className={page.actCircle}>{icon}</span>
      <span className={page.actWord}>{joinBreaks(label)}</span>
    </>
  ) : (
    <>
      {icon}
      <span className={styles.actionLabel}>{label}</span>
    </>
  );
  const look = round ? page.act : styles.actionBox;
  return href && !disabled ? (
    // A page of the app opens in place.
    <Link
      prefetch={false}
      className={look}
      data-kind={kind}
      data-channel={channel}
      href={href}
      aria-label={name}
    >
      {inside}
    </Link>
  ) : (
    <button
      type="button"
      className={look}
      data-kind={kind}
      data-channel={channel}
      aria-label={disabled && why ? why : name}
      aria-disabled={disabled || undefined}
      onClick={
        disabled
          ? () => {
              if (!why) return;
              notify({
                id: `why-${channel}`,
                tone: "info",
                title: why,
                ...(fix ? { action: fix } : {}),
              });
            }
          : onClick
      }
    >
      {inside}
    </button>
  );
}

/* ---------- Lead card ---------- */

export function LeadCard({
  detail,
  me,
  onChanged,
  outcome,
  phoneCall = null,
  intent = null,
  shownRevision = null,
  afterCall = null,
  focusAt = null,
  primarySlot = null,
  hidePrimary = false,
  onSkip,
  round = null,
  stages = null,
  menuSlot = null,
  onDelete,
  things = null,
  onThings,
  agreed,
  onTakenBack,
}: {
  /** What the last call agreed and nobody answered: one line opens it. */
  things?: OpenThings | null;
  onThings?: (things: OpenThings) => void;
  /** What the lead's calls left open, for the tasks that added themselves. */
  agreed?: readonly Commitment[];
  onTakenBack?: () => void;
  /** The organisation's stages in path order, for the step strip (P5). */
  stages?: readonly StageView[] | null;
  /** The page bar's end, where ⋯ goes (P5). */
  menuSlot?: HTMLElement | null;
  /** Owners and admins: Delete lead, from ⋯. */
  onDelete?: () => void;
  detail: LeadDetail;
  me: Me | null;
  onChanged: (next: LeadDetail) => void;
  outcome: ReactNode;
  /** The phone app's last call to this lead, once it has ended. */
  phoneCall?: NativeCall | null;
  /** Opened by a swipe, a hold or an alert's Call button: do it straight away. */
  intent?: LeadIntent | null;
  /** The version of the lead that the Call button showed (LeadShown). */
  shownRevision?: number | null;
  /**
   * Back from a call, one step at a time (owner's phone test, 19 Oct): first
   * "How did the call go?" alone, then the recording to analyse. In Start
   * calling the recording step ends with the next lead.
   */
  afterCall?: { step: "outcome" | "recording"; onNext?: () => void } | null;
  /** Opened from My work: the history line made at this time. */
  focusAt?: string | null;
  primarySlot?: HTMLElement | null;
  hidePrimary?: boolean;
  /** In a calling round: go on to the next lead without calling this one. */
  onSkip?: () => void;
  /** Where the round is ("12 of 900") and its Pause (competitor teardown 2). */
  round?: RoundPlace | null;
}) {
  const calm = useDesktopUi();
  const canHere = useCanHere();
  const { lead } = detail;
  const setup = useContext(MessageSetup);
  const companyApp = useCompanyApp();
  const limited = !!useCompanyArea();
  const waitingRecording = usePendingRecording(lead.lead_id);
  const [permits, setPermits] = useState(false);
  const [calling, setCalling] = useState(false);
  // Remind: a task on this lead (work-memory engine).
  const [reminding, setReminding] = useState(false);
  // Add task with this customer chosen, and Ask Dipak about them (items 84, 97).
  const [tasking, setTasking] = useState(false);
  const [asking, setAsking] = useState(false);
  // The actions beyond the row of four (lead page P5): an item closes More,
  // then opens its own sheet, so sheets never stack.
  const [more, setMore] = useState(false);
  // Give to a colleague, from More (a seller, when the workspace allows it).
  const [giving, setGiving] = useState(false);
  // The lead's touches (v1.95 outreach log), from the counter or the history.
  const [touching, setTouching] = useState(false);
  // An email past the limits, a manager's "Send anyway" first.
  const [emailHold, setEmailHold] = useState<OutreachGuard | null>(null);
  const sendEmail = () => {
    if (!detail.email) return;
    window.location.href = `mailto:${detail.email}`;
    // Every message is tracked: the email opened in the mail app is a touch.
    void logTouch(lead.lead_id, {
      channel: "email",
      via: "app_link",
      content_kind: "text",
    }).then(
      () => void readLead(lead.lead_id).then(onChanged, () => undefined),
      (problem: unknown) =>
        heldByLimits(problem)
          ? notify({
              id: "why-email",
              tone: "info",
              title: (problem as Error).message,
            })
          : undefined,
    );
  };
  // More has closed by now and the limits are read first: the tap says so when
  // that takes a moment, and a second one waits for the first (24 Dec 2026).
  const emailing = useRef(false);
  const emailLead = async () => {
    if (emailing.current) return;
    emailing.current = true;
    const slow = window.setTimeout(
      () =>
        notify({
          id: "email-opening",
          tone: "info",
          title: "Opening your mail",
          timeout: 20_000,
        }),
      300,
    );
    let guard: OutreachGuard | null = null;
    try {
      guard = await readOutreach(lead.lead_id, "email");
    } catch {
      guard = null;
    }
    emailing.current = false;
    window.clearTimeout(slow);
    dismissNotice("email-opening");
    if (guard && isHeld(guard)) {
      if (canPass(guard, detail.can_assign)) {
        setEmailHold(guard);
        return;
      }
      notify({
        id: "why-email",
        tone: "info",
        title: "Held by the outreach limits",
        message: whyWords(guard) ?? undefined,
      });
      return;
    }
    sendEmail();
  };
  // Give sits in the row when there is someone to give it to (give-lead.tsx).
  const canGive =
    !detail.can_assign &&
    !!detail.can_give &&
    detail.reps.some((rep) => rep.person_id !== lead.owner_person_id);
  const [menuOpen, setMenuOpen] = useState(false);
  const afterMore = (run: () => void) => {
    setMore(false);
    setMenuOpen(false);
    window.requestAnimationFrame(run);
  };
  // A step tapped on the stage strip: the stage sheet opens on it.
  const [stageTarget, setStageTarget] = useState<string | null>(null);
  // Moved, and the lead didn't come back: its new stage at once, here and in
  // the lists; the rest as soon as it is read.
  const movedUnread = (made: Moved) => {
    onChanged({ ...detail, lead: leadAfterMove(lead, made) });
    notifyLeadEvidenceChanged(lead.lead_id);
  };
  const [messaging, setMessaging] = useState<{
    round: number;
    preset: string | null;
    channel: "whatsapp" | "sms";
  } | null>(null);
  const openMessage = (
    preset: string | null = null,
    channel: "whatsapp" | "sms" = "whatsapp",
  ) =>
    setMessaging((current) => ({
      round: (current?.round ?? 0) + 1,
      preset,
      channel,
    }));
  const target: MessageTarget | null = detail.phone
    ? {
        leadId: lead.lead_id,
        name: lead.name,
        phone: detail.phone,
        interest: lead.interest,
      }
    : null;

  // Call access is checked once per sheet, and again after a call that failed
  // (builder, 24 Oct 2026: a tap took about a second before the dialler opened).
  const callAccess = useRef<boolean | null>(null);
  // Calls from the company number (owner, 27 Oct 2026): a lead who asked to be
  // contacted is called through it, and the call lands on the lead by itself.
  const company = useCompanyCall(
    lead.lead_id,
    Boolean(!limited && detail.phone && detail.can_edit),
    () => void readLead(lead.lead_id).then(onChanged, () => undefined),
  );
  // Inside the phone app the call is placed and followed by the app.
  // Each step of the hand-off is counted (phone-call-steps.ts, 27 Oct 2026).
  const callFromApp = async (askFirst: boolean) => {
    if (!detail.phone) return;
    setCalling(true);
    const began = performance.now();
    try {
      if (askFirst) callAccess.current = await askCallAccess();
      else if (callAccess.current !== true) {
        const status = await phoneStatus();
        callStep("status", { ms: performance.now() - began });
        if (!limited && status && !status.callAccess) {
          callAccess.current = false;
          setPermits(true);
          callStep("permits");
          return;
        }
        callAccess.current = status ? true : null;
      }
      setPermits(false);
      const sent = performance.now();
      await startPhoneCall({
        leadId: lead.lead_id,
        number: detail.phone,
        name: lead.name,
      });
      callStep("bridge_ok", { ms: performance.now() - sent });
      rememberAppCall(lead.lead_id);
    } catch (error) {
      callStep("bridge_error", {
        ms: performance.now() - began,
        why:
          error instanceof Error && error.message === "phone_timeout"
            ? "timeout"
            : "error",
      });
      callAccess.current = null;
      setPermits(false);
      rememberCall(lead.lead_id);
      callStep("fallback_tel", { mode: "browser" });
      window.location.href = `tel:${dialPhone(detail.phone)}`;
    } finally {
      setCalling(false);
    }
  };
  // The iPhone app hands the number over itself, so it can say when the call
  // ended; if it can't, the link does it as before.
  const callFromIPhone = async () => {
    const number = dialPhone(detail.phone);
    if (await placeIPhoneCall(lead.lead_id, number)) return;
    rememberCall(lead.lead_id);
    window.location.href = `tel:${number}`;
  };
  const placeCall = () => {
    if (!detail.phone) return;
    if (company.ready) {
      rememberCall(lead.lead_id);
      void company.start();
      return;
    }
    if (inPhoneApp()) void callFromApp(false);
    else if (hasIPhoneTools()) void callFromIPhone();
    else {
      rememberCall(lead.lead_id);
      window.location.href = `tel:${dialPhone(detail.phone)}`;
    }
  };
  // A press on Call or the number (first-tap.ts): the app places it, a
  // browser follows the link. A touch acts as the finger lifts, so a tap
  // while the sheet still glides calls too (27 Oct 2026); a browser touch
  // dials itself, since its click may never come.
  const callHere = (event: FirstTapEvent<HTMLAnchorElement>) => {
    if (company.ready) {
      event.preventDefault();
      rememberCall(lead.lead_id);
      void company.start();
      return;
    }
    if (inPhoneApp()) {
      event.preventDefault();
      void callFromApp(false);
      return;
    }
    if (hasIPhoneTools()) {
      event.preventDefault();
      void callFromIPhone();
      return;
    }
    rememberCall(lead.lead_id);
    if (event.type !== "click")
      window.location.href = `tel:${dialPhone(detail.phone)}`;
  };
  // Once per opening: the intent came with this lead.
  const acted = useRef(false);
  const act = useRef<() => void>(() => undefined);
  useEffect(() => {
    act.current = () => {
      if (intent === "call") placeCall();
      // One-tap Email on a card (owner, 24 Oct 2026): the phone's mail app.
      else if (intent === "email" && detail.email)
        window.location.href = `mailto:${detail.email}`;
      else openMessage(null);
    };
  });
  useEffect(() => {
    // "log" only opens the call's outcome; nothing to place or write.
    // "number" opens the box for one, below.
    if (!intent || intent === "log" || intent === "number" || acted.current)
      return;
    if (intent === "email" ? !detail.email : !detail.phone || !detail.can_edit)
      return;
    acted.current = true;
    // Called or changed since its Call button was drawn, or its answer still
    // waits on this phone: the seller sees the lead first, and Call is there.
    if (
      intent === "call" &&
      shownRevision !== null &&
      (lead.revision > shownRevision || answerWaits(lead.lead_id))
    )
      return;
    act.current();
  }, [
    intent,
    detail.phone,
    detail.email,
    detail.can_edit,
    shownRevision,
    lead.revision,
    lead.lead_id,
  ]);
  // Details are edited a row at a time, in place (owner, live bench, 12 Dec
  // 2026: "the layout must not change; write right there"): the row's value
  // becomes its field, its pencil a tick and a cross.
  const [editKey, setEditKey] = useState<EditKey | null>(null);
  const [draft, setDraft] = useState("");
  const [savingRow, setSavingRow] = useState(false);
  const [rowError, setRowError] = useState<string | null>(null);
  const editing = editKey !== null;
  const detailsPanel = useRef<HTMLElement>(null);
  const valueOf = (key: EditKey): string =>
    key === "name"
      ? lead.name
      : key === "phone"
        ? (detail.phone ?? "")
        : key === "email"
          ? (detail.email ?? "")
          : (detail.lead[key] ?? "");
  // The page's folded groups (23 Dec 2026): the conversation is open, the
  // rest waits for a tap on a phone; a computer has the room for the details.
  const [folds, setFolds] = useState(() => ({
    talk: true,
    details: !!window.matchMedia?.("(min-width: 900px)").matches,
    answers: false,
    people: false,
  }));
  const fold = (key: keyof typeof folds) => ({
    open: folds[key],
    onToggle: (open: boolean) =>
      setFolds((shown) => ({ ...shown, [key]: open })),
  });
  const [pathOpen, setPathOpen] = useState(false);
  const startEdit = (key: EditKey) => {
    haptic("tap");
    flushSync(() => {
      setFolds((shown) => ({ ...shown, details: true }));
      setEditKey(key);
      setDraft(valueOf(key));
      setRowError(null);
    });
    const field = detailsPanel.current?.querySelector<HTMLInputElement>(
      `[data-edit-key="${key}"] input`,
    );
    field?.focus({ preventScroll: true });
    field?.select();
    field?.scrollIntoView?.({ block: "center", behavior: "smooth" });
  };
  // Home asked for the number this lead does not have yet: the box for it is
  // open, once, after the sheet has drawn.
  useEffect(() => {
    if (intent !== "number" || acted.current) return;
    if (detail.phone || !detail.can_edit) return;
    acted.current = true;
    window.setTimeout(() => startEdit("phone"), 0);
  });
  const [savedKey, setSavedKey] = useState<EditKey | null>(null);
  useEffect(() => {
    if (!savedKey) return;
    const timer = window.setTimeout(() => setSavedKey(null), 1400);
    return () => window.clearTimeout(timer);
  }, [savedKey]);
  const saveRow = async () => {
    if (!editKey || savingRow) return;
    const next = draft.trim();
    if (next === valueOf(editKey).trim()) {
      setEditKey(null);
      return;
    }
    setSavingRow(true);
    setRowError(null);
    try {
      const saved = await editLead(detail.lead, { [editKey]: next });
      setSavedKey(editKey);
      setEditKey(null);
      onChanged(saved);
      cheer();
    } catch (reason) {
      haptic("error");
      setRowError(
        reason instanceof LeadsError ? reason.message : "Not saved. Try again.",
      );
    } finally {
      setSavingRow(false);
    }
  };
  const editDetails = () => startEdit(detail.phone ? "email" : "phone");
  const numberFix = detail.can_edit
    ? { label: "Add a number", run: editDetails }
    : undefined;
  const [testing, setTesting] = useState(false);
  // Reassign: its own sheet (owner, #33, 26 Oct 2026).
  const [picking, setPicking] = useState(false);
  // Lead OS: the stage chip opens the stage sheet (only the moves allowed).
  const [staging, setStaging] = useState(false);
  // Notes in a sheet (lead page P5): the Note action and the latest note open it.
  const [noting, setNoting] = useState(false);
  // The price that came up (price-line.tsx), corrected or added in a sheet.
  const [pricing, setPricing] = useState(false);
  // The Call bar steps aside while a form or sheet is open over the lead (phone QA,
  // 1 Nov 2026, ph2-32: Cancel in Edit sat under it, and a tap dialled).
  const formOpen =
    editing ||
    noting ||
    pricing ||
    reminding ||
    tasking ||
    asking ||
    picking ||
    staging ||
    testing ||
    more ||
    menuOpen ||
    messaging !== null;
  // The call's recording: near the top while there is one to act on now
  // (back from a call, or the phone found or is still finding it), else
  // under the call history, so an idle "Add the recording" doesn't sit
  // between the actions and the brief on every lead with calls.
  const recordingNow =
    afterCall?.step === "recording" ||
    phoneCall !== null ||
    company.found !== null ||
    waitingRecording.item !== null;
  const pending = waitingRecording.item;
  const pendingForRecording =
    !phoneCall ||
    (!phoneCall.recording &&
      phoneCall.appCallId &&
      pending &&
      detail.events.some(
        (event) =>
          event.kind === "call" &&
          event.event_id === pending.eventId &&
          event.app_call_id === phoneCall.appCallId,
      ))
      ? pending
      : null;
  const recording =
    !companyApp &&
    detail.can_edit &&
    detail.call_mode === "phone" &&
    me &&
    afterCall?.step !== "outcome" &&
    (lead.calls > 0 ||
      detail.events.some((event) => event.kind === "call") ||
      phoneCall ||
      company.found) ? (
      <RecordingUpload
        detail={detail}
        onDone={onChanged}
        found={
          company.found ??
          phoneCall?.recording ??
          pendingForRecording?.recording ??
          null
        }
        readFound={company.found ? company.readRecording : undefined}
        waiting={phoneCall ? !phoneCall.final : false}
        next={afterCall?.step === "recording"}
        onNext={afterCall?.onNext}
        callEventId={
          company.found
            ? (company.call?.eventId ?? null)
            : (pendingForRecording?.eventId ?? null)
        }
        appCall={
          !company.found &&
          !pendingForRecording &&
          phoneCall &&
          phoneCall.startedMs > 0
            ? {
                app_call_id: phoneCall.appCallId,
                started_at: new Date(phoneCall.startedMs).toISOString(),
              }
            : undefined
        }
        hidden={waitingRecording.hidden}
        onAttached={
          company.found
            ? company.dismiss
            : pendingForRecording
              ? waitingRecording.done
              : undefined
        }
      />
    ) : null;
  const canMove = detail.can_edit && (detail.moves?.length ?? 0) > 0;
  const wonWorth =
    detail.lead.stage === "won" && detail.won_amount
      ? inr(detail.won_amount)
      : null;
  // The lead's chats, read once for the timeline and the chat sections.
  const conversations = useLeadConversations(lead.lead_id, !limited);
  const chats = chatDays(lead.lead_id, conversations.wa, conversations.social);
  const rows: { label: string; value: ReactNode }[] = [
    ...(detail.phone
      ? [
          {
            label: "Phone",
            value: (
              // The number calls through the app too: a call from the dialler
              // is never seen (builder, 24 Oct 2026).
              <CallLink phone={detail.phone} onCall={callHere}>
                {displayPhone(detail.phone)}
              </CallLink>
            ),
          },
        ]
      : []),
    ...(detail.email
      ? [
          {
            label: "Email",
            value: (
              // A long address breaks after its @, not inside "example".
              <a href={`mailto:${detail.email}`}>
                {detail.email.slice(0, detail.email.indexOf("@") + 1)}
                <wbr />
                {detail.email.slice(detail.email.indexOf("@") + 1)}
              </a>
            ),
          },
        ]
      : []),
    ...detail.fields
      .filter(
        (field) => !["phone", "email"].includes(field.label.toLowerCase()),
      )
      .map((field) => ({ label: field.label, value: field.value })),
  ];
  // The rows with what each edits; a field being added shows as a row too.
  const keyed = [
    {
      key: "name" as EditKey | null,
      label: FIELD_LABELS.name,
      value: lead.name as ReactNode,
    },
    ...rows.map((row) => ({ key: editKeyOf(row.label), ...row })),
  ];
  const missing = EDITABLE.filter(
    (key) => !valueOf(key).trim() && key !== editKey,
  );
  const canPrice =
    !!detail.takes_price && !detail.price && detail.lead.stage !== "won";
  const shownRows =
    editKey && !keyed.some((row) => row.key === editKey)
      ? [...keyed, { key: editKey, label: FIELD_LABELS[editKey], value: "" }]
      : keyed;
  const fromForm = FORM_SOURCES.has(lead.source)
    ? lead.source === "meta"
      ? "Meta form"
      : "lead form"
    : null;
  // The form's warning only on a value the form gave and nobody has changed
  // since; an empty field is new information (owner, live bench, 12 Dec 2026).
  const formGave = (key: EditKey) =>
    Boolean(fromForm) &&
    valueOf(key).trim() !== "" &&
    !detail.events.some(
      (event) => event.kind === "edited" && (event.changed ?? []).includes(key),
    );
  // A lead typed in by hand has no form: its answers are the details above.
  // A lead that began as a chat has no form either: never Meta's raw ids.
  const origin = chatOrigin(lead);
  // The form's answers without what the details above already say (owner,
  // 31 Oct 2026: City, Language and Interested in showed twice).
  const said = new Set(
    [lead.name, detail.email, ...detail.fields.map((field) => field.value)]
      .filter(Boolean)
      .map((value) => String(value).trim().toLowerCase()),
  );
  const phoneDigits = (detail.phone ?? "").replace(/\D/g, "").slice(-10);
  const answers = (
    !FORM_SOURCES.has(lead.source)
      ? []
      : origin
        ? chatFacts(detail.source_fields)
        : detail.source_fields
  ).filter((field) => {
    const value = String(field.value).trim();
    if (said.has(value.toLowerCase())) return false;
    return !phoneDigits || value.replace(/\D/g, "").slice(-10) !== phoneDigits;
  });

  // The one Call (lead page P5, spec §3): Home's Call lens, "Call Shrikant";
  // a closed lead's reads "Call again" in outline; with no number, "Add a
  // phone number" in the same place, never a bar over the page (#178).
  const callAction = detail.phone ? (
    <CallLink
      className={
        ["won", "lost", "junk"].includes(lead.stage)
          ? page.callOutline
          : `${lens.capsule} ${page.callBand}`
      }
      phone={detail.phone}
      aria-busy={calling || company.busy || undefined}
      aria-label={`Call ${lead.name}${company.ready ? " from the company number" : ""}`}
      onCall={callHere}
    >
      <PhoneCall
        className={lens.glyph}
        size={20}
        strokeWidth={2}
        aria-hidden="true"
      />
      <span className={page.callWords}>
        <span>
          {calling || company.busy
            ? "Calling…"
            : ["won", "lost", "junk"].includes(lead.stage)
              ? "Call again"
              : `Call ${displayFirst(lead.name)}`}
        </span>
        {/* The number as the dialer gets it (Leads part 06). */}
        <span className={page.callNumber}>{displayPhone(detail.phone)}</span>
      </span>
    </CallLink>
  ) : detail.can_edit ? (
    <button
      type="button"
      className={page.callOutline}
      data-empty=""
      onClick={editDetails}
    >
      <Phone size={20} aria-hidden="true" />
      Add a number
    </button>
  ) : (
    <p className={styles.hint}>No phone number on this lead.</p>
  );
  // A calling round (Call Next, Start Cold Calling) shows the card first: Call
  // dials, Skip goes on to the next lead and saves nothing (ph2-13, 1 Nov 2026).
  const primaryAction = onSkip ? (
    <div className={styles.roundBox}>
      {round ? (
        <p className={styles.roundWhere}>
          <span>
            {round.of ? `${round.at} of ${round.of}` : `Lead ${round.at}`}
            {round.skipped ? ` · ${round.skipped} skipped` : ""}
          </span>
          <button
            type="button"
            className={styles.roundPause}
            onClick={round.onPause}
          >
            Pause
          </button>
        </p>
      ) : null}
      <div className={styles.roundActions}>
        {callAction}
        {/* Skip sends the lead to the end of the round (competitor teardown 2). */}
        <button type="button" className={styles.skipButton} onClick={onSkip}>
          Skip
        </button>
      </div>
    </div>
  ) : (
    callAction
  );

  // Lead page P5 (the owner's pick, 8 Nov 2026; spec §3): "City · Source ·
  // Side" under the name, then the follow-up a tap from its picker, late said
  // in words; then the stage as a step strip, or its chip when closed.
  const closed = ["won", "lost", "junk"].includes(lead.stage);
  // A Meta lead says when Meta made it, at the top (Shivam's review, 17 Nov
  // 2026: "Meta ad · 16 Nov, 10:42"); the time it reached Sales X-Ray stays in
  // the Timeline for owners and managers.
  // Every other source says it too, "Came in 9 Dec, 2:31 pm" (Bipin, 9 Dec 2026).
  const metaTime =
    sourceKind(lead) === "meta"
      ? `Meta ad · ${metaWhen(arrivedAt(lead))}`
      : cameInWords(lead);
  const facts = [
    lead.city,
    // The source's kind; the page they came from is the brief's (Leads part 06).
    sourceKind(lead) === "meta" ? null : headerSource(lead),
    lead.side === "cold" ? "Cold" : "Inbound",
  ]
    .filter(Boolean)
    .join(" · ");
  const lateWhen = lateFollowUp(lead.next_action_at);
  const lateNow = lateWhen !== null;
  // The pencil sits right after the date, on its line when the words wrap.
  const pencil = detail.can_edit ? (
    <Pencil size={16} aria-hidden="true" className={page.followEdit} />
  ) : null;
  const followWords = lateWhen ? (
    // "Late · yesterday 7:36 pm": short enough for one line (v1.93; "was due"
    // wrapped it at 390 px). The red and the word say it is late.
    <span>
      <span className={page.lateWord}>
        Late<span className={page.followDot}> ·</span>
      </span>{" "}
      <span className={page.followWhen}>
        {lateWhen}
        {pencil}
      </span>
    </span>
  ) : (
    <span>
      <span className={page.followWord}>
        {lead.next_action_at ? "Follow-up" : "Next follow-up"}
        <span className={page.followDot}> ·</span>
      </span>{" "}
      <span className={page.followWhen}>
        {lead.next_action_at
          ? upperFirst(when(lead.next_action_at))
          : "Not set"}
        {pencil}
      </span>
    </span>
  );
  // What was promised, under when.
  const promised = detail.next_action_note
    ? onLeadPage(detail.next_action_note, lead.name)
    : null;
  const followNote =
    lead.next_action_at && promised ? (
      <span className={now.promised}>{promised}</span>
    ) : null;
  const followLine = closed ? null : detail.can_edit ? (
    <button
      type="button"
      className={page.follow}
      data-late={lateNow || undefined}
      data-unset={lead.next_action_at ? undefined : ""}
      aria-haspopup="dialog"
      onClick={() => setReminding(true)}
    >
      <CalendarClock size={16} aria-hidden="true" />
      {followWords}
      {/* With no day yet a phone asks for one. */}
      {lead.next_action_at ? null : (
        <span className={page.followAsk}>Set a follow-up</span>
      )}
      {followNote}
    </button>
  ) : lead.next_action_at ? (
    <p className={page.follow} data-late={lateNow || undefined}>
      <CalendarClock size={16} aria-hidden="true" />
      {followWords}
      {followNote}
    </p>
  ) : null;
  const side = lead.side === "cold" ? "cold" : "inbound";
  const currentStep =
    (lead.step && (stages ?? []).some((stage) => stage.key === lead.step)
      ? lead.step
      : (stages ?? []).find(
          (stage) => stage.kind === lead.stage && !stage.archived,
        )?.key) ?? null;
  const steps = mainPath(stages, side, currentStep);
  const movable = new Set(
    canMove ? (detail.moves ?? []).map((move) => move.step) : [],
  );
  const stageChip = (
    <span
      className={styles.stageChip}
      style={
        {
          "--stage": stageDot({ kind: lead.stage as Kind }),
        } as CSSProperties
      }
    >
      {lead.stage_label}
      {wonWorth ? ` · ${wonWorth}` : ""}
    </span>
  );
  // The lead's stage first, a tap from changing it (Shivam's review, 17 Nov
  // 2026: "everyone must see this is the lead's stage at once"; it was in
  // More). Change opens the stages, Lost and Junk with their reasons among
  // them; a step on the strip under it still moves there in one tap.
  const stageTop = (
    <div className={page.stageTop}>
      <span className={page.stageNow}>
        <StageGlyph kind={lead.stage as Kind} size={26} />
        <small>Stage</small>
        <strong>
          {lead.stage_label}
          {wonWorth ? ` · ${wonWorth}` : ""}
        </strong>
      </span>
      {canMove ? (
        <button
          type="button"
          className={page.stageChange}
          aria-haspopup="dialog"
          aria-label={`Change stage: ${lead.stage_label}`}
          onClick={() => setStaging(true)}
        >
          Change
          <ChevronDown size={16} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
  const stageBlock = closed ? (
    stageTop
  ) : currentStep && steps.some((step) => step.key === currentStep) ? (
    <>
      {stageTop}
      <StageTrack
        steps={steps}
        current={currentStep}
        open={pathOpen}
        onToggle={() => setPathOpen((open) => !open)}
      />
      <div className={now.path} data-open={pathOpen ? "" : undefined}>
        {/* Opened, it is laid out anew: the current step comes into view. */}
        <StageStepper
          key={pathOpen ? "open" : "shut"}
          steps={steps}
          current={currentStep}
          movable={movable}
          onPick={(key) => {
            setStageTarget(key);
            setStaging(true);
          }}
        />
      </div>
    </>
  ) : canMove ? (
    // No path to draw (the stages not read yet, or a stage beside it): the
    // stage's chip, which opens the stages.
    <button
      type="button"
      className={styles.stageRow}
      aria-haspopup="dialog"
      aria-label={`Stage: ${lead.stage_label}${wonWorth ? `, ${wonWorth}` : ""}. Move this lead`}
      onClick={() => setStaging(true)}
    >
      <small>Stage</small>
      {stageChip}
      <ChevronDown size={16} aria-hidden="true" />
    </button>
  ) : (
    <span className={styles.stageRow}>
      <small>Stage</small>
      {stageChip}
    </span>
  );
  const firstName = displayFirst(lead.name);
  const noPhoneFix = () => afterMore(editDetails);
  const lostMove = (detail.moves ?? []).find(
    (move) => move.group === "lost" || move.group === "junk",
  );
  // The honest count over the history: "Called 3 times, talked once".
  const tries =
    storyLines(detail)
      .find((line) => /^(Called|Tried|Not called)/.test(line))
      ?.replace(/\.$/, "") ?? null;
  const latestNote =
    detail.events.find((event) => event.kind === "note" && event.note) ?? null;
  // A note the conversation shows already is not told twice; its row then
  // only opens Notes.
  const noteTold =
    !!latestNote && detail.events.slice(0, 3).includes(latestNote);
  const isMine = !!me && lead.owner_person_id === me.person_id;
  const lastGiven = detail.events.find(
    (event) => event.kind === "reassigned" || event.kind === "assigned",
  );
  const [contact, lastTouch] = contactLine(detail);
  // How the last call ended, and what the seller wrote of it.
  const lastCall = lastCallOf(detail.events);
  // Where the server keeps no contact counter, the last call is told all the
  // same.
  const [contactShown, contactBy] =
    contact || !lastCall
      ? [contact, lastTouch]
      : contactLine({
          ...detail,
          outreach: { channel: "call", verdict: "ok", reasons: [], words: "" },
        });
  const howItWent = lastCall
    ? [contactBy === "call" ? null : "Last call", lastCall.title, lastCall.said]
        .filter(Boolean)
        .join(" · ")
    : null;
  const wants = wantsOf(
    lead.interest,
    answers.map((field) => ({
      label: field.label,
      value: lead.source === "meta" ? formAnswer(field.value) : field.value,
    })),
  );
  const tagsLine = (
    <LeadTagsLine
      key={`${lead.lead_id}:${(lead.tags ?? []).map((tag) => tag.tag_id).join()}`}
      leadId={lead.lead_id}
      tags={lead.tags}
      canEdit={detail.can_edit}
      onChanged={() =>
        void readLead(lead.lead_id).then(onChanged, () => undefined)
      }
    />
  );
  // One call that "Last call today, 2:19 pm" tells is not told again by the
  // chip above it ("Called (1x)"); more than one, the chip counts them.
  const callTold =
    lastTouch === "call" && lead.calls === 1 && !!lead.connected_calls;
  const toRecording = () =>
    document
      .querySelector<HTMLElement>('[aria-label="Call recording"]')
      ?.scrollIntoView?.({ block: "center", behavior: "smooth" });
  // With no call to answer, the question is "Called from another phone? Log
  // a call": it waits under the brief, the first screen being the lead's.
  const idleLog = isValidElement(outcome) && outcome.type === LogThis;
  const logThis = idleLog
    ? (outcome.props as Parameters<typeof LogThis>[0])
    : null;
  const logCall = logThis?.onOpen ?? null;
  // The dock says what it holds, so its phone layout needs no :has() (Dipak's
  // Xiaomi, 18 Dec 2026: the Call pill still took three lines): "log" with
  // Log a call beside Call, "round" with Log a call in a calling round.
  const dockHolds =
    hidePrimary || formOpen || !idleLog ? null : onSkip ? "round" : "log";
  useLayoutEffect(() => {
    if (!primarySlot) return;
    if (dockHolds) primarySlot.setAttribute("data-dock-holds", dockHolds);
    else primarySlot.removeAttribute("data-dock-holds");
    return () => primarySlot.removeAttribute("data-dock-holds");
  }, [primarySlot, dockHolds]);
  const question =
    detail.can_edit && afterCall?.step !== "recording" ? (
      <OpenMessage.Provider value={target ? openMessage : null}>
        {outcome}
      </OpenMessage.Provider>
    ) : null;

  // This version opens no report: what was said comes from the notes.
  const withoutReports = useMemo(
    () => ({
      ...detail,
      events: detail.events.map((event) =>
        event.submission_id ? { ...event, submission_id: null } : event,
      ),
    }),
    [detail],
  );

  if (limited)
    return (
      <div {...one(`${styles.card} ${page.stack}`)}>
        <section className={page.head} aria-label={lead.name} data-lead-head="">
          <h2 className={page.name}>{lead.name}</h2>
          {lead.company && <p>{lead.company}</p>}
          {tries && <p>{tries}</p>}
          {stageTop}
          {followLine}
        </section>
        {canMove && (
          <StageSheet
            open={staging}
            lead={lead}
            moves={detail.moves ?? []}
            initial={stageTarget}
            onClose={() => setStaging(false)}
            onMoved={(next, made) => {
              if (next) onChanged(next);
              else if (made) movedUnread(made);
            }}
          />
        )}
        {reminding && (
          <RemindSheet
            open
            leadId={lead.lead_id}
            leadName={lead.name}
            hours={detail.work_hours ?? null}
            onClose={() => setReminding(false)}
            onSaved={() => {
              setReminding(false);
              void readLead(lead.lead_id).then(onChanged, () => undefined);
            }}
          />
        )}
        {editKey === "phone" && (
          <form
            ref={(form) => {
              detailsPanel.current = form;
            }}
            onSubmit={(e) => {
              e.preventDefault();
              void saveRow();
            }}
          >
            <label data-edit-key="phone">
              Phone number
              <input
                type="tel"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                required
              />
            </label>
            {rowError && <p role="alert">{rowError}</p>}
            <Button type="submit" disabled={savingRow}>
              Save number
            </Button>
            <Button type="button" onClick={() => setEditKey(null)}>
              Cancel
            </Button>
          </form>
        )}
        {!hidePrimary &&
          !formOpen &&
          (primarySlot
            ? createPortal(primaryAction, primarySlot)
            : primaryAction)}
        {detail.can_edit && outcome}
        <LeadBrief detail={withoutReports} onChanged={onChanged} headSays />
        {detail.can_edit && (
          <Button onClick={() => setNoting(true)}>Add a note</Button>
        )}
        {noting && (
          <Picker open onClose={() => setNoting(false)} title="Notes">
            <NotesSection
              detail={detail}
              me={me?.person_id}
              onSaved={onChanged}
              all
            />
          </Picker>
        )}
        <History
          events={detail.events
            .filter((e) => e.kind === "call" || e.kind === "note")
            .map((e) => ({ ...e, submission_id: null }))}
          me={me?.person_id}
          leadId={lead.lead_id}
          focusAt={focusAt}
          shown={5}
        />
      </div>
    );
  return (
    <div {...one(`${styles.card} ${page.stack}`)}>
      <MergedInto detail={detail} />
      {/* One header row (owner, #29, 26 Oct 2026: the avatar floated beside
          a four-line subtitle, the × sat alone in its corner and the lead's
          age was a line of its own): the avatar, the name and the × on one
          line, the subtitle two lines until tapped, then one row of chips
          with the stage, the source and why to call now. */}
      <section
        className={page.head}
        aria-label={lead.name}
        data-lead-head=""
        style={
          {
            "--stage-tone": stageDot({ kind: lead.stage }),
          } as CSSProperties
        }
      >
        <div className={page.headTop}>
          <Avatar name={lead.name} size={48} />
          <div className={page.headWords}>
            <h2 className={page.name}>{lead.name}</h2>
            {calm && lead.last_activity_at ? (
              <OlderDetailLine
                detail={detail}
                canChoose={canHere("org.manage") === true}
                onChanged={onChanged}
              />
            ) : null}
            {/* Where they came from, when, where and whose, in one quiet
                row with marks, as the list's card says them (owner, live
                bench, 12 Dec 2026: "do something about this entire page"). */}
            <div className={page.factRow}>
              {metaTime ? (
                <p className={page.facts} data-meta-time="">
                  <span className={page.factMark} aria-hidden="true">
                    <SourceMark kind={sourceKind(lead)} />
                  </span>
                  {metaTime}
                </p>
              ) : null}
              {/* How fresh the lead is, at the meta line's end on a phone
                  (owner, live bench, 12 Dec 2026: the space there was empty);
                  short, so the line stays one line on a 360 px phone. */}
              <span className={page.factAge}>{agoShort(arrivedAt(lead))}</span>
              <div className={page.factChips}>
                <LeadSignals lead={lead} tries={!callTold} />
                {facts ? (
                  <p className={page.facts}>
                    {lead.city ? (
                      <MapPin
                        size={14}
                        className={page.factMark}
                        aria-hidden="true"
                      />
                    ) : null}
                    {facts}
                  </p>
                ) : null}
                {/* Whose lead it is, for whoever sees the team's (Leads part 06). */}
                {me?.can_manage && lead.owner_name ? (
                  <p className={page.ownerLine}>
                    <span className={now.face} aria-hidden="true">
                      <PersonAvatar
                        personId={lead.owner_person_id}
                        name={lead.owner_name}
                        photoUrl={lead.owner_photo_url}
                        size={20}
                      />
                    </span>
                    <span className={page.ownerWord}>Owner: </span>
                    {isMine ? (
                      "You"
                    ) : (
                      <span>
                        {displayFirst(lead.owner_name)}
                        {/* The whole name is under People on a phone. */}
                        <span className={page.ownerRest}>
                          {lead.owner_name
                            .trim()
                            .slice(displayFirst(lead.owner_name).length)}
                        </span>
                      </span>
                    )}
                  </p>
                ) : null}
                <MaybeSame detail={detail} />
              </div>
            </div>
            {/* What they want, then the one next step; the tags when there
                are any (Tag itself is among the details). */}
            <LeadWants wants={wants} />
            <PriceLine
              detail={detail}
              me={me?.person_id}
              onOpen={() => setPricing(true)}
            />
            <div className={page.followRow}>
              {followLine}
              {onThings ? <CallDoor things={things} onOpen={onThings} /> : null}
              {lead.tags?.length ? tagsLine : null}
            </div>
          </div>
        </div>
        {/* The outreach counter (v1.95): how often we reached them, and
            whether a message may go now; See all opens every one. */}
        {contactShown?.words ? (
          <div
            className={page.outreachRow}
            // On a phone it stands here only when nobody may write or call
            // now; else See all is in the Conversation's head.
            data-stops={contactShown.verdict === "block" ? "" : undefined}
          >
            <OutreachLine
              tight
              guard={contactShown}
              last={contactBy}
              how={howItWent}
              onOpen={() => setTouching(true)}
            />
          </div>
        ) : null}
        {stageBlock}
      </section>
      {canMove ? (
        <StageSheet
          open={staging}
          lead={lead}
          moves={detail.moves ?? []}
          initial={stageTarget}
          onClose={() => {
            setStaging(false);
            setStageTarget(null);
          }}
          onMoved={(next, made) => {
            if (next) onChanged(next);
            else if (made) movedUnread(made);
          }}
        />
      ) : null}

      {/* Call, then one grid of equal boxes (owner, 25 Oct 2026): three to a
          row, the same size, a box that can't work greyed in its place. */}
      <div className={styles.leadActions}>
        {hidePrimary || formOpen
          ? null
          : primarySlot
            ? createPortal(
                <>
                  {/* "Called elsewhere? · Log a call" with the band, so a
                      notice over the dock never covers it (Leads part 06). */}
                  {logThis ? (
                    <div
                      className={page.dockLog}
                      data-news={logThis.hint ? "" : undefined}
                    >
                      {question}
                    </div>
                  ) : null}
                  {primaryAction}
                </>,
                primarySlot,
              )
            : primaryAction}
        {/* The call's own lines under Call (owner, #31, 26 Oct 2026): the
            phone app's hint, then "Called from another phone? Log it", or
            the call's question once it is open. */}
        <CompanyCallStrip
          company={company}
          name={lead.name}
          phone={detail.phone ?? null}
        />
        {/* One row of four, like a phone's contact card (lead page P5; the
            orchestrator, 3 Nov 2026): WhatsApp, Note, Follow-up and More,
            which holds the rest, one row each. Call is the band below. */}
        <div
          className={page.row4}
          data-sx-equal="lead actions"
          data-five={canGive && detail.can_edit ? "" : undefined}
        >
          <ActionBox
            round
            kind="message"
            channel="whatsapp"
            label="WhatsApp"
            icon={<WhatsAppLogo size={32} />}
            disabled={!detail.phone}
            why="WhatsApp: add a phone number first"
            fix={numberFix}
            // They talk on the company's number already: that chat.
            href={runningChat(lead.lead_id, conversations.wa) ?? undefined}
            onClick={() => openMessage(null, "whatsapp")}
          />
          {detail.can_edit ? (
            <>
              <ActionBox
                round
                kind="note"
                channel="note"
                label="Note"
                name="Add a note"
                icon={<NotebookPen size={22} aria-hidden="true" />}
                onClick={() => {
                  // Notes open in their sheet, the field ready to type in.
                  setNoting(true);
                  window.requestAnimationFrame(() =>
                    document
                      .getElementById(`lead-note-${lead.lead_id}`)
                      ?.focus(),
                  );
                }}
              />
              <ActionBox
                round
                kind="task"
                channel="remind"
                label="Follow-up"
                name={`Schedule a follow-up with ${lead.name}`}
                icon={<BellPlus size={22} aria-hidden="true" />}
                onClick={() => setReminding(true)}
              />
            </>
          ) : null}
          {/* Give to a colleague, in sight (v1.93, board 3 option C): only
              where the server says this seller may (can_give). */}
          {canGive ? (
            <ActionBox
              round
              kind="stage"
              channel="give"
              label="Give lead"
              name="Give lead to a colleague"
              icon={<ArrowRightLeft size={22} aria-hidden="true" />}
              onClick={() => setGiving(true)}
            />
          ) : null}
          <ActionBox
            round
            kind="note"
            channel="more"
            label="More"
            name={`More for ${lead.name}`}
            icon={<MoreHorizontal size={22} aria-hidden="true" />}
            onClick={() => setMore(true)}
          />
        </div>
        {/* The call's question, under the row (lead page P5: the header and
            the row of four come first): "How did the call go?" after a call. */}
        {idleLog ? null : question}
      </div>
      {/* What to know before calling (lead page P5): the problem, the goal,
          the last talk and the next step; See more for the rest. */}
      <LeadBrief detail={detail} onChanged={onChanged} headSays />
      {/* The suggested stage, the meeting and the open tasks, under the
          brief: the first screen is the lead, the row and the brief, with
          Call (spec §4, LP1). */}
      <SuggestedStage detail={detail} onChanged={onChanged} />
      <MeetingCard detail={detail} onChanged={onChanged} />
      <LeadTasks
        detail={detail}
        onChanged={onChanged}
        agreed={agreed}
        onTakenBack={onTakenBack}
      />
      {idleLog && (!primarySlot || hidePrimary || formOpen) ? question : null}
      <Picker open={more} onClose={() => setMore(false)} title="More">
        <ul className={page.moreList}>
          <li>
            <button
              type="button"
              className={page.moreItem}
              onClick={() => afterMore(() => setAsking(true))}
            >
              <Sparkles size={20} aria-hidden="true" />
              Ask Dipak about {firstName}
            </button>
          </li>
          {detail.can_edit ? (
            <li>
              <button
                type="button"
                className={page.moreItem}
                onClick={() => afterMore(() => setTasking(true))}
              >
                <ListPlus size={20} aria-hidden="true" />
                Add task
              </button>
            </li>
          ) : null}
          {!companyApp && detail.can_edit && detail.call_mode === "phone" ? (
            <li>
              <button
                type="button"
                className={page.moreItem}
                aria-disabled={!recording || undefined}
                onClick={() =>
                  recording
                    ? // The recording's place is under the call history.
                      afterMore(() => window.requestAnimationFrame(toRecording))
                    : // A recording belongs to a call: with none on the lead
                      // it has no place yet, so the call is logged first.
                      notify({
                        id: "why-recording",
                        tone: "info",
                        title: "Recording: log its call first",
                        ...(logCall
                          ? {
                              action: {
                                label: "Log a call",
                                run: () => afterMore(logCall),
                              },
                            }
                          : {}),
                      })
                }
              >
                <Upload size={20} aria-hidden="true" />
                Upload recording
              </button>
            </li>
          ) : null}
          {detail.can_edit ? (
            <>
              <li>
                <button
                  type="button"
                  className={page.moreItem}
                  aria-disabled={!detail.phone || undefined}
                  onClick={() =>
                    detail.phone
                      ? afterMore(() => openMessage(null, "sms"))
                      : notify({
                          id: "why-sms",
                          tone: "info",
                          title: "SMS: add a phone number first",
                          ...(numberFix
                            ? {
                                action: {
                                  label: numberFix.label,
                                  run: noPhoneFix,
                                },
                              }
                            : {}),
                        })
                  }
                >
                  <MessageSquareText size={20} aria-hidden="true" />
                  SMS
                </button>
              </li>
              <li>
                {detail.email ? (
                  <button
                    type="button"
                    className={page.moreItem}
                    data-sx-feature="outreach_email"
                    onClick={() => afterMore(() => void emailLead())}
                  >
                    <Mail size={20} aria-hidden="true" />
                    Email
                  </button>
                ) : (
                  <button
                    type="button"
                    className={page.moreItem}
                    aria-disabled
                    onClick={() =>
                      notify({
                        id: "why-email",
                        tone: "info",
                        title: "No email on this lead",
                        action: { label: "Add an email", run: noPhoneFix },
                      })
                    }
                  >
                    <Mail size={20} aria-hidden="true" />
                    Email
                  </button>
                )}
              </li>
              {/* The owner's review, 17 Nov 2026: More keeps its old options
                  ("junk mark ... caamgalam vaattatam"), beside the stage row
                  on top. */}
              <li>
                <button
                  type="button"
                  className={page.moreItem}
                  aria-disabled={!canMove || undefined}
                  onClick={() =>
                    canMove
                      ? afterMore(() => setStaging(true))
                      : notify({
                          id: "why-move",
                          tone: "info",
                          title: "No other stage to move to",
                        })
                  }
                >
                  <ArrowRightLeft size={20} aria-hidden="true" />
                  Move stage
                </button>
              </li>
            </>
          ) : null}
          {detail.can_assign && detail.reps.length ? (
            <li>
              <button
                type="button"
                className={page.moreItem}
                onClick={() => afterMore(() => setPicking(true))}
              >
                <Shuffle size={20} aria-hidden="true" />
                {lead.owner_name ? "Reassign" : "Assign"}
              </button>
            </li>
          ) : null}
          {/* A seller's own lead, where the workspace lets sellers give
              leads on (round-2 board 3): the same sheet as on the lead. */}
          {!detail.can_assign && detail.can_give && !canGive ? (
            <li>
              <button
                type="button"
                className={page.moreItem}
                data-sx-feature="give_lead_more"
                onClick={() => afterMore(() => setGiving(true))}
              >
                <ArrowRightLeft size={20} aria-hidden="true" />
                Give lead
              </button>
            </li>
          ) : null}
          {canMove && lostMove ? (
            <li>
              <button
                type="button"
                className={page.moreItem}
                onClick={() =>
                  afterMore(() => {
                    setStageTarget(lostMove.step);
                    setStaging(true);
                  })
                }
              >
                <Ban size={20} aria-hidden="true" />
                Close as lost / junk
              </button>
            </li>
          ) : null}
          {detail.can_edit ? null : (
            <li>
              <CopyLeadLink leadId={lead.lead_id} row />
            </li>
          )}
        </ul>
      </Picker>
      <TouchSheet
        open={touching}
        leadId={lead.lead_id}
        name={lead.name}
        guard={contact}
        last={lastTouch}
        called={triesOf(detail) > 0}
        onClose={() => setTouching(false)}
      />
      {emailHold ? (
        <OverrideSheet
          open
          leadId={lead.lead_id}
          name={lead.name}
          guard={emailHold}
          onClose={() => setEmailHold(null)}
          onGranted={() => {
            setEmailHold(null);
            sendEmail();
          }}
        />
      ) : null}
      {!detail.can_assign && detail.can_give ? (
        <GiveLeadSheet
          detail={detail}
          open={giving}
          onClose={() => setGiving(false)}
          onGiven={(next) => {
            setGiving(false);
            onChanged(next);
          }}
        />
      ) : null}
      {menuSlot
        ? createPortal(
            <button
              type="button"
              className={page.barButton}
              aria-label={`Options for ${lead.name}`}
              aria-haspopup="dialog"
              onClick={() => setMenuOpen(true)}
            >
              <MoreVertical size={22} aria-hidden="true" />
            </button>,
            menuSlot,
          )
        : null}
      <Picker
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
        title={lead.name}
      >
        <ul className={page.moreList}>
          {detail.can_edit ? (
            <li>
              <button
                type="button"
                className={page.moreItem}
                onClick={() => afterMore(editDetails)}
              >
                <Pencil size={20} aria-hidden="true" />
                Edit details
              </button>
            </li>
          ) : null}
          <li>
            <CopyLeadLink leadId={lead.lead_id} row />
          </li>
          {detail.can_assign && detail.reps.length ? (
            <li>
              <button
                type="button"
                className={page.moreItem}
                onClick={() => afterMore(() => setPicking(true))}
              >
                <Shuffle size={20} aria-hidden="true" />
                {lead.owner_name ? "Reassign" : "Assign"}
              </button>
            </li>
          ) : null}
          {onDelete ? (
            <li>
              <button
                type="button"
                className={page.moreItem}
                onClick={() => afterMore(onDelete)}
              >
                <Trash2 size={20} aria-hidden="true" />
                Delete lead
              </button>
            </li>
          ) : null}
        </ul>
      </Picker>
      {tasking ? (
        <AddTaskSheet
          open
          lead={{
            lead_id: lead.lead_id,
            name: lead.name,
            owner_person_id: lead.owner_person_id,
            owner_name: lead.owner_name,
          }}
          onClose={() => setTasking(false)}
          onAdded={() => {
            setTasking(false);
            void readLead(lead.lead_id).then(onChanged, () => undefined);
          }}
        />
      ) : null}
      {/* It answers about this lead at once: its last call and its notes
          (phone personas ph1-35, 1 Nov 2026). */}
      <AskDipakSheet
        open={asking}
        about={lead.name}
        leadId={lead.lead_id}
        onClose={() => setAsking(false)}
      />
      {detail.can_edit ? (
        <RemindSheet
          open={reminding}
          leadId={lead.lead_id}
          leadName={lead.name}
          hours={detail.work_hours ?? null}
          onClose={() => setReminding(false)}
          onSaved={() => {
            setReminding(false);
            readLead(lead.lead_id).then(onChanged, () => undefined);
          }}
        />
      ) : null}
      {permits ? (
        <section className={styles.permits} aria-label="Allow calling">
          <h3>Call from Sales XRay</h3>
          <p>Your phone asks you to allow three things, once:</p>
          <ul>
            <li>
              <strong>Phone</strong> to place the call
            </li>
            <li>
              <strong>Call history</strong> to see whether it connected and for
              how long
            </li>
            <li>
              <strong>Music and audio</strong> to find your phone&apos;s
              recording of the call
            </li>
          </ul>
          <p className={styles.hint}>
            Nothing leaves your phone until you choose to analyse a recording.
          </p>
          <div className={styles.row}>
            <Button
              onClick={() => {
                setPermits(false);
                rememberCall(lead.lead_id);
                window.location.href = `tel:${dialPhone(detail.phone)}`;
              }}
            >
              Just call
            </Button>
            <Button variant="primary" onClick={() => void callFromApp(true)}>
              Allow and call
            </Button>
          </div>
        </section>
      ) : null}
      {target ? (
        <MessageSheet
          key={messaging?.round ?? 0}
          open={messaging !== null}
          target={target}
          templates={setup.templates}
          myName={setup.myName || me?.name || ""}
          org={setup.org}
          preset={messaging?.preset}
          late={followUpPassed(lead, detail.events)}
          channel={messaging?.channel}
          manager={detail.can_assign}
          outreach={detail.outreach ?? null}
          onClose={() => setMessaging(null)}
          onLogged={onChanged}
          onHeld={() =>
            void readLead(lead.lead_id).then(onChanged, () => undefined)
          }
          workSlot={(at) => inTeamHours(at, detail.work_hours ?? null)}
          onFollowUp={async (at) => {
            // Held: the next call goes in for when it is OK again (v1.95).
            try {
              onChanged(await setFollowUp(lead, at));
              notify({
                id: "outreach-follow-up",
                tone: "success",
                title: `Follow-up set for ${when(at.toISOString())}`,
                message: lead.name,
              });
              setMessaging(null);
            } catch (problem) {
              // Kept on this phone: set as far as the seller goes, and the
              // sheet closes as after a save.
              const kept = problem instanceof LeadsError && problem.kept;
              notify({
                id: "outreach-follow-up",
                tone: kept ? "info" : "error",
                title: kept
                  ? `Follow-up set for ${when(at.toISOString())}`
                  : "The follow-up wasn't set",
                message:
                  problem instanceof LeadsError
                    ? problem.message
                    : "Try again.",
              });
              if (kept) setMessaging(null);
            }
          }}
        />
      ) : null}
      {recordingNow ? recording : null}

      {/* The call history (lead page P5): every call, chat, note and move
          in one column, the follow-up to come pinned first; then the latest
          note, which opens Notes. The calls' recording and what they told
          us follow, then the chats themselves, then about the lead, then the
          Timeline. The owner's review, 17 Nov 2026: Call history and Timeline
          stay two sections ("don vegallyaac gossttii"). */}
      {/* On a phone everything from here down is one plate of rows. */}
      <div className={now.rest}>
        <div className={now.group}>
          <Fold
            title="Conversation"
            hint={tries}
            aside={
              contactShown?.words ? (
                <button
                  type="button"
                  className={look.link}
                  data-sx-feature="lead_fold_touches_open"
                  aria-label="All calls and messages with this lead"
                  onClick={() => setTouching(true)}
                >
                  See all
                </button>
              ) : null
            }
            icon={<MessagesSquare size={18} />}
            feature="lead_fold_conversation"
            {...fold("talk")}
          >
            <History
              events={detail.events}
              me={me?.person_id}
              mine={isMine ? lead.owner_name : null}
              onChanged={onChanged}
              leadId={lead.lead_id}
              onTouches={() => setTouching(true)}
              chats={chats}
              focusAt={focusAt}
              upcoming={
                lead.next_action_at &&
                !closed &&
                !lateFollowUp(lead.next_action_at)
                  ? {
                      at: lead.next_action_at,
                      note: detail.next_action_note
                        ? onLeadPage(detail.next_action_note, lead.name)
                        : null,
                    }
                  : null
              }
              onGenerate={recording && !recordingNow ? toRecording : undefined}
              shown={3}
            />
            {latestNote ? (
              <button
                type="button"
                className={`${page.noteCard} ${now.note}`}
                aria-haspopup="dialog"
                onClick={() => setNoting(true)}
              >
                {noteTold ? (
                  <span className={now.allNotes}>All notes</span>
                ) : (
                  <>
                    <span className={page.cardTitle}>Latest note</span>
                    <span className={page.noteText}>{latestNote.note}</span>
                    <span className={page.noteBy}>
                      {[
                        isOwn(latestNote, me?.person_id)
                          ? "You"
                          : latestNote.actor_name,
                        ago(latestNote.at),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </>
                )}
              </button>
            ) : null}
          </Fold>
        </div>
        <Picker open={noting} onClose={() => setNoting(false)} title="Notes">
          <NotesSection
            detail={detail}
            me={me?.person_id}
            onSaved={onChanged}
            all
          />
        </Picker>
        {pricing ? (
          <PriceSheet
            detail={detail}
            onClose={() => setPricing(false)}
            onSaved={onChanged}
          />
        ) : null}
        {recordingNow ? null : recording}
        {/* Owner, 19 Oct: every call becomes data. What the calls told us,
          and the few things the engine is unsure of, asked one at a time. */}
        <CallFacts detail={detail} onChanged={onChanged} />
        {detail.call_mode === "simulated" && detail.can_edit ? (
          <SimulatedCall
            detail={detail}
            onDone={onChanged}
            onBusy={setTesting}
          />
        ) : null}

        <KnownCard
          leadId={lead.lead_id}
          name={shortName(lead.name)}
          news={`${detail.events.length}:${conversations.wa?.messages?.length ?? 0}:${detail.lead.calls}`}
        />
        <WhatsAppThread
          leadId={lead.lead_id}
          name={lead.name}
          manager={detail.can_assign}
          canSend={detail.can_edit}
          shared={{ chat: conversations.wa }}
          onChanged={() =>
            void readLead(lead.lead_id).then(onChanged, () => undefined)
          }
        />
        <SocialThread
          leadId={lead.lead_id}
          canSend={detail.can_edit}
          shared={{ chat: conversations.social }}
        />

        {detail.can_edit ? (
          <LeadEmail key={lead.lead_id} leadId={lead.lead_id} />
        ) : null}
        <div className={now.group}>
          <Fold
            title="Details"
            hint={
              detail.phone ? displayPhone(detail.phone) : (detail.email ?? null)
            }
            icon={<ListTree size={18} />}
            feature="lead_fold_details"
            sectionRef={detailsPanel}
            {...fold("details")}
          >
            {shownRows.length ? (
              <dl className={styles.detailRows}>
                {shownRows.map((row) => {
                  const key = detail.can_edit ? row.key : null;
                  const open = key !== null && key === editKey;
                  return (
                    <div
                      key={row.label}
                      data-edit-key={key ?? undefined}
                      data-editable={key ? "" : undefined}
                      data-editing={open ? "" : undefined}
                      data-saved={key && key === savedKey ? "" : undefined}
                      onClick={
                        key && !open
                          ? (event) => {
                              // A number or address still calls or writes.
                              if ((event.target as Element).closest("a"))
                                return;
                              // A tap anywhere on the Phone (or Email) row calls
                              // (or writes), as Call does; its pencil edits
                              // (owner, live bench, 12 Dec 2026).
                              const link =
                                event.currentTarget.querySelector<HTMLAnchorElement>(
                                  "dd a",
                                );
                              if (link) {
                                haptic("tap");
                                link.click();
                                return;
                              }
                              startEdit(key);
                            }
                          : undefined
                      }
                    >
                      <dt>{row.label}</dt>
                      <dd>
                        {open ? (
                          <input
                            value={draft}
                            aria-label={row.label}
                            maxLength={
                              key === "email" ? 320 : key === "phone" ? 40 : 200
                            }
                            inputMode={
                              key === "phone"
                                ? "tel"
                                : key === "email"
                                  ? "email"
                                  : undefined
                            }
                            enterKeyHint="done"
                            autoComplete="off"
                            placeholder={`Add ${row.label.toLowerCase()}`}
                            onChange={(event) => setDraft(event.target.value)}
                            onKeyDown={(event) => {
                              if (event.key === "Enter") {
                                event.preventDefault();
                                void saveRow();
                              }
                              if (event.key === "Escape") setEditKey(null);
                            }}
                          />
                        ) : (
                          row.value
                        )}
                      </dd>
                      {open ? (
                        <span className={styles.rowActs}>
                          <button
                            type="button"
                            className={styles.rowEdit}
                            onClick={() => setEditKey(null)}
                          >
                            <X size={15} aria-hidden="true" />
                            <span className={styles.srOnly}>Cancel</span>
                          </button>
                          <button
                            type="button"
                            className={styles.rowSave}
                            disabled={savingRow}
                            onClick={() => void saveRow()}
                          >
                            <Check size={15} aria-hidden="true" />
                            <span className={styles.srOnly}>Save details</span>
                          </button>
                        </span>
                      ) : key ? (
                        <button
                          type="button"
                          className={styles.rowEdit}
                          aria-label={`Edit ${row.label}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            startEdit(key);
                          }}
                        >
                          <Pencil size={14} aria-hidden="true" />
                        </button>
                      ) : null}
                      {open && (rowError || formGave(key)) ? (
                        <p
                          className={styles.rowNote}
                          data-tone={rowError ? "bad" : undefined}
                          role={rowError ? "alert" : undefined}
                        >
                          <Info size={13} aria-hidden="true" />
                          {rowError ??
                            `Came in from the ${fromForm}. Change it only if it's wrong.`}
                        </p>
                      ) : null}
                    </div>
                  );
                })}
              </dl>
            ) : (
              <p className={styles.hint}>No details yet.</p>
            )}
            {detail.can_edit && (missing.length || canPrice) ? (
              <p className={styles.addRow}>
                <span>Add</span>
                {missing.map((key) => (
                  <button
                    key={key}
                    type="button"
                    className={styles.addChip}
                    onClick={() => startEdit(key)}
                  >
                    <Plus size={13} aria-hidden="true" />
                    {FIELD_LABELS[key]}
                  </button>
                ))}
                {canPrice ? (
                  <button
                    type="button"
                    className={styles.addChip}
                    aria-haspopup="dialog"
                    data-sx-feature="lead_price_add"
                    onClick={() => setPricing(true)}
                  >
                    <Plus size={13} aria-hidden="true" />
                    Price
                  </button>
                ) : null}
              </p>
            ) : null}
            {lead.tags?.length ? null : tagsLine}
            <p className={now.link}>
              <CopyLeadLink leadId={lead.lead_id} />
            </p>
            <LeadTimeline lead={lead} full={!!me?.can_manage} />
          </Fold>
          {answers.length ? (
            <Fold
              title={origin ? "From the chat" : "Form answers"}
              count={answers.length}
              icon={<ClipboardList size={18} />}
              feature="lead_fold_answers"
              {...fold("answers")}
            >
              <dl className={styles.detailRows}>
                {answers.map((field, index) => (
                  <div key={`${field.label}-${index}`}>
                    <dt>{field.label}</dt>
                    <dd>
                      {lead.source === "meta"
                        ? formAnswer(field.value)
                        : field.value}
                    </dd>
                  </div>
                ))}
              </dl>
            </Fold>
          ) : null}
          <Fold
            title="People"
            hint={
              !lead.owner_name
                ? "Not assigned yet"
                : isMine
                  ? "You"
                  : lead.owner_name
            }
            icon={<UsersRound size={18} />}
            feature="lead_fold_people"
            {...fold("people")}
          >
            {/* Owner, 18 Oct: "With X · 0 open leads (fewest)" and "Move to…" were
          not intuitive. It says who has the lead, why, and offers Reassign:
          one compact row whose Reassign opens its own sheet (owner, #33,
          26 Oct 2026). */}
            <section className={styles.ownerLine} aria-label="Owner">
              <PersonAvatar
                personId={lead.owner_person_id}
                name={lead.owner_name ?? "No owner"}
                photoUrl={lead.owner_photo_url}
                size={32}
              />
              <span className={styles.ownerWords}>
                <small>Assigned to</small>
                <strong>
                  {!lead.owner_name
                    ? "Not assigned yet"
                    : isMine
                      ? "You"
                      : lead.owner_name}
                </strong>
              </span>
              {detail.can_assign && detail.reps.length ? (
                <button
                  type="button"
                  className={styles.ownerAction}
                  aria-haspopup="dialog"
                  onClick={() => setPicking(true)}
                >
                  <Shuffle size={20} aria-hidden="true" />
                  {lead.owner_name ? "Reassign" : "Assign"}
                </button>
              ) : null}
              {!detail.can_assign && detail.can_give ? (
                <GiveLead detail={detail} onGiven={onChanged} />
              ) : null}
              <small className={styles.ownerNote}>
                {inOneLine([
                  ownerNote(
                    detail.owner_reason,
                    isMine,
                    !!lastGiven && isOwn(lastGiven, me?.person_id),
                  ),
                  // When the person sent it: an older enquiry came in on its own day.
                  firstContactWords(
                    detail.first_call_minutes,
                    ago(lead.received_at ?? lead.created_at),
                    triesOf(detail) > 0,
                  ),
                ])}
              </small>
            </section>
          </Fold>
        </div>
      </div>
      {detail.can_assign && detail.reps.length ? (
        <ReassignSheet
          open={picking}
          detail={detail}
          onClose={() => setPicking(false)}
          onMoved={onChanged}
        />
      ) : null}

      <PipelinePanel detail={detail} onChanged={onChanged} />
    </div>
  );
}

/** This lead's own link, to send a teammate or keep (Liquid Glass, 22 Oct 2026). */
function CopyLeadLink({
  leadId,
  row = false,
}: {
  leadId: string;
  /** A row in More or ⋯ (lead page P5). */
  row?: boolean;
}) {
  const [copied, setCopied] = useState(0);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(0), 1800);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = async () => {
    const link = leadLink(leadId, appOrigin(window.location.origin));
    try {
      await navigator.clipboard.writeText(link);
      setCopied((count) => count + 1);
      cheer();
      notify({
        id: "lead-link",
        tone: "success",
        title: "Link copied",
        message: "It opens this lead for anyone in your organisation.",
        timeout: 4000,
      });
    } catch {
      haptic("error");
      notify({
        id: "lead-link",
        tone: "error",
        title: "This browser didn't copy it",
        message: link,
      });
    }
  };
  return (
    <button
      type="button"
      className={row ? page.moreItem : styles.copyLink}
      data-copied={copied ? "" : undefined}
      onClick={() => void copy()}
    >
      {row ? (
        <>
          <Link2 size={20} aria-hidden="true" />
          Copy link
        </>
      ) : (
        <>
          <span key={copied} className={styles.copyIcon} aria-hidden="true">
            {copied ? <Check size={14} /> : <Link2 size={14} />}
          </span>
          <span className={styles.copyWords}>
            <span data-shown={copied ? undefined : ""}>Copy link</span>
            <span data-shown={copied ? "" : undefined} aria-hidden={!copied}>
              Copied
            </span>
          </span>
          {copied ? (
            <span
              key={`b${copied}`}
              className={styles.copyBurst}
              aria-hidden="true"
            />
          ) : null}
        </>
      )}
    </button>
  );
}

/* ---------- Lead sheet ---------- */

/** What a lead opens for: a call, a message, or saying how a call went (L). */
export type LeadIntent = "call" | "message" | "log" | "email" | "number";

/** A calling round's place for its card: "12 of 900 · 3 skipped", and Pause. */
export type RoundPlace = {
  at: number;
  of: number | null;
  skipped: number;
  onPause: () => void;
};

/**
 * Which pipeline the lead is in, and a move to another (owners and admins, when the
 * organisation runs several; owner, 22 Oct 2026). It keeps its owner and follow-ups
 * and lands in the new pipeline's stage for where it is.
 */
function PipelinePanel({
  detail,
  onChanged,
}: {
  detail: LeadDetail;
  onChanged: (next: LeadDetail) => void;
}) {
  const pipes = usePipelines();
  const [busy, setBusy] = useState(false);
  const [moving, setMoving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const lead = detail.lead;
  const here = lead.pipeline ?? "main";
  // Only a team with several pipelines moves a lead between them; the stage
  // is the Stage row above (owner, 31 Oct 2026).
  if (!detail.can_assign || !several(pipes)) return null;
  return (
    <section className={styles.panel} aria-label="Pipeline">
      {detail.can_assign && several(pipes) ? (
        <>
          <button
            type="button"
            className={`${styles.ownerAction} ${styles.pipelineMove}`}
            aria-haspopup="dialog"
            disabled={busy}
            onClick={() => setMoving(true)}
          >
            <Workflow size={16} aria-hidden="true" />
            <SteadyWord
              busy={busy}
              rest="Move to another pipeline"
              going="Moving…"
            />
          </button>
          <Picker
            open={moving}
            onClose={() => setMoving(false)}
            title="Move to another pipeline"
            description="It keeps its owner and follow-ups."
          >
            <ul className={styles.pipelineChoices}>
              {pipes.pipelines
                .filter((item) => item.key !== here)
                .map((item) => (
                  <li key={item.key}>
                    <button
                      type="button"
                      onClick={async () => {
                        setMoving(false);
                        setBusy(true);
                        setProblem(null);
                        try {
                          onChanged(await movePipeline(lead, item.key));
                        } catch (reason) {
                          setProblem(
                            reason instanceof LeadsError
                              ? reason.message
                              : "Not moved. Try again.",
                          );
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      <Workflow size={18} aria-hidden="true" />
                      {item.name}
                    </button>
                  </li>
                ))}
            </ul>
          </Picker>
        </>
      ) : null}
      {problem ? (
        <p className={styles.error} role="alert">
          {problem}
        </p>
      ) : null}
    </section>
  );
}

export function LeadSheet({
  justAdded = false,
  leadId,
  me,
  onClose,
  onChanged,
  intent = null,
  shown = null,
  linkedCall = null,
  onNext,
  queue = false,
  inline = false,
  focusAt = null,
  round = null,
  stages = null,
  framed = "page",
  onCallNext,
  nextUp = null,
}: {
  justAdded?: boolean;
  /** Who is next, for "Call <name>" on the Saved screen: it dials at once. */
  nextUp?: NextUp | null;
  /** The wrap-up's "Call next lead" outside a round: Leads starts To call. */
  onCallNext?: () => void;
  /** "sheet": a tall pop-up with an X and a drag down to close, over the page
   *  it opened from (Home, owner 15 Nov 2026); "page": Leads' own lead page. */
  framed?: "page" | "sheet";
  /** The organisation's stages in path order, for the step strip (P5). */
  stages?: readonly StageView[] | null;
  leadId: string | null;
  me: Me | null;
  onClose: () => void;
  onChanged: () => void;
  /** Opened from My work: the history line made at this time. */
  focusAt?: string | null;
  /** Do this as soon as the lead is open (swipe, hold, an alert's Call). */
  intent?: LeadIntent | null;
  /** What the button it was opened with showed, for a call or a question. */
  shown?: LeadShown | null;
  /** A commitment push's call (/leads#lead=…&after_call=<call>, 11 Dec
   *  2026): when it is this lead's newest call, its after-call sheet opens
   *  on top, as Log does; any other id opens just the lead. */
  linkedCall?: string | null;
  /** Call Next's queue: after Save & Next Lead, the list's next lead (given
   *  this lead's id; skipped: Skip sent it to the round's end). */
  onNext?: (leadId: string, skipped?: boolean) => void;
  /** Where the round is, for the card (competitor teardown 2). */
  round?: RoundPlace | null;
  /** Opened by Call Next (Dipak's handoff, 31 Oct 2026, items 16-17): Save &
   *  Next Lead goes on through the list; a one-off call is Save & Close. */
  queue?: boolean;
  /** A wide screen's detail pane beside the list, not a sheet (owner, 31 Oct 2026). */
  inline?: boolean;
}) {
  const calm = useDesktopUi();
  const [primarySlot, setPrimarySlot] = useState<HTMLDivElement | null>(null);
  const [menuSlot, setMenuSlot] = useState<HTMLElement | null>(null);
  const typing = useTyping();
  const [loaded, setLoaded] = useState<LeadDetail | null>(null);
  const [failed, setFailed] = useState<{
    leadId: string;
    message: string;
    /** Not on this person's desk (given to someone else, or deleted): no retry. */
    gone: boolean;
  } | null>(null);
  // "Try again" on a lead that didn't open reads it once more.
  const [attempt, setAttempt] = useState(0);
  // A lead opened before in this visit stands at once and is read again behind
  // it; one opened to call or write waits for the read, so it never acts on
  // what may have changed.
  const keptFor = identityOf(useWorkspaceAccess()?.context);
  const [opened, setOpened] = useState<{
    leadId: string | null;
    stood: LeadDetail | null;
  }>({ leadId: null, stood: null });
  if (opened.leadId !== leadId) {
    const stood = intent ? null : keptLead(keptFor, leadId);
    setOpened({ leadId, stood });
    if (stood) setLoaded(stood);
  }
  const { stood } = opened;
  useEffect(() => {
    if (loaded) keepLead(keptFor, loaded);
  }, [loaded, keptFor]);
  // Touched since it opened: what they are writing is never started afresh.
  const touched = useRef(false);
  useEffect(() => {
    touched.current = false;
    const touch = () => {
      touched.current = true;
    };
    window.addEventListener("pointerdown", touch, true);
    window.addEventListener("keydown", touch, true);
    return () => {
      window.removeEventListener("pointerdown", touch, true);
      window.removeEventListener("keydown", touch, true);
    };
  }, [leadId]);
  // The last copy stands, but reading it again didn't work: once per try.
  const [behindFor, setBehind] = useState<{ leadId: string } | null>(null);
  const behind = behindFor?.leadId === leadId ? behindFor : null;
  const [formKey, setFormKey] = useState(0);
  const [backFrom, setBackFrom] = useState<string | null>(null);
  const [heard, setHeard] = useState<NativeCall | null>(null);
  const logged = useRef("");
  const [answered, setAnswered] = useState(0);
  // Answered before the phone reported that call: its report asks nothing more.
  const [answeredHere, setAnsweredHere] = useState<{
    leadId: string;
    at: number;
  } | null>(null);
  // Nor when this phone saved its answer earlier and the lead opens anew.
  const holdAccount = answerAccount(useWorkspaceAccess()?.context ?? null);
  const answeredCall = (call: NativeCall) =>
    (answeredHere?.leadId === call.leadId &&
      endedBefore(call.endedMs, answeredHere.at)) ||
    callAnswered(holdAccount, call);
  // While it is being answered the question keeps its place: the phone's report
  // of the call, arriving meanwhile, doesn't start it afresh.
  const [heldKey, setHeldKey] = useState<string | null>(null);
  // "Log this" tapped: the question opens for that lead.
  const [logging, setLogging] = useState<string | null>(null);
  // Owners and admins: Delete lead, confirmed in its own sheet (21 Oct 2026).
  const [removing, setRemoving] = useState<{
    round: number;
    open: boolean;
    lead: Doomed;
  } | null>(null);
  const phoneCall = heard?.leadId === leadId ? heard : null;
  // Put off with "Later": its question waits as one line on the lead.
  const companyApp = useCompanyApp();
  const laters = useLaterAnswers(companyApp ? holdAccount : null);
  const later = laters.find((item) => item.leadId === leadId) ?? null;
  // The phone's call pre-fills the answer until that answer is saved.
  const asked =
    phoneCall &&
    phoneCall.startedMs !== answered &&
    phoneCall.startedMs !== later?.startedMs &&
    !answeredCall(phoneCall)
      ? phoneCall
      : null;
  // Only the open lead's own detail (or error) shows; anything else is stale.
  const detail = loaded?.lead.lead_id === leadId ? loaded : null;
  const failure = failed?.leadId === leadId ? failed : null;
  // Its answer waits on this phone for the internet: nothing more to ask.
  const writes = useWrites();
  // Not while it is being saved: it is on this phone before it is sent, and
  // the question left the screen between the tap and the Saved screen.
  const [savingFor, setSavingFor] = useState<string | null>(null);
  const answering = leadId !== null && savingFor === leadId;
  // Back to the lead meanwhile: its question isn't asked a second time there.
  const [leftSaving, setLeftSaving] = useState(false);
  const waits = !answering && answerWaits(leadId);
  // A saved answer taken back: the same call is asked about again.
  const [again, setAgain] = useState<PendingAnswer | null>(null);
  const reasked = again?.leadId === leadId ? again : null;
  // Opened to log a call: asked until it is saved or skipped, not again while
  // the lead stays open (J213: a one-off call's Save & Close keeps the lead).
  const [loggedFor, setLoggedFor] = useState<string | null>(null);
  const [openFor, setOpenFor] = useState(leadId);
  if (openFor !== leadId) {
    setOpenFor(leadId);
    setLoggedFor(null);
    setHeldKey(null);
  }
  // A commitment push opens the things agreed in that call first. Then the
  // question, only for the lead's newest call and only without an answer yet.
  const [thingsSeen, setThingsSeen] = useState<string | null>(null);
  const linkedThings =
    !!linkedCall &&
    !!detail &&
    thingsSeen !== linkedCall &&
    leadHasCall(detail.events, linkedCall);
  // The same things from the lead's own line, on every phone and computer.
  const [agreed, readAgreed] = useAgreed(leadId, detail);
  const [doorFor, setDoorFor] = useState<{
    leadId: string;
    callId: string;
    own: boolean;
  } | null>(null);
  const doorCall = detail && doorFor?.leadId === leadId ? doorFor.callId : null;
  const thingsCall = linkedThings ? linkedCall : doorCall;
  const thingsMoved = useRef(false);
  const pushedAt = detail?.events.find(
    (event) => event.kind === "call" && event.submission_id === linkedCall,
  )?.at;
  const pushedCall =
    !!linkedCall &&
    !!detail &&
    isNewestCall(detail.events, linkedCall) &&
    !(pushedAt && isAnswered(detail.events, pushedAt));
  // The call a reminder asks about may have its answer by now.
  const askedAlready =
    !!shown?.calledAt &&
    (waits || (!!detail && isAnswered(detail.events, shown.calledAt)));
  const logIntent =
    ((intent === "log" && !askedAlready) || pushedCall) && loggedFor !== leadId;
  // A call this phone placed to this lead still waits for its answer (owner,
  // 19 Nov 2026: "lock until answered"): its question stays open, with no "I
  // didn't call", until it is saved (AfterCallGuard brings the seller back).
  const heldCall = useCallToAnswer(holdAccount);
  const mustAnswer = !!leadId && heldCall?.leadId === leadId;
  // "How did it go?" only after a real call (owner, 23 Oct 2026).
  // An explicit new entry must not inherit a previous call from the history.
  const manualEntry = shown?.byHand && logIntent && !mustAnswer && !asked;
  const after =
    detail && !manualEntry
      ? afterCall({
          leadId: detail.lead.lead_id,
          name: detail.lead.name.split(" ")[0],
          phoneCall: asked,
          back: backFrom === leadId,
          events: detail.events,
        })
      : null;
  const asking = after?.ask === true && !waits && !later;
  // That lead no longer opens for this seller (given to someone else, or
  // deleted): its question can't be answered, so it holds nobody (23 Nov 2026).
  const goneLead = failed?.gone ? failed.leadId : null;
  useEffect(() => {
    if (goneLead) releaseCallToAnswer(holdAccount, goneLead);
  }, [goneLead, holdAccount]);
  // It doesn't open now (no internet): its question can't be drawn, so the
  // seller may go on meanwhile; the call keeps waiting for its answer.
  const shutCall = mustAnswer && failure && !failure.gone ? heldCall : null;
  useEffect(() => {
    if (shutCall) leadDidntOpen(shutCall);
  }, [shutCall]);
  const questionOpen =
    !(answering && leftSaving) &&
    (asking || logIntent || logging === leadId || mustAnswer || answering);
  // The wrap-up screen (round-2 board 1, option B): the question on a screen
  // of its own; Back keeps it on the lead instead, unless it must be answered.
  const [wrapLater, setWrapLater] = useState<string | null>(null);
  const [wrapDone, setWrapDone] = useState<{
    leadId: string;
    saved: LeadDetail;
    talked: boolean;
    call: NativeCall | null;
    /** The call it answered, to ask about again after an Undo. */
    about?: PendingAnswer | null;
    /** Kept on this phone, not on the server yet: what was answered. */
    kept?: KeptAnswer;
  } | null>(null);
  // An answer kept on this phone, until it arrives: then the lead shows it and
  // says where it went, with Undo, as a first-try save does (J221).
  const [keptHere, setKeptHere] = useState<{
    before: LeadDetail["lead"];
    noted: boolean;
    at: number;
  } | null>(null);
  const wrapping =
    !!detail && questionOpen && (mustAnswer || wrapLater !== leadId);
  // Opened to answer it (Home's line, the lead's own): it asks again.
  const resumeLater =
    intent === "log" && !shown?.byHand && loggedFor !== leadId ? later : null;
  useEffect(() => {
    if (resumeLater) askAgain(holdAccount, resumeLater);
  }, [resumeLater, holdAccount]);

  // Home's "Pick up where you left off" (owner, 27 Oct 2026): the lead this
  // person opened last, kept on this device only.
  const workspace = useWorkspaceAccess();
  const openedId = detail?.lead.lead_id ?? null;
  const openedName = detail?.lead.name ?? null;
  // Drawn, so its question holds the seller again if it is the one that waits.
  useEffect(() => (openedId ? leadOpened(openedId) : undefined), [openedId]);
  const pickUpPerson = workspace?.context?.personId ?? null;
  const pickUpTenant = workspace?.context?.tenantId ?? null;
  useEffect(() => {
    if (!openedId || !openedName || !pickUpPerson || !pickUpTenant) return;
    rememberOpened({
      kind: "lead",
      id: openedId,
      name: openedName,
      person: pickUpPerson,
      tenant: pickUpTenant,
    });
  }, [openedId, openedName, pickUpPerson, pickUpTenant]);

  useEffect(() => {
    if (!leadId) return;
    const controller = new AbortController();
    (calm
      ? readLead(leadId, controller.signal, false, true)
      : readLead(leadId, controller.signal)
    )
      .then((next) => {
        setFailed(null);
        setBehind(null);
        if (stood && sameLead(stood, next)) return;
        // What was changed here meanwhile is newer than this read.
        setLoaded((now) =>
          now?.lead.lead_id === next.lead.lead_id &&
          now.lead.revision > next.lead.revision
            ? now
            : next,
        );
        if (!stood || !touched.current) setFormKey((value) => value + 1);
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        if (stood && !refusedKept(keptFor, keptLeadName(leadId), reason)) {
          setBehind({ leadId });
          return;
        }
        setFailed({
          leadId,
          message:
            reason instanceof LeadsError
              ? reason.message
              : "This lead didn't load.",
          gone: reason instanceof LeadsError && reason.status === 404,
        });
      });
    return () => controller.abort();
  }, [leadId, attempt, calm, stood, keptFor]);

  const readAgain = useCallback(() => {
    setFailed(null);
    setAttempt((value) => value + 1);
  }, []);
  // Back online, a lead that didn't open is read again by itself, as Leads is.
  const didntOpen = (!!failure && !failure.gone) || !!behind;
  useEffect(() => {
    if (!didntOpen) return;
    window.addEventListener("online", readAgain);
    return () => window.removeEventListener("online", readAgain);
  }, [didntOpen, readAgain]);
  // It stands as it was: said, until it is read again or left.
  useEffect(() => {
    if (!behind) return;
    notify({
      id: "lead-behind",
      tone: "error",
      title: "This lead didn't refresh",
      message: "What you see is from before.",
      action: { label: "Try again", run: readAgain },
    });
    return () => dismissNotice("lead-behind");
  }, [behind, readAgain]);

  const leaveThings = (moved: boolean) => {
    if (linkedThings) setThingsSeen(linkedCall);
    setDoorFor(null);
    // What was answered here moved the plan already.
    if (moved) readAgain();
    readAgreed();
    if (moved) onChanged();
    thingsMoved.current = false;
  };
  useBackClose(!!doorCall && !linkedThings, () =>
    leaveThings(thingsMoved.current),
  );

  usePhoneEvidenceRefresh(leadId, (signal) => {
    if (!leadId) return;
    readAgreed();
    void (
      calm
        ? readLead(leadId, signal, true, true)
        : readLead(leadId, signal, true)
    ).then(
      (next) => {
        if (signal.aborted) return;
        setLoaded(next);
        setFailed(null);
        onChanged();
        // The current answer form keeps its key and unsaved text while evidence arrives.
      },
      () => undefined,
    );
  });

  const update = (next: LeadDetail) => {
    setLoaded(next);
    setFormKey((value) => value + 1);
    onChanged();
  };

  const keptArrived =
    keptHere !== null &&
    writes.savedAt >= keptHere.at &&
    !answerWaits(keptHere.before.lead_id);
  const arrivedNow = useRef<(saved: LeadDetail) => void>(() => undefined);
  useEffect(() => {
    arrivedNow.current = (saved) => {
      if (!keptHere) return;
      // Only an answer that is there: a change let go leaves the lead as it was.
      if (saved.lead.revision <= keptHere.before.revision) return;
      if (saved.lead.lead_id === leadId) update(saved);
      else onChanged();
      // The Saved screen still up says it itself, with its Undo.
      if (wrapDone?.kept && wrapDone.leadId === saved.lead.lead_id)
        setWrapDone({ ...wrapDone, saved, kept: undefined });
      else
        tellOutcome(saved, keptHere.before, {
          noted: keptHere.noted,
          onUndone: (back) => {
            setLoaded((now) =>
              now?.lead.lead_id === back.lead.lead_id ? back : now,
            );
            onChanged();
          },
        });
    };
  });
  useEffect(() => {
    if (!keptArrived || !keptHere) return;
    let live = true;
    let timer: number | undefined;
    // It is in by now; on a bad line the lead may take a few tries to read,
    // and the Saved screen says "as soon as there is internet" until then.
    const look = () =>
      void readLead(keptHere.before.lead_id).then(
        (saved) => {
          if (!live) return;
          arrivedNow.current(saved);
          setKeptHere(null);
        },
        (failure: unknown) => {
          if (!live) return;
          if (failure instanceof LeadsError && failure.status === 404) return;
          timer = window.setTimeout(look, 5_000);
        },
      );
    look();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [keptArrived, keptHere]);

  useCallReturn(leadId, (seconds) => {
    if (!leadId) return;
    setBackFrom(leadId);
    logPhoneCall(leadId, seconds)
      .then(update)
      .catch(() => undefined);
  });

  usePhoneAppCall(
    leadId,
    (call) => {
      setHeard(call);
      const done = answeredCall(call);
      const key = `${call.leadId}:${call.startedMs}`;
      if (logged.current !== key) {
        logged.current = key;
        if (!done) setBackFrom(call.leadId);
        logPhoneCall(
          call.leadId,
          talkSeconds(call),
          call.appCallId,
          call.appCallId ? call.startedMs : undefined,
        )
          .then(update)
          .catch(() => undefined);
      }
      if (done) void forgetCall(call.leadId, call.appCallId);
    },
    // Its question, open on the lead (C2).
    () => {
      if (leadId) setLogging(leadId);
    },
  );

  // The call "Called by mistake" is about: the one this phone holds the seller to, the
  // one it just saw end, or the logged one the question opened for. "Log this", or back
  // from the dialler with no call seen, is about no call the app knows: "I didn't call"
  // stays there, and an older real call is never taken for a mistake.
  const placed = mustAnswer
    ? heldCall
    : (asked ??
      (pushedCall || (asking && backFrom !== leadId)
        ? unansweredCall(detail)
        : null));

  // A call the seller writes down by hand: no call this phone knows of. When
  // it was is asked, and it is saved as one call with its own id, so a second
  // try never makes a second call.
  const byHand =
    companyApp &&
    questionOpen &&
    !placed &&
    !asked &&
    !reasked &&
    !shown?.calledAt &&
    (!later || !!shown?.byHand) &&
    (logIntent || logging === leadId);
  const handCall = useRef<{
    leadId: string;
    id: string;
    at: number | null;
  } | null>(null);
  const handOf = (id: string) => {
    if (handCall.current?.leadId !== id)
      handCall.current = { leadId: id, id: commandId(), at: null };
    return handCall.current;
  };
  const logByHand = (current: LeadDetail) => {
    const call = handOf(current.lead.lead_id);
    // The moment is fixed at the first try: the same call, the same time.
    call.at ??= Date.now();
    return logPhoneCall(call.leadId, null, call.id, call.at);
  };
  /** The call this question is about, kept for "Later" and after an Undo. */
  const aboutCall = (): PendingAnswer | null =>
    (mustAnswer ? heldCall : null) ??
    asked ??
    reasked ??
    (byHand && handCall.current?.at
      ? {
          leadId: handCall.current.leadId,
          startedMs: handCall.current.at,
          appCallId: handCall.current.id,
        }
      : null);
  const closeQuestion = () => {
    setHeldKey(null);
    setBackFrom(null);
    setLogging(null);
    setLoggedFor(leadId);
    setAgain(null);
    setLeftSaving(answering);
    handCall.current = null;
  };
  /** "Later", and the phone's Back: the question waits on the lead and on
   *  Home. A call being written down by hand is simply left. */
  const putOff = () => {
    const call = aboutCall();
    if (call && !byHand && detail)
      answerLater(holdAccount, call, detail.lead.name);
    closeQuestion();
  };
  /** Undo: the answer is off the lead, and its call asks again. */
  const reask = (call: PendingAnswer | null | undefined) => {
    if (!call) return;
    setAnswered(0);
    setAnsweredHere(null);
    setLoggedFor(null);
    setHeldKey(null);
    setAgain(call);
    askAgain(holdAccount, call);
  };

  const freshKey = `${formKey}-${after?.heard?.startedMs ?? 0}`;
  // The question is over: the next one starts afresh.
  const endQuestion = (saved = true) => {
    setHeldKey(null);
    handCall.current = null;
    if (!leadId) return;
    forgetAppCall(leadId);
    if (saved) setAnsweredHere({ leadId, at: Date.now() });
  };
  const outcomeEl = detail ? (
    <CallOutcome
      key={wrapping || answering ? (heldKey ?? freshKey) : freshKey}
      onSaving={(on) => {
        if (on) setHeldKey((key) => key ?? freshKey);
        setLeftSaving(false);
        setSavingFor((now) => (on ? leadId : now === leadId ? null : now));
      }}
      onTouched={
        wrapping ? () => setHeldKey((key) => key ?? freshKey) : undefined
      }
      detail={detail}
      submitLabel={
        wrapping ? "Save" : queue ? "Save & Next Lead" : "Save & Close"
      }
      wrapUp={wrapping}
      heard={after?.heard ?? null}
      attention={asking || mustAnswer}
      ask={logIntent || logging === leadId || mustAnswer}
      beforeSave={() => (byHand ? logByHand(detail) : logWaitingCall(detail))}
      manual={
        byHand
          ? {
              onWhen: (at) => {
                if (leadId) handOf(leadId).at = at;
              },
              callId: () => handCall.current?.id,
            }
          : null
      }
      again={reasked}
      onSkip={
        mustAnswer
          ? undefined
          : () => {
              // Nothing saved; in a round, on to the next lead (ph2-16).
              endQuestion(false);
              setBackFrom(null);
              setLogging(null);
              setLoggedFor(leadId);
              if (asked) setAnswered(asked.startedMs);
              if (queue && onNext && leadId) onNext(leadId);
            }
      }
      placed={placed}
      onMistake={(next) => {
        // The lead stays open as it was: the seller came to read it first.
        endQuestion();
        if (leadId && placed) void forgetCall(leadId, placed.appCallId);
        if (leadId) answeredCallFor(holdAccount, leadId);
        setBackFrom(null);
        setLogging(null);
        setLoggedFor(leadId);
        if (asked) setAnswered(asked.startedMs);
        if (next) update(next);
        // Waiting for the internet: its line says so now, so it isn't asked about again.
        else
          setLoaded((current) =>
            current?.lead.lead_id === leadId
              ? { ...current, events: withMistake(current.events, placed) }
              : current,
          );
      }}
      onKept={(answer) => {
        // No internet: the answer is safe on this phone and goes by itself, so
        // the seller goes on as after a save.
        const about = aboutCall();
        setAgain(null);
        handCall.current = null;
        endQuestion();
        if (asked) void forgetCall(asked.leadId, asked.appCallId);
        if (leadId) answeredCallFor(holdAccount, leadId);
        setBackFrom(null);
        setLogging(null);
        setLoggedFor(leadId);
        if (asked) setAnswered(asked.startedMs);
        setKeptHere({
          before: detail.lead,
          noted: answer.noted,
          at: Date.now(),
        });
        if (wrapping && leadId && !(queue && onNext && !answer.talked)) {
          setWrapDone({
            leadId,
            saved: detail,
            talked: answer.talked,
            call: after?.heard ?? null,
            about,
            kept: answer,
          });
          return;
        }
        if (queue && onNext && leadId) onNext(leadId);
      }}
      onSaved={(next) => {
        const about = aboutCall();
        setAgain(null);
        handCall.current = null;
        endQuestion();
        if (asked) void forgetCall(asked.leadId, asked.appCallId);
        if (leadId) answeredCallFor(holdAccount, leadId);
        setBackFrom(null);
        setLogging(null);
        setLoggedFor(leadId);
        if (asked) setAnswered(asked.startedMs);
        update(next);
        const talked =
          next.events.find((event) => event.kind === "result")?.connected ===
          true;
        // The wrap-up: Saved, the report on its way and Call
        // next lead; a missed call in a round goes straight on
        // to the next lead (board 1, "No answer" path).
        if (wrapping && leadId && !(queue && onNext && !talked)) {
          // The Saved screen says where the lead went, with its Undo: the
          // corner card would only repeat it (v1.93 judge round 2).
          dismissNotice(`outcome-${leadId}`);
          setWrapDone({
            leadId,
            saved: next,
            talked,
            call: after?.heard ?? null,
            about,
          });
          return;
        }
        // From Call Next, on to the list's next lead. A one-off
        // call's Save & Close closes the question and stays on
        // the lead, saved: a note or a follow-up often comes next
        // (J213; Dipak's doc R10-31: back to the screen it came
        // from).
        if (queue && onNext && leadId) onNext(leadId);
      }}
      onUndone={(back) => {
        // The lead still open shows where Undo put it.
        setLoaded((current) =>
          current?.lead.lead_id === back.lead.lead_id ? back : current,
        );
        onChanged();
      }}
    />
  ) : null;
  const callNext =
    queue && onNext && leadId ? () => onNext(leadId) : onCallNext;

  return (
    <>
      <PaneOrSheet
        inline={inline}
        framed={framed}
        open={leadId !== null}
        rowKey={leadId}
        // The Call band stays while the question waits on the lead (Back from
        // the wrap-up keeps it there, the W2 rule): only the wrap-up's own
        // screen hides it (v1.94, the real-iPhone check: it went away).
        footer={
          detail && !wrapping ? (
            <div
              className={styles.primaryDock}
              data-sheet-no-drag
              // A corner card arrives as its pill over a lead's call (Leads part 06).
              data-call-band=""
              ref={setPrimarySlot}
            />
          ) : undefined
        }
        label={detail?.lead.name ?? "Lead"}
        onClose={onClose}
        menuSlot={setMenuSlot}
      >
        {failure?.gone ? (
          // A notice or an old link to a lead that moved on: nothing to try
          // again (QA robot bbc3aca3, 1 Nov 2026).
          <Empty
            icon={ArrowRightLeft}
            title="This lead isn't on your desk any more"
            text="It was given to someone else, or deleted."
            action={{ label: "Close", onClick: onClose }}
          />
        ) : failure ? (
          <Empty
            icon={PhoneOff}
            title="This lead didn't open"
            text={failure.message}
            action={{ label: "Try again", onClick: readAgain }}
          />
        ) : detail ? (
          <>
            <ReEnquiry lead={detail.lead} />
            <LeadCard
              primarySlot={primarySlot}
              hidePrimary={wrapping || typing}
              onSkip={
                queue && onNext && leadId
                  ? () => onNext(leadId, true)
                  : undefined
              }
              round={queue ? round : null}
              stages={stages}
              menuSlot={inline ? null : menuSlot}
              onDelete={
                detail.can_assign
                  ? () =>
                      setRemoving((current) => ({
                        round: (current?.round ?? 0) + 1,
                        open: true,
                        lead: {
                          lead_id: detail.lead.lead_id,
                          name: detail.lead.name,
                        },
                      }))
                  : undefined
              }
              detail={detail}
              me={me}
              onChanged={update}
              things={openThings(detail, agreed, me?.person_id)}
              onThings={({ callId, own }) =>
                leadId ? setDoorFor({ leadId, callId, own }) : undefined
              }
              agreed={agreed}
              onTakenBack={readAgreed}
              phoneCall={phoneCall}
              intent={intent}
              shownRevision={shown?.revision ?? null}
              focusAt={focusAt}
              afterCall={
                asking || logIntent || mustAnswer ? { step: "outcome" } : null
              }
              outcome={
                questionOpen ? (
                  wrapping ? null : (
                    outcomeEl
                  )
                ) : later ? (
                  <AnswerWaits
                    call={later}
                    onAnswer={() => askAgain(holdAccount, later)}
                  />
                ) : (
                  <LogThis
                    justAdded={justAdded && !detail.lead.calls}
                    hint={after?.ask === false ? after.hint : null}
                    onOpen={() => {
                      setLeftSaving(false);
                      setLogging(leadId);
                    }}
                  />
                )
              }
            />
            {detail.can_assign && inline ? (
              <div className={deleteStyles.leadFoot}>
                <button
                  type="button"
                  className={deleteStyles.deleteLead}
                  onClick={() =>
                    setRemoving((current) => ({
                      round: (current?.round ?? 0) + 1,
                      open: true,
                      lead: {
                        lead_id: detail.lead.lead_id,
                        name: detail.lead.name,
                      },
                    }))
                  }
                >
                  <Trash2 size={15} aria-hidden="true" />
                  Delete lead
                </button>
              </div>
            ) : null}
          </>
        ) : (
          <div className={styles.sheetLoading} data-outline="">
            <LeadOpeningSkeleton />
          </div>
        )}
        {/* In the page: while it is open the page behind it is out of
            reach (lead-page-frame.tsx). */}
        {removing ? (
          <DeleteLeadsSheet
            key={removing.round}
            open={removing.open && removing.lead.lead_id === leadId}
            leads={[removing.lead]}
            onClose={() =>
              setRemoving((current) => current && { ...current, open: false })
            }
            onDeleted={() => {
              setRemoving((current) => current && { ...current, open: false });
              onClose();
              onChanged();
            }}
          />
        ) : null}
      </PaneOrSheet>
      {thingsCall && detail ? (
        <WrapUpFrame
          name={detail.lead.name}
          asking={false}
          onLater={() => leaveThings(thingsMoved.current)}
        >
          <CallThings
            key={thingsCall}
            callId={thingsCall}
            first={detail.lead.name.split(" ")[0]}
            hours={detail.work_hours ?? null}
            own={linkedThings || doorFor?.own !== false}
            onAnswered={() => {
              thingsMoved.current = true;
            }}
            onUnread={
              linkedThings
                ? undefined
                : () =>
                    notify({
                      id: "call-things",
                      tone: "error",
                      title: "Didn't open",
                      message: "Check the internet and try again.",
                      timeout: 4000,
                    })
            }
            onDone={leaveThings}
          />
        </WrapUpFrame>
      ) : wrapping && detail ? (
        <WrapUpFrame
          name={detail.lead.name}
          // Nobody talked: there is no recording to look for.
          call={after?.heard && !unanswered(after.heard) ? after.heard : null}
          line={
            after?.heard?.connected === true && !unanswered(after.heard)
              ? `Talked ${talkTime(after.heard.durationSeconds ?? 0)} · just now`
              : null
          }
          // By hand: back to the lead, nothing written. Else the question waits.
          onPutOff={companyApp && !byHand ? putOff : undefined}
          onLater={
            companyApp
              ? byHand
                ? putOff
                : undefined
              : mustAnswer
                ? undefined
                : () => {
                    setHeldKey(null);
                    setWrapLater(leadId);
                    setLeftSaving(answering);
                  }
          }
        >
          {outcomeEl}
        </WrapUpFrame>
      ) : wrapDone && wrapDone.leadId === leadId ? (
        <WrapUpFrame
          name={wrapDone.saved.lead.name}
          asking={false}
          onLater={() => setWrapDone(null)}
        >
          <WrapUpDone
            saved={wrapDone.saved}
            kept={wrapDone.kept}
            talked={wrapDone.talked}
            appCallId={wrapDone.call?.appCallId}
            reportExpected={wrapDone.saved.call_mode === "phone"}
            nextUp={
              nextUp && !callNext
                ? {
                    ...nextUp,
                    onCall: () => {
                      setWrapDone(null);
                      nextUp.onCall();
                    },
                  }
                : null
            }
            onCallNext={
              callNext
                ? () => {
                    setWrapDone(null);
                    callNext();
                  }
                : undefined
            }
            onNextTry={
              // Only what is saved, on an open lead, has a next try to move.
              !wrapDone.talked &&
              !wrapDone.kept &&
              wrapDone.saved.lead.next_action_at
                ? async (at) => {
                    const known = wrapDone.saved.lead;
                    // The phone may have written on the lead since (its call log).
                    const now =
                      loaded?.lead.lead_id === known.lead_id &&
                      loaded.lead.revision > known.revision
                        ? loaded.lead
                        : known;
                    try {
                      const next = await setFollowUp(now, at).catch(
                        async (failure: unknown) => {
                          if (
                            !(failure instanceof LeadsError) ||
                            failure.status !== 409
                          )
                            throw failure;
                          const fresh = await readLead(
                            known.lead_id,
                            undefined,
                            true,
                          );
                          return setFollowUp(fresh.lead, at);
                        },
                      );
                      update(next);
                      setWrapDone((done) =>
                        done?.leadId === known.lead_id
                          ? { ...done, saved: next }
                          : done,
                      );
                      return null;
                    } catch (failure) {
                      return failure instanceof LeadsError
                        ? failure.message
                        : "Not saved. Try again.";
                    }
                  }
                : undefined
            }
            onUndo={
              // A kept answer has nothing to undo yet: Undo comes once it is in.
              !wrapDone.kept && wrapDone.saved.undo_result
                ? () => {
                    const answer = wrapDone.saved.undo_result;
                    if (!answer) return;
                    void undoResult(wrapDone.saved.lead, answer.event_id).then(
                      (back) => {
                        setWrapDone(null);
                        setLoaded((current) =>
                          current?.lead.lead_id === back.lead.lead_id
                            ? back
                            : current,
                        );
                        onChanged();
                        // The question itself says it was taken back.
                        if (companyApp && wrapDone.about) {
                          reask(wrapDone.about);
                          return;
                        }
                        notify({
                          id: `outcome-${back.lead.lead_id}`,
                          tone: "info",
                          title: `Undone: back to ${back.lead.stage_label}`,
                          message: back.lead.name,
                          timeout: 6000,
                        });
                      },
                      (failure: unknown) =>
                        notify({
                          id: `outcome-${wrapDone.saved.lead.lead_id}`,
                          tone: "error",
                          title:
                            failure instanceof LeadsError
                              ? failure.message
                              : "Can't undo now.",
                          message: wrapDone.saved.lead.name,
                        }),
                    );
                  }
                : undefined
            }
            onBack={() => setWrapDone(null)}
          />
        </WrapUpFrame>
      ) : null}
    </>
  );
}

/** The lead as a page, or in the pane beside the list on a wide screen. */
function PaneOrSheet({
  inline,
  framed = "page",
  open,
  footer,
  label,
  onClose,
  menuSlot,
  rowKey = null,
  children,
}: {
  inline: boolean;
  framed?: "page" | "sheet";
  open: boolean;
  footer?: ReactNode;
  label: string;
  onClose: () => void;
  /** The page bar's end, where the lead puts ⋯. */
  menuSlot?: (node: HTMLElement | null) => void;
  /** The lead's id, for its row in the list. */
  rowKey?: string | null;
  children: ReactNode;
}) {
  // Beside the list too, Back closes the lead before it leaves Leads, and the
  // lead's address entry is its own (the open lead in the address).
  useBackClose(inline && open, onClose);
  // Its outline stood there first (a slow line): the lead fills it in place.
  const [settled] = useState(leadComingStands);
  // Over Home: the springy sheet, its X, its grabber and drag down to close;
  // the lead's ⋯ sits at its top beside the X.
  if (!inline && framed === "sheet")
    return (
      <Sheet
        open={open}
        label={label}
        onClose={onClose}
        footer={footer ? <div {...one(now.overFoot)}>{footer}</div> : null}
        settled={settled}
        className={styles.leadOverPage}
      >
        <div className={styles.leadOverMenu} ref={menuSlot} data-lead-over="" />
        {/* Whose lead it is, beside the ⋯ and the X on a phone, where the
            lead's own page has its bar (the card's heading is for readers). */}
        <div className={now.overBar} aria-hidden="true">
          <Avatar name={label} size={32} />
          <strong>
            <SlideText>{label}</SlideText>
          </strong>
        </div>
        {children}
      </Sheet>
    );
  // A page, not a sheet (lead page P5): one scroll, the list kept behind it.
  if (!inline)
    return (
      <LeadPageFrame
        open={open}
        footer={footer}
        label={label}
        onClose={onClose}
        menuSlot={menuSlot}
        rowKey={rowKey}
      >
        {children}
      </LeadPageFrame>
    );
  if (!open) return null;
  return (
    <section className={`${styles.leadPane} ${page.pane}`} aria-label={label}>
      <button
        type="button"
        className={styles.leadPaneClose}
        aria-label="Close this lead"
        onClick={onClose}
      >
        <X size={18} aria-hidden="true" />
      </button>
      <div className={page.paneBody}>{children}</div>
      {footer ? (
        <div className={`${styles.leadPaneDock} ${page.paneDock}`}>
          {footer}
        </div>
      ) : null}
    </section>
  );
}

/* ---------- Start calling ---------- */

export function CallingLoop({
  open,
  me,
  pipeline = null,
  onClose,
  onChanged,
}: {
  open: boolean;
  me: Me | null;
  /** The pipeline To call shows: Start calling stays in it. */
  pipeline?: string | null;
  onClose: () => void;
  onChanged: () => void;
}) {
  const calm = useDesktopUi();
  const [detail, setDetail] = useState<LeadDetail | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "done" | "error">(
    "loading",
  );
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(0);
  const [backFrom, setBackFrom] = useState<string | null>(null);
  const [heard, setHeard] = useState<NativeCall | null>(null);
  const logged = useRef("");
  // Saved "How did it go?": the recording step, then the next lead.
  const [recordingStep, setRecordingStep] = useState<string | null>(null);
  // Call mode (approved map, slice 3, 22 Oct 2026): who comes after the lead on
  // screen is read while it is open, so one tap saves and calls them.
  const [upNext, setUpNext] = useState<{
    after: string;
    lead: LeadDetail | null;
  } | null>(null);
  // The lead "Save and call <name>" opened: its card places the call once.
  const [dialing, setDialing] = useState<string | null>(null);

  // The page gives each opening a new key, so a round starts at zero, loading,
  // and keeps the pipeline it opened with.
  const inPipeline = useRef(pipeline);
  const load = useCallback(
    (signal?: AbortSignal) => {
      (calm
        ? readNext(undefined, signal, inPipeline.current, true)
        : readNext(undefined, signal, inPipeline.current)
      )
        .then((next) => {
          setDetail(next);
          setState(next ? "ready" : "done");
        })
        .catch((reason: unknown) => {
          if (signal?.aborted) return;
          setError(
            reason instanceof LeadsError
              ? reason.message
              : "The next lead didn't load.",
          );
          setState("error");
        });
    },
    [calm],
  );

  const loadNext = () => {
    setRecordingStep(null);
    setState("loading");
    load();
  };

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [open, load]);

  const current =
    open && state === "ready" ? (detail?.lead.lead_id ?? null) : null;
  useEffect(() => {
    if (!current) return;
    const controller = new AbortController();
    (calm
      ? readNext(current, controller.signal, inPipeline.current, true)
      : readNext(current, controller.signal, inPipeline.current)
    )
      .then((lead) => setUpNext({ after: current, lead }))
      .catch(() => undefined);
    return () => controller.abort();
  }, [current, calm]);
  // Unknown yet (still reading), nobody, or the next lead.
  const following =
    upNext && upNext.after === current ? upNext.lead : undefined;
  useCallReturn(current, (seconds) => {
    if (!current) return;
    setBackFrom(current);
    logPhoneCall(current, seconds)
      .then((next) => {
        setDetail(next);
        onChanged();
      })
      .catch(() => undefined);
  });

  usePhoneAppCall(current, (call) => {
    setHeard(call);
    const key = `${call.leadId}:${call.startedMs}`;
    if (logged.current !== key) {
      logged.current = key;
      setBackFrom(call.leadId);
      logPhoneCall(
        call.leadId,
        talkSeconds(call),
        call.appCallId,
        call.appCallId ? call.startedMs : undefined,
      )
        .then((next) => {
          setDetail(next);
          onChanged();
        })
        .catch(() => undefined);
    }
  });
  const phoneCall = heard && heard.leadId === current ? heard : null;
  // A phone call with a recording: Save leads to the recording step first.
  const recordingFirst = detail?.call_mode === "phone" && !!phoneCall;

  return (
    <Sheet open={open} label="Start calling" onClose={onClose}>
      <div className={styles.loopHead}>
        <span className={styles.loopTitle}>Calling</span>
        <span className={styles.hint}>
          {done ? `${done} done this round · ` : ""}One lead at a time. Call,
          then say how it went to get the next one.
        </span>
      </div>
      {state === "loading" ? (
        <div className={styles.sheetLoading} aria-busy="true">
          Finding your next lead…
        </div>
      ) : state === "done" ? (
        <Empty
          icon={CheckCircle2}
          title={
            done ? "That's everyone due right now" : "Nobody to call right now"
          }
          text="New leads and follow-ups appear here as soon as they're due."
          action={{ onClick: onClose, label: "Back to my desk" }}
        />
      ) : state === "error" || !detail ? (
        <Empty
          icon={PhoneOff}
          title="The next lead didn't load"
          text={error ?? undefined}
          action={{ onClick: loadNext, label: "Try again" }}
        />
      ) : (
        <LeadCard
          key={detail.lead.lead_id}
          detail={detail}
          me={me}
          phoneCall={phoneCall}
          intent={dialing === detail.lead.lead_id ? "call" : null}
          onChanged={(next) => {
            setDetail(next);
            onChanged();
          }}
          afterCall={
            recordingStep === detail.lead.lead_id
              ? { step: "recording", onNext: loadNext }
              : backFrom === detail.lead.lead_id
                ? { step: "outcome" }
                : null
          }
          outcome={
            <CallOutcome
              key={`${detail.lead.lead_id}-${detail.lead.revision}-${phoneCall?.startedMs ?? 0}`}
              detail={detail}
              submitLabel={
                recordingFirst
                  ? "Save and next lead"
                  : following
                    ? `Save and call ${following.lead.name.split(" ")[0]}`
                    : following === null
                      ? "Save and finish"
                      : "Save and next lead"
              }
              heard={phoneCall}
              attention={
                backFrom === detail.lead.lead_id &&
                phoneCall?.connected !== false
              }
              beforeSave={() => logWaitingCall(detail)}
              upNext={
                following ? (
                  <p className={styles.upNextLine}>
                    Next: <strong>{following.lead.name}</strong> ·{" "}
                    {whyLine(following.lead)}
                  </p>
                ) : following === null ? (
                  <p className={styles.upNextLine}>
                    Nobody else is due after this one.
                  </p>
                ) : null
              }
              placed={phoneCall}
              onKept={() => {
                // Safe on this phone: the round goes on.
                if (phoneCall)
                  void forgetCall(phoneCall.leadId, phoneCall.appCallId);
                setBackFrom(null);
                setDone((value) => value + 1);
                onChanged();
                if (following) {
                  setRecordingStep(null);
                  setDetail(following);
                  setDialing(following.lead.lead_id);
                } else if (following === null) setState("done");
                else loadNext();
              }}
              onMistake={(saved) => {
                if (phoneCall)
                  void forgetCall(phoneCall.leadId, phoneCall.appCallId);
                setHeard(null);
                setBackFrom(null);
                if (saved) setDetail(saved);
                onChanged();
              }}
              onSaved={(saved) => {
                if (phoneCall)
                  void forgetCall(phoneCall.leadId, phoneCall.appCallId);
                setBackFrom(null);
                setDone((value) => value + 1);
                onChanged();
                // A phone call with a recording to analyse: that step first.
                if (saved.call_mode === "phone" && phoneCall) {
                  setDetail(saved);
                  setRecordingStep(saved.lead.lead_id);
                } else if (following) {
                  // The tap that saved is the tap that calls the next lead.
                  setRecordingStep(null);
                  setDetail(following);
                  setDialing(following.lead.lead_id);
                } else if (following === null) setState("done");
                else loadNext();
              }}
              onStop={
                recordingFirst
                  ? undefined
                  : () => {
                      setBackFrom(null);
                      setDone((value) => value + 1);
                      onChanged();
                      onClose();
                    }
              }
            />
          }
        />
      )}
    </Sheet>
  );
}

export { Sheet };
