"use client";

/**
 * The wrap-up screen after a call (round-2 board 1, the owner's pick B, 20 Nov 2026):
 * a focused screen of its own instead of a card loose on the lead page, so nothing
 * floats over it and the page's own buttons don't peek above it. First "How did the
 * call go?" (We talked, or Not connected, which saves in its own tap), then after a talk
 * "What happens next?" (CallOutcome, wrapUp), then "Saved" with the report on its way,
 * or the next try, and "Call next lead". The 19 Nov rules stay: while a call this phone placed waits for its answer
 * there is no way out but answering, and no "I didn't call" (lead-sheet.tsx); a call
 * placed by accident is one of the answers, "Called by mistake" (19 Dec 2026).
 *
 * A phone shows it full screen; a computer shows it as a centred white card over the
 * page. v1.93 (22 Nov 2026): one back arrow, the frame's: on step 2 it goes back to
 * step 1 (WrapBack), on step 1 back to the lead (absent while it must be answered).
 */
import { CheckCircle2, ChevronLeft, PhoneCall } from "lucide-react";
import Link from "next/link";
import {
  createContext,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { storyPath } from "../analysis-routes";
import { Avatar } from "../ui/kit";
import { CombinedCheckin } from "../ask-dipak/combined-checkin";
import { readyInWords } from "../calls/ready-state";
import { PROCESSING_STEPS } from "../processing-steps";
import { VoiceMark, type VoiceMarkState } from "../voice-stage/voice-mark";
import {
  CaptureRepair,
  knownReason,
  trackFor,
  watchCapture,
  type Track,
} from "./auto-capture-state";
import { ChangeNextTry } from "./not-connected";
import { when, type LeadDetail } from "./leads-client";
import type { KeptAnswer } from "./lead-sheet";
import styles from "./wrap-up.module.css";
import { useWorkspaceAccess } from "../workspace-access";
import { useCompanyApp } from "../company-app";
import { useCompanyArea } from "../company-areas";
import { useBackClose } from "../ui/back-close";
import { CallNextUp, type NextUp } from "./next-up";
import { missedWord } from "./missed-word";
import { AfterCallRecording } from "./after-call-recording";
import type { NativeCall } from "./native-phone";
import { useReportStep, type ReportStep } from "./report-step";

/** Step 2 hands the frame its way back to step 1 (null on step 1). */
export const WrapBack = createContext<
  ((back: (() => void) | null) => void) | null
>(null);

type WrapUpFrameProps = {
  /** Still asking (not the Saved screen). */
  asking?: boolean;
  /** The exact call being answered; absent for manual/browser wrap-ups. */
  call?: NativeCall | null;
  /** The lead's name, at the top: whose call this is. */
  name: string;
  /** "Talked 4 min 12 s · just now", when the phone said. */
  line?: string | null;
  /** Back to the lead with the question on it; absent while it must be answered. */
  onLater?: () => void;
  /** "Later" (the company app): the question waits on the lead and on Home. The
   *  phone's Back does the same. */
  onPutOff?: () => void;
  children: ReactNode;
};

/** Where the screen is put: over a lead opened as a sheet (Home), in that
 *  sheet, else in the page. The browser draws an open sheet over the whole page
 *  and lets nothing outside it be tapped: put in the page, the question stood
 *  behind the lead, unseen (24 Dec 2026). */
const placeFor = (): HTMLElement =>
  document
    .querySelector("[data-lead-over]")
    ?.closest<HTMLDialogElement>("dialog[open]") ?? document.body;

/** Closed: focus goes back to what opened it. That is gone while the question
 *  is open ("Log a call"), so to the one in its place, else the lead's bar. */
function backToPage(from: Element | null) {
  const now = document.activeElement;
  if (now && now !== document.body) return;
  const to =
    from instanceof HTMLElement && from.isConnected && from !== document.body
      ? from
      : (document.querySelector<HTMLElement>(
          '[data-sx-feature="lead_log_call"]',
        ) ??
        document.querySelector<HTMLElement>(
          "[data-lead-page] button, dialog[open] button",
        ));
  to?.focus({ preventScroll: true });
}

export function WrapUpFrame(props: WrapUpFrameProps) {
  const [place, setPlace] = useState<HTMLElement | null>(null);
  // Looked for once this is in the page, before anything is painted: the
  // lead's sheet, drawn before this one, is open by then.
  const find = useCallback((node: HTMLElement | null) => {
    if (node) setPlace(placeFor());
  }, []);
  return place ? (
    <WrapUpScreen {...props} place={place} />
  ) : (
    <span ref={find} hidden />
  );
}

function WrapUpScreen({
  name,
  line,
  onLater,
  onPutOff,
  asking = true,
  call = null,
  children,
  place,
}: WrapUpFrameProps & { place: HTMLElement }) {
  const box = useRef<HTMLDivElement>(null);
  const scrim = useRef<HTMLDivElement>(null);
  // In a sheet it is a popover, as the corner's cards are there: over the
  // sheet and as large as the phone, whatever the sheet's own size.
  const over = place !== document.body;
  useLayoutEffect(() => {
    if (!over) return;
    try {
      scrim.current?.showPopover();
      // The corner's cards ("Not saved", Undo) stay over it, as in the page:
      // of two popovers the one shown last is on top.
      const cards = place.querySelector<HTMLElement>("[data-notice-stack]");
      if (cards?.matches(":popover-open")) {
        cards.hidePopover();
        cards.showPopover();
      }
    } catch {
      // Without popovers it still covers the sheet.
    }
  }, [over, place]);
  const [back, setBack] = useState<(() => void) | null>(null);
  const register = useCallback(
    (next: (() => void) | null) => setBack(() => next),
    [],
  );
  // The page behind stays still while this is up (bug 172: the page behind
  // an open sheet scrolled).
  useEffect(() => {
    const root = document.documentElement;
    const was = root.style.overflow;
    const from = document.activeElement;
    root.style.overflow = "hidden";
    box.current
      ?.querySelector<HTMLElement>("button:not([disabled])")
      ?.focus({ preventScroll: true });
    return () => {
      root.style.overflow = was;
      // Once the lead's foot, with "Log a call", is back.
      window.requestAnimationFrame(() => backToPage(from));
    };
  }, []);
  // The answer tapped goes with its step: the keyboard stays on this screen,
  // not on the page under it.
  useEffect(() => {
    if (document.activeElement === document.body)
      box.current?.focus({ preventScroll: true });
  });
  // With the phone's keyboard up the screen fits what is still seen (the
  // visual viewport), so Save rides just above the keyboard (v1.94, the
  // real-iPhone check: typing in "What did they say?" put Save under Safari's
  // keyboard bar). Without a keyboard it is the whole window again.
  useEffect(() => {
    const view = window.visualViewport;
    const layer = scrim.current;
    if (!view || !layer) return;
    const follow = () => {
      const keyboard = window.innerHeight - view.height > 80;
      layer.style.top = keyboard ? `${Math.round(view.offsetTop)}px` : "";
      layer.style.height = keyboard ? `${Math.round(view.height)}px` : "";
      layer.style.bottom = keyboard ? "auto" : "";
      if (!keyboard) return;
      // The field being typed in stays in sight above Save.
      const field = document.activeElement;
      if (field instanceof HTMLElement && layer.contains(field))
        field.scrollIntoView?.({ block: "nearest" });
    };
    follow();
    view.addEventListener("resize", follow);
    view.addEventListener("scroll", follow);
    return () => {
      view.removeEventListener("resize", follow);
      view.removeEventListener("scroll", follow);
    };
  }, []);
  const onBack = back ?? onLater;
  const leave = onPutOff ?? onLater;
  useBackClose(useCompanyApp() && !!leave, () => leave?.());
  return createPortal(
    <div
      ref={scrim}
      className={styles.scrim}
      popover={over ? "manual" : undefined}
      // While it asks, the corner's news waits (notice-center.tsx); once
      // saved, the "Moved to" card with its Undo shows.
      data-after-call={asking ? "" : undefined}
      data-wrap-up=""
    >
      <div
        ref={box}
        tabIndex={-1}
        className={styles.screen}
        role="dialog"
        aria-modal="true"
        aria-label={`After the call with ${name}`}
      >
        <header className={styles.head}>
          {onBack ? (
            <button
              type="button"
              className={styles.later}
              aria-label={back ? "Change how it went" : `Back to ${name}`}
              data-sx-feature={back ? "wrap_up_back_step" : "wrap_up_later"}
              onClick={onBack}
            >
              <ChevronLeft size={22} aria-hidden="true" />
            </button>
          ) : null}
          <Avatar name={name} size={44} />
          <span className={styles.who}>
            <strong>{name}</strong>
            {line ? <small>{line}</small> : null}
          </span>
          {onPutOff ? (
            <button
              type="button"
              className={styles.putOff}
              data-sx-feature="wrap_up_put_off"
              onClick={onPutOff}
            >
              Later
            </button>
          ) : null}
        </header>
        <WrapBack.Provider value={register}>
          <div className={styles.body}>
            {asking && call ? <AfterCallRecording call={call} /> : null}
            {children}
          </div>
        </WrapBack.Provider>
      </div>
    </div>,
    place,
  );
}

/**
 * Where the report of the call just saved is, in one line and what goes with
 * it (22 Dec 2026): the recording found, sent, heard, then the report. Said
 * only as far as this screen knows it: the phone and the server name the
 * recording's way, and the server the step and the time left. No recording
 * coming: the reason the phone gives, its one button beside it (CaptureRepair).
 */
export function reportSaid(
  track: Track | null,
  first: string,
  step: ReportStep | null = null,
): { title: string; line: string | null; voice: VoiceMarkState } {
  const rest = (title: string, line: string | null = null) =>
    ({ title, line, voice: "rest" }) as const;
  if (track?.cancelled)
    return rest(
      "Recording kept on your phone",
      "This recording won't be uploaded, so there is no report for this call.",
    );
  if (track?.noRecorder)
    return rest(
      "This phone has no call recorder",
      "Attach a recording to get a report for this call.",
    );
  if (track?.manualPick)
    return rest(
      "Choose the recording for this call",
      "More than one file matched. Add the right one to get a report.",
    );
  if (!track || track.done < 0) return rest("Checking for the recording");
  if (track.recording === "waiting") return rest("Looking for the recording");
  if (track.done >= 6 || step?.state === "ready")
    return {
      title: "Your call report is ready",
      line: `On ${first}'s page and in Reports.`,
      voice: "done",
    };
  if (track.ended && track.recording === "arrived")
    return {
      title: "This call was short",
      line: "A short call gets its transcript and lead details, not a report.",
      voice: "done",
    };
  // The phone says why none is coming: in its words, its button beside them.
  if (track.done === 0 && track.fix && track.recording !== "not found")
    return rest(track.label);
  if (track.recording === "not found" || track.done === 0)
    return rest(
      "No recording for this call",
      `So there is no report yet. You can add the recording on ${first}'s page.`,
    );
  if (track.done === 2)
    return track.stuck
      ? rest("Recording upload is paused", track.label)
      : rest("Recording queued for upload");
  if (track.done >= 4) {
    if (track.stuck || step?.state === "stopped")
      return rest(
        "The report isn't finished",
        `The call is saved. You can open it from ${first}'s page.`,
      );
    // The step in the words of the call's own screen.
    const at = step?.step == null ? null : PROCESSING_STEPS[step.step];
    return {
      title: at?.headline ?? "Your call report is on its way",
      line: step?.etaSeconds != null ? readyInWords(step.etaSeconds) : null,
      voice: "working",
    };
  }
  return track.stuck
    ? rest("Recording upload is paused", track.label)
    : { title: "Recording found", line: "Sending it now", voice: "working" };
}

/** The report of the call just saved, from the phone and the server. */
function ReportOnItsWay({
  eventId,
  first,
}: {
  eventId: string | null;
  first: string;
}) {
  const access = useWorkspaceAccess();
  const identity =
    access?.status === "ready" && access.authenticated && access.context
      ? `${access.context.tenantId}:${access.context.personId}`
      : null;
  const [shown, setShown] = useState<{
    eventId: string;
    identity: string | null;
    track: Track | null;
    submission: string | null;
    /** The server expects no recording of this call. */
    none: boolean;
  } | null>(null);
  useEffect(() => {
    if (!eventId) return;
    return watchCapture(
      eventId,
      (evidence) => {
        const track = trackFor(
          evidence.native,
          evidence.server,
          evidence.unavailable,
          evidence.recorder,
          evidence.folder,
        );
        setShown({
          eventId,
          identity,
          track:
            (track?.recording === "waiting" && !evidence.native
              ? knownReason(evidence.folder, evidence.server)
              : null) ?? track,
          submission: evidence.server?.submission_id ?? null,
          none: !track && evidence.server?.recording_expected === false,
        });
      },
      identity,
    );
  }, [eventId, identity]);
  const mine = shown?.eventId === eventId && shown?.identity === identity;
  const track = mine ? shown.track : null;
  // Its step is asked only while the server is making the report.
  const making = track?.done === 4 && !track.stuck;
  const step = useReportStep(making && mine ? shown.submission : null);
  // Nothing to say of a report that was never coming.
  if (mine && shown.none) return null;
  return (
    <CallReportProgress
      track={track}
      first={first}
      step={step}
      submission={mine ? shown.submission : null}
    />
  );
}

/** Read-only presenter, also used by synthetic review fixtures. The words
 *  change in their own place: a title and one line, whatever is said. */
export function CallReportProgress({
  track,
  first,
  step = null,
  submission = null,
}: {
  track: Track | null;
  first: string;
  step?: ReportStep | null;
  /** The call's own id: its report opens from here once it is ready. */
  submission?: string | null;
}) {
  const said = reportSaid(track, first, step);
  const ready = track?.done === 6 || step?.state === "ready";
  return (
    <div className={styles.report} role="status" data-voice={said.voice}>
      <VoiceMark state={said.voice} className={styles.reportVoice} />
      <span className={styles.reportWords}>
        <strong key={said.title}>{said.title}</strong>
        {said.line ? <small key={said.line}>{said.line}</small> : null}
        <CaptureRepair
          fix={
            ready || track?.cancelled
              ? undefined
              : track?.manualPick && track.target
                ? { label: "Attach a recording", attach: track.target }
                : track?.fix
          }
          target={track?.target}
          analyse={track?.analyse}
        />
        {ready && submission ? (
          <Link
            className={styles.openReport}
            data-sx-feature="wrap_up_open_report"
            href={storyPath(submission)}
          >
            Open report
          </Link>
        ) : null}
      </span>
    </div>
  );
}

/** After Save: where the lead went, the report on its way, and Call next lead.
 *  Without internet the answer is safe on this phone: what was answered, and
 *  that it goes by itself; Call next lead works the same. */
export function WrapUpDone({
  saved,
  kept,
  talked,
  reportExpected,
  appCallId,
  onCallNext,
  nextUp = null,
  onNextTry,
  onUndo,
  onBack,
}: {
  saved: LeadDetail;
  /** Who is next: the button names them and dials at once. */
  nextUp?: NextUp | null;
  /** The answer waits on this phone: `saved` is the lead as it was. */
  kept?: KeptAnswer;
  /** Another time for a missed call's next try, saved on its own; what went
   *  wrong, or null. */
  onNextTry?: (at: Date) => Promise<string | null>;
  /** Take the answer back, while the server allows it (the corner card's Undo, here). */
  onUndo?: () => void;
  talked: boolean;
  /** Show recording and report status for the saved phone call. */
  reportExpected: boolean;
  appCallId?: string;
  onCallNext?: () => void;
  onBack: () => void;
}) {
  const limited = !!useCompanyArea();
  const companyApp = useCompanyApp();
  const first = saved.lead.name.split(" ")[0] ?? saved.lead.name;
  // The same words with and without internet (the company app): what was
  // answered, then the next try.
  const missed = saved.events.find(
    (event) => event.kind === "result" && !event.answer_undone,
  )?.reason;
  const answered =
    companyApp && !talked && !kept
      ? missedWord(missed ?? null)
      : saved.lead.stage_label;
  const [changing, setChanging] = useState(false);
  // The call just saved: the newest call on the lead's history.
  const callId =
    saved.events.find(
      (event) =>
        event.kind === "call" &&
        event.event_id &&
        (!appCallId || event.app_call_id === appCallId),
    )?.event_id ?? null;
  return (
    <section className={styles.done} aria-labelledby="wrap-up-done">
      <CheckCircle2 className={styles.doneMark} size={40} aria-hidden="true" />
      <h3 id="wrap-up-done" className={styles.doneTitle}>
        {kept?.held
          ? "Keep Sales XRay open"
          : kept
            ? "Saved on this phone"
            : "Saved"}
      </h3>
      <p className={styles.doneLine}>
        {kept
          ? `${kept.what}${kept.next ? ` · next ${companyApp && !talked ? "try" : "call"} ${when(kept.next)}` : ""}`
          : `${answered}${
              saved.lead.next_action_at
                ? ` · next ${talked ? "call" : "try"} ${when(saved.lead.next_action_at)}`
                : ""
            }`}
        {onNextTry && !changing ? (
          <button
            type="button"
            className={styles.undo}
            data-sx-feature="wrap_up_change_next_try"
            onClick={() => setChanging(true)}
          >
            Change
          </button>
        ) : null}
        {onUndo ? (
          <button
            type="button"
            className={styles.undo}
            data-sx-feature="wrap_up_undo"
            onClick={onUndo}
          >
            Undo
          </button>
        ) : null}
      </p>
      {onNextTry && changing ? (
        <ChangeNextTry
          hours={saved.work_hours ?? null}
          onSet={async (at) => {
            const said = await onNextTry(at);
            if (said === null) setChanging(false);
            return said;
          }}
        />
      ) : null}
      {kept ? (
        <p className={styles.doneNote}>
          {kept.held
            ? "This phone couldn't store your answer. It goes as soon as there is internet."
            : "It goes to Sales XRay as soon as there is internet."}
        </p>
      ) : null}
      {talked && reportExpected && !kept && !limited ? (
        <ReportOnItsWay eventId={callId} first={first} />
      ) : null}
      {/* Dipak's question on the seller's pinned skills, after the call's own
          answers are saved, and skippable (owner approved the timing on the
          live bench, 12 Dec 2026: "screen te skippable asuu shakataat but ...
          call namtaracaa tyaacyaanamtar aalam paahije"). */}
      {talked && callId && !kept ? (
        <CombinedCheckin key={callId} callId={callId} />
      ) : null}
      <div className={styles.doneActions}>
        {nextUp?.lead ? (
          <CallNextUp next={nextUp} className={styles.primary} />
        ) : null}
        {onCallNext ? (
          <button
            type="button"
            className={styles.primary}
            data-sx-feature="wrap_up_call_next"
            onClick={onCallNext}
          >
            <PhoneCall size={20} aria-hidden="true" />
            Call next lead
          </button>
        ) : null}
        <button
          type="button"
          className={
            onCallNext || nextUp?.lead ? styles.secondary : styles.primary
          }
          data-sx-feature="wrap_up_back"
          onClick={onBack}
        >
          Back to {first}
        </button>
      </div>
    </section>
  );
}
