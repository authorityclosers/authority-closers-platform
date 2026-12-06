"use client";

/**
 * The lead's booked meeting (Lead OS): when, how, Join. It happened (the lead
 * moves to the meeting-held stage, with the next follow-up), Reschedule (the
 * same meeting moves; its history keeps the old time), or Didn't happen
 * (missed or cancelled, and where the lead stands now).
 */

import {
  CalendarClock,
  Video,
  MoreHorizontal,
  CalendarPlus,
  MessageCircle,
  Download,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { notify } from "../../notice-center";
import { retryHome } from "../../dashboard/home-load";
import { tick } from "../../ui/haptics";
import { Button, kitStyles } from "../../ui/kit";
import { Sheet } from "../../ui/sheet";
import { LeadsError, when, type LeadDetail } from "../leads-client";
import {
  EMPTY_MEETING,
  MeetingBlock,
  NcReasonBlock,
  NoteBlock,
  WhenBlock,
  capital,
  meetingReady,
  meetingStart,
  whenOf,
  type MeetingDraft,
  type WhenPick,
} from "./blocks";
import {
  meetingCalendar,
  meetingDone,
  meetingNotHeld,
  scheduleMeeting,
  type MeetingView,
} from "./pipeline-client";
import styles from "./pipeline.module.css";
import visit from "./visit-card.module.css";
import { displayName } from "../../display-name";
import {
  CANCEL_REASONS,
  VISIT_OUTCOMES,
  buyerVisitText,
  buyerWhatsApp,
  visitUrgency,
} from "./visit-tools";

type Mode = "done" | "move" | "not_held" | "tools" | null;

export function meetingLine(
  meeting: Pick<MeetingView, "starts_at" | "mode_label">,
) {
  return `${capital(when(meeting.starts_at))} · ${meeting.mode_label}`;
}

type Props = { detail: LeadDetail; onChanged: (next: LeadDetail) => void };
export function MeetingCard(props: Props) {
  return (
    <VisitCard
      key={`${props.detail.lead.lead_id}:${props.detail.meeting?.meeting_id ?? "none"}`}
      {...props}
    />
  );
}
function VisitCard({ detail, onChanged }: Props) {
  const meeting = detail.meeting;
  const [mode, setMode] = useState<Mode>(null);
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const [note, setNote] = useState("");
  const [pick, setPick] = useState<WhenPick | null>(null);
  const [custom, setCustom] = useState("");
  const [draft, setDraft] = useState<MeetingDraft>(EMPTY_MEETING);
  const [status, setStatus] = useState<"missed" | "cancelled">("missed");
  const [step, setStep] = useState<string | null>(null);
  const [ncReason, setNcReason] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<string | null>(null);
  const [cancelReason, setCancelReason] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [calendar, setCalendar] = useState<{
    ics: string;
    google_url: string;
  } | null>(null);
  const [calendarBusy, setCalendarBusy] = useState(false);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  if (!meeting) return null;
  const urgency = visitUrgency(meeting.starts_at, now);
  const share = buyerWhatsApp(
    detail.phone,
    buyerVisitText(meeting, displayName(detail.lead.name)),
  );
  const cancellation = buyerWhatsApp(
    detail.phone,
    buyerVisitText(meeting, displayName(detail.lead.name), true),
  );
  const completionStages = (detail.moves ?? []).filter(
    (move) =>
      move.group === "active" &&
      !move.needs.includes("meeting") &&
      !move.needs.includes("nc_reason"),
  );
  const defaultCompletion = completionStages.find(
    (move) => move.milestone === "appointment_done",
  );
  const lead = detail.lead;
  // Where it can go when the meeting didn't happen: open stages, not the held one.
  const where = (detail.moves ?? []).filter(
    (move) =>
      move.group === "active" &&
      move.milestone !== "appointment_done" &&
      !move.needs.includes("meeting"),
  );
  const chosen = where.find((move) => move.step === step) ?? null;
  const at = whenOf(pick, custom);

  const open = (next: Mode) => {
    setStatus("missed");
    setNote("");
    setPick(null);
    setCustom("");
    setStep(null);
    setNcReason(null);
    setOutcome(null);
    setCancelReason(null);
    setCalendar(null);
    setDraft({
      ...EMPTY_MEETING,
      mode: meeting.mode,
      link: meeting.link ?? "",
      location: meeting.location ?? "",
    });
    setMode(next);
  };
  const run = async (work: () => Promise<LeadDetail>) => {
    if (busy.current) return;
    busy.current = true;
    setSaving(true);
    try {
      const next = await work();
      if (!active.current) return;
      onChanged(next);
      retryHome();
      if (mode === "not_held" && status === "cancelled" && cancellation) {
        notify({
          id: "visit-cancelled",
          tone: "success",
          title: "Visit cancelled",
          message: "The buyer has not been messaged.",
          action: {
            label: "Open buyer draft",
            run: () => {
              window.open(cancellation, "_blank", "noopener,noreferrer");
            },
          },
        });
      }
      tick();
      setMode(null);
    } catch (reason) {
      if (!active.current) return;
      if (reason instanceof LeadsError && reason.kept) {
        // Kept on this phone and sent when Sales X-Ray answers: saved, not failed
        // (durable sync, 41b2e08d), so nobody taps Save again. The waiting
        // changes' own card says so ("1 change not sent yet", sync/write-sync):
        // a second card here said the same (orchestrator, 8 Nov 2026).
        setMode(null);
        return;
      }
      notify({
        id: `meeting-${meeting.meeting_id}`,
        tone: "error",
        title: "Not saved",
        message: reason instanceof LeadsError ? reason.message : "Try again.",
      });
    } finally {
      busy.current = false;
      if (active.current) setSaving(false);
    }
  };
  const ready =
    mode === "done"
      ? at !== null &&
        outcome !== null &&
        (outcome !== "other" || note.trim().length > 0)
      : mode === "move"
        ? meetingReady(draft)
        : mode === "not_held"
          ? (status !== "cancelled" ||
              (cancelReason !== null &&
                (cancelReason !== "other" || note.trim().length > 0))) &&
            chosen !== null &&
            (chosen.kind === "not_connected"
              ? ncReason !== null
              : !chosen.needs.includes("next_action") || at !== null)
          : false;
  const save = () => {
    if (!ready || saving) return;
    if (mode === "done")
      void run(() =>
        meetingDone(lead, meeting.meeting_id, {
          note: note.trim() || undefined,
          next_action_at: at?.toISOString(),
          outcome: outcome ?? undefined,
          step: step ?? undefined,
        }),
      );
    else if (mode === "move") {
      const start = meetingStart(draft);
      if (!start || !draft.mode) return;
      void run(() =>
        scheduleMeeting(lead, {
          starts_at: start.toISOString(),
          mode: draft.mode ?? meeting.mode,
          duration_minutes: meeting.duration_minutes,
          agenda: meeting.agenda ?? undefined,
          link: draft.link.trim() || undefined,
          location: draft.location.trim() || undefined,
        }),
      );
    } else if (mode === "not_held" && chosen)
      void run(() =>
        meetingNotHeld(lead, meeting.meeting_id, {
          status,
          cancel_reason:
            status === "cancelled" ? (cancelReason ?? undefined) : undefined,
          step: chosen.step,
          nc_reason: ncReason ?? undefined,
          next_action_at: at?.toISOString(),
          note: note.trim() || undefined,
        }),
      );
  };
  const what = meeting.mode === "in_person" ? "visit" : "meeting";
  const titles = {
    done: `How did the ${what} go?`,
    move: `Move the ${what}`,
    not_held: `The ${what} didn't happen`,
    tools: "Visit details",
  } as const;
  const buttons = {
    done: `Save ${what} outcome`,
    move: `Move the ${what}`,
    not_held: "Save next step",
    tools: "Close details",
  } as const;

  return (
    <section
      className={`${styles.meetingCard} ${visit.card}`}
      aria-label="Meeting"
    >
      <p className={visit.urgency} data-tone={urgency.tone}>
        {urgency.label}
      </p>
      <div className={styles.meetingHead}>
        <CalendarClock size={20} aria-hidden="true" />
        <div className={styles.meetingText}>
          <strong>{meetingLine(meeting)}</strong>
          {meeting.location ? <span>{meeting.location}</span> : null}
        </div>
        {meeting.link ? (
          <a
            className={kitStyles.button}
            data-variant="secondary"
            href={meeting.link}
            target="_blank"
            rel="noopener noreferrer"
          >
            <Video size={16} aria-hidden="true" />
            Join
          </a>
        ) : null}
      </div>
      <button
        type="button"
        className={visit.more}
        onClick={() => open("tools")}
      >
        <MoreHorizontal size={18} aria-hidden="true" /> Calendar and sharing
      </button>
      {detail.can_edit ? (
        <div className={styles.chips}>
          <button
            type="button"
            className={styles.chip}
            onClick={() => open("done")}
          >
            It happened
          </button>
          <button
            type="button"
            className={styles.chip}
            onClick={() => open("move")}
          >
            Reschedule
          </button>
          <button
            type="button"
            className={styles.chip}
            onClick={() => open("not_held")}
          >
            Didn&apos;t happen
          </button>
        </div>
      ) : null}
      <Sheet
        className={visit.panel}
        open={mode !== null}
        onClose={() => setMode(null)}
        title={mode ? titles[mode] : "Meeting"}
        footer={
          mode && mode !== "tools" ? (
            <div className={styles.sheetFooter}>
              <Button
                variant="primary"
                className={styles.wide}
                disabled={!ready || saving}
                aria-busy={saving || undefined}
                onClick={save}
              >
                {buttons[mode]}
              </Button>
            </div>
          ) : null
        }
      >
        <div className={styles.sheetBody}>
          {mode === "tools" ? (
            <div className={visit.tools}>
              <p>
                Open a draft, review it, then send it from your own WhatsApp.
              </p>
              {share ? (
                <a
                  className={visit.action}
                  href={share}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <MessageCircle size={18} aria-hidden="true" />
                  Share visit details
                </a>
              ) : (
                <p>Add the buyer’s full phone number to share details.</p>
              )}
              {calendar ? (
                <>
                  <a
                    className={visit.action}
                    href={calendar.google_url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <CalendarPlus size={18} aria-hidden="true" />
                    Add to Google Calendar
                  </a>
                  <a
                    className={visit.action}
                    href={`data:text/calendar;charset=utf-8,${encodeURIComponent(calendar.ics)}`}
                    download="visit.ics"
                  >
                    <Download size={18} aria-hidden="true" />
                    Download calendar file
                  </a>
                </>
              ) : (
                <button
                  className={visit.action}
                  type="button"
                  disabled={calendarBusy}
                  onClick={() => {
                    setCalendarBusy(true);
                    void meetingCalendar(meeting.meeting_id)
                      .then((value) => {
                        if (active.current) setCalendar(value);
                      })
                      .catch(() =>
                        notify({
                          id: "visit-calendar",
                          tone: "error",
                          title: "Calendar not ready",
                          message: "Try opening the calendar again.",
                        }),
                      )
                      .finally(() => setCalendarBusy(false));
                  }}
                >
                  <CalendarPlus size={18} aria-hidden="true" />
                  {calendarBusy ? "Loading calendar…" : "Get calendar links"}
                </button>
              )}
            </div>
          ) : null}
          {mode === "done" ? (
            <>
              <fieldset className={styles.block}>
                <legend className={styles.blockLabel}>Visit outcome</legend>
                <div className={styles.chips}>
                  {VISIT_OUTCOMES.map(([key, label]) => (
                    <button
                      type="button"
                      key={key}
                      className={styles.chip}
                      aria-pressed={outcome === key}
                      onClick={() => setOutcome(key)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </fieldset>
              <fieldset className={styles.block}>
                <legend className={styles.blockLabel}>
                  Where do they stand now?
                </legend>
                <div className={styles.chips}>
                  <button
                    type="button"
                    className={styles.chip}
                    aria-pressed={step === null}
                    onClick={() => setStep(null)}
                  >
                    {defaultCompletion?.label ?? "Keep current stage"}
                  </button>
                  {completionStages
                    .filter((move) => move !== defaultCompletion)
                    .map((move) => (
                      <button
                        type="button"
                        key={move.step}
                        className={styles.chip}
                        aria-pressed={step === move.step}
                        onClick={() => setStep(move.step)}
                      >
                        {move.label}
                      </button>
                    ))}
                </div>
              </fieldset>
              <VisitFeedback
                label="Buyer feedback"
                required={outcome === "other"}
                value={note}
                onChange={setNote}
              />
              <WhenBlock
                label="Next follow-up"
                pick={pick}
                custom={custom}
                required
                onPick={setPick}
                onCustom={setCustom}
              />
            </>
          ) : null}
          {mode === "move" ? (
            <MeetingBlock draft={draft} onChange={setDraft} />
          ) : null}
          {mode === "not_held" ? (
            <>
              <div
                className={styles.chips}
                role="group"
                aria-label="What happened"
              >
                {(["missed", "cancelled"] as const).map((item) => (
                  <button
                    key={item}
                    type="button"
                    className={styles.chip}
                    aria-pressed={status === item}
                    onClick={() => setStatus(item)}
                  >
                    {item === "missed" ? "They missed it" : "Cancelled"}
                  </button>
                ))}
              </div>
              {status === "cancelled" ? (
                <fieldset className={styles.block}>
                  <legend className={styles.blockLabel}>
                    Why was it cancelled?
                  </legend>
                  <div className={styles.chips}>
                    {CANCEL_REASONS.map(([key, label]) => (
                      <button
                        type="button"
                        key={key}
                        className={styles.chip}
                        aria-pressed={cancelReason === key}
                        onClick={() => setCancelReason(key)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <p className={visit.hint}>
                    After saving, you can open a cancellation draft for the
                    buyer.
                  </p>
                </fieldset>
              ) : null}
              <fieldset className={styles.block}>
                <legend className={styles.blockLabel}>
                  Where do they stand now?
                </legend>
                <div className={styles.chips}>
                  {where.map((move) => (
                    <button
                      key={move.step}
                      type="button"
                      className={styles.chip}
                      aria-pressed={step === move.step}
                      onClick={() => setStep(move.step)}
                    >
                      {move.label}
                    </button>
                  ))}
                </div>
              </fieldset>
              {chosen?.kind === "not_connected" ? (
                <NcReasonBlock value={ncReason} onPick={setNcReason} />
              ) : null}
              {chosen && chosen.kind !== "not_connected" ? (
                <WhenBlock
                  label="Next follow-up"
                  pick={pick}
                  custom={custom}
                  required={chosen.needs.includes("next_action")}
                  onPick={setPick}
                  onCustom={setCustom}
                />
              ) : null}
              <VisitFeedback
                label="Note"
                required={status === "cancelled" && cancelReason === "other"}
                value={note}
                onChange={setNote}
              />
            </>
          ) : null}
        </div>
      </Sheet>
    </section>
  );
}

function VisitFeedback({
  label,
  required,
  value,
  onChange,
}: {
  label: string;
  required: boolean;
  value: string;
  onChange: (value: string) => void;
}) {
  if (!required)
    return <NoteBlock label={label} value={value} onChange={onChange} />;
  return (
    <label className={`${styles.block} ${styles.field}`}>
      <span className={styles.blockLabel}>{label} · required for Other</span>
      <textarea
        rows={2}
        maxLength={500}
        required
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}
