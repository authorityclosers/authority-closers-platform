"use client";

/**
 * The wrap-up screen after a call (round-2 board 1, the owner's pick B, 20 Nov 2026):
 * a focused screen of its own instead of a card loose on the lead page, so nothing
 * floats over it and the page's own buttons don't peek above it. Step 1 is "How did
 * the call go?" (four big answers and a real "I didn't call"), step 2 "What happens
 * next?" (CallOutcome, wrapUp), then "Saved" with the report on its way and "Call next
 * lead". The 19 Nov rules stay: while a call this phone placed waits for its answer
 * there is no way out but answering, and no "I didn't call" (lead-sheet.tsx); a call
 * placed by accident is one of the answers, "Called by mistake" (19 Dec 2026).
 *
 * A phone shows it full screen; a computer shows it as a centred white card over the
 * page. v1.93 (22 Nov 2026): one back arrow, the frame's: on step 2 it goes back to
 * step 1 (WrapBack), on step 1 back to the lead (absent while it must be answered).
 */
import {
  CheckCircle2,
  ChevronLeft,
  CircleCheck,
  CircleDashed,
  FileText,
  LoaderCircle,
  PhoneCall,
} from "lucide-react";
import {
  createContext,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { Avatar } from "../ui/kit";
import { CombinedCheckin } from "../ask-dipak/combined-checkin";
import {
  CaptureRepair,
  trackFor,
  watchCapture,
  type Track,
} from "./auto-capture-state";
import { when, type LeadDetail } from "./leads-client";
import type { KeptAnswer } from "./lead-sheet";
import styles from "./wrap-up.module.css";
import { useWorkspaceAccess } from "../workspace-access";
import { AfterCallRecording } from "./after-call-recording";
import type { NativeCall } from "./native-phone";

/** Step 2 hands the frame its way back to step 1 (null on step 1). */
export const WrapBack = createContext<
  ((back: (() => void) | null) => void) | null
>(null);

export function WrapUpFrame({
  name,
  line,
  onLater,
  asking = true,
  call = null,
  children,
}: {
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
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const scrim = useRef<HTMLDivElement>(null);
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
    root.style.overflow = "hidden";
    box.current
      ?.querySelector<HTMLElement>("button:not([disabled])")
      ?.focus({ preventScroll: true });
    return () => {
      root.style.overflow = was;
    };
  }, []);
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
  if (typeof document === "undefined") return null;
  const onBack = back ?? onLater;
  return createPortal(
    <div
      ref={scrim}
      className={styles.scrim}
      // While it asks, the corner's news waits (notice-center.tsx); once
      // saved, the "Moved to" card with its Undo shows.
      data-after-call={asking ? "" : undefined}
      data-wrap-up=""
    >
      <div
        ref={box}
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
        </header>
        <WrapBack.Provider value={register}>
          <div className={styles.body}>
            {asking && call ? <AfterCallRecording call={call} /> : null}
            {children}
          </div>
        </WrapBack.Provider>
      </div>
    </div>,
    document.body,
  );
}

type Row = { label: string; state: "done" | "now" | "wait" };

/**
 * The report's way, said only as far as this screen can know it (v1.93): the
 * recording found, uploaded, then read (about 2 minutes). Nothing known yet (a
 * computer, or the phone not asked yet): one plain line. No recording: said so.
 */
export function reportRows(
  track: Track | null,
  first: string,
): { title: string; rows: Row[]; line: string | null } {
  const onItsWay = "Your call report is on its way";
  const reading = "Reading the call · about 2 min";
  if (track?.cancelled)
    return {
      title: "Recording kept on your phone",
      rows: [],
      line: "This recording won't be uploaded, so there is no report for this call.",
    };
  if (track?.noRecorder)
    return {
      title: "This phone has no call recorder",
      rows: [],
      line: "Attach a recording to get a report for this call.",
    };
  if (track?.manualPick)
    return {
      title: "Choose the recording for this call",
      rows: [],
      line: `More than one file matched. Add the right recording on ${first}'s page to get a report.`,
    };
  if (!track || track.done < 0 || track.recording === "waiting")
    return {
      title: "Tap Analyse to get the report",
      rows: [],
      line: `Open the recording on ${first}'s page to start analysis.`,
    };
  if (track.done >= 6)
    return {
      title: "Your call report is ready",
      rows: [
        { label: "Recording found", state: "done" },
        { label: "Uploaded", state: "done" },
        { label: "Report ready", state: "done" },
      ],
      line: `On ${first}'s page and in Reports.`,
    };
  if (track.ended && track.recording === "arrived")
    return {
      title: "This call was short",
      rows: [
        { label: "Recording found", state: "done" },
        { label: "Uploaded", state: "done" },
      ],
      line: "A short call gets its transcript and lead details, not a report.",
    };
  if (track.recording === "not found" || (track.done === 0 && track.fix))
    return {
      title: "No recording for this call",
      rows: [],
      line: `So there is no report yet. You can add the recording on ${first}'s page.`,
    };
  if (track.done === 2)
    return {
      title: track.stuck
        ? "Recording upload is paused"
        : "Recording queued for upload",
      rows: [],
      line: track.stuck ? track.label : null,
    };
  if (track.done >= 4)
    return {
      title: onItsWay,
      rows: [
        { label: "Recording found", state: "done" },
        { label: "Uploaded", state: "done" },
        { label: reading, state: "now" },
      ],
      line: null,
    };
  return {
    title: onItsWay,
    rows: [
      { label: "Recording found", state: "done" },
      { label: track.stuck ? track.label : "Uploading", state: "now" },
      { label: reading, state: "wait" },
    ],
    line: null,
  };
}

/** The report's rows for the call just saved, from the phone and the server. */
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
  } | null>(null);
  useEffect(() => {
    if (!eventId) return;
    return watchCapture(
      eventId,
      (evidence) =>
        setShown({
          eventId,
          identity,
          track: trackFor(
            evidence.native,
            evidence.server,
            evidence.unavailable,
            evidence.recorder,
            evidence.folder,
          ),
        }),
      identity,
    );
  }, [eventId, identity]);
  const track =
    shown?.eventId === eventId && shown?.identity === identity
      ? shown.track
      : null;
  return <CallReportProgress track={track} first={first} />;
}

/** Read-only presenter, also used by synthetic review fixtures. */
export function CallReportProgress({
  track,
  first,
}: {
  track: Track | null;
  first: string;
}) {
  const said = reportRows(track, first);
  return (
    <div className={styles.report} role="status">
      <span className={styles.reportIcon}>
        <FileText size={20} aria-hidden="true" />
      </span>
      <span className={styles.reportWords}>
        <strong>{said.title}</strong>
        {said.rows.length ? (
          <ul className={styles.reportRows}>
            {said.rows.map((row) => (
              <li key={row.label} data-state={row.state}>
                {row.state === "done" ? (
                  <CircleCheck size={18} aria-hidden="true" />
                ) : row.state === "now" ? (
                  <LoaderCircle size={18} aria-hidden="true" />
                ) : (
                  <CircleDashed size={18} aria-hidden="true" />
                )}
                {row.label}
              </li>
            ))}
          </ul>
        ) : null}
        {said.line ? <small>{said.line}</small> : null}
        <CaptureRepair
          fix={track?.noRecorder ? track.fix : undefined}
          target={track?.target}
        />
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
  onUndo,
  onBack,
}: {
  saved: LeadDetail;
  /** The answer waits on this phone: `saved` is the lead as it was. */
  kept?: KeptAnswer;
  /** Take the answer back, while the server allows it (the corner card's Undo, here). */
  onUndo?: () => void;
  talked: boolean;
  /** Show recording and report status for the saved phone call. */
  reportExpected: boolean;
  appCallId?: string;
  onCallNext?: () => void;
  onBack: () => void;
}) {
  const first = saved.lead.name.split(" ")[0] ?? saved.lead.name;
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
        {kept ? "Saved on this phone" : "Saved"}
      </h3>
      <p className={styles.doneLine}>
        {kept
          ? `${kept.what}${kept.next ? ` · next call ${when(kept.next)}` : ""}`
          : `${saved.lead.stage_label}${
              saved.lead.next_action_at
                ? ` · next call ${when(saved.lead.next_action_at)}`
                : ""
            }`}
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
      {kept ? (
        <p className={styles.doneNote}>
          It goes to Sales XRay as soon as there is internet.
        </p>
      ) : null}
      {talked && reportExpected && !kept ? (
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
          className={onCallNext ? styles.secondary : styles.primary}
          data-sx-feature="wrap_up_back"
          onClick={onBack}
        >
          Back to {first}
        </button>
      </div>
    </section>
  );
}
