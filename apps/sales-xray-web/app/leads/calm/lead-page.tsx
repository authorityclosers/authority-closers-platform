"use client";

import {
  ArrowLeft,
  ArrowRight,
  CalendarClock,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Ellipsis,
  FileText,
  LockKeyhole,
  MessageCircle,
  Pencil,
  Phone,
  Play,
  Plus,
  Route,
  UserRoundPlus,
} from "lucide-react";
import Link from "next/link";
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { callHref } from "../../acquisition-client";
import {
  readLeadFacts,
  undoLeadFill,
  type LeadFacts,
} from "../../call-engine/call-data-client";
import { displayName } from "../../display-name";
import { notify } from "../../notice-center";
import { Avatar } from "../../ui/kit";
import { arrivedAt } from "../arrival";
import {
  ago,
  displayPhone,
  recordLeadPhoneAccess,
  taskAction,
  when,
  type LeadDetail,
  type LeadEvent,
  type TaskView,
} from "../leads-client";
import { dueWords } from "../task-words";
import { OwnerMark } from "./leads-grid";
import styles from "./lead-page.module.css";

export type DesktopLeadActions = {
  close: () => void;
  previous?: () => void;
  next?: () => void;
  place?: string;
};

const sections = [
  "Timeline",
  "Calls",
  "Notes",
  "Tasks",
  "Messages",
  "History",
] as const;
type ActivityFilter = (typeof sections)[number];

function historyEvent(event: LeadEvent) {
  return (
    event.kind !== "call" &&
    event.kind !== "note" &&
    event.kind !== "message" &&
    event.kind !== "task"
  );
}

function matches(event: LeadEvent, filter: ActivityFilter) {
  switch (filter) {
    case "Calls":
      return event.kind === "call";
    case "Notes":
      return event.kind === "note";
    case "Tasks":
      return event.kind === "task";
    case "Messages":
      return event.kind === "message";
    case "History":
      return historyEvent(event);
    default:
      return true;
  }
}

const clock = new Intl.DateTimeFormat("en-IN", {
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});
const secondsClock = new Intl.DateTimeFormat("en-IN", {
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
  hour12: true,
});
const date = new Intl.DateTimeFormat("en-IN", {
  weekday: "short",
  day: "numeric",
  month: "short",
  year: "numeric",
});

function time(at: string) {
  return clock.format(new Date(at)).toUpperCase();
}

function timestamp(ms: number) {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function LeadPhone({
  leadId,
  phone,
  admin,
}: {
  leadId: string;
  phone: string;
  admin: boolean;
}) {
  const [display, setDisplay] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [recordedPhone, setRecordedPhone] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [attempt, retry] = useState(0);
  const shown = useRef<{ phone: string; id: string } | null>(null);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );

  useEffect(() => {
    const controller = new AbortController();
    if (shown.current?.phone !== phone)
      shown.current = { phone, id: crypto.randomUUID() };
    void recordLeadPhoneAccess(
      leadId,
      "shown",
      shown.current.id,
      controller.signal,
    ).then(
      () => {
        if (!controller.signal.aborted) {
          setRecordedPhone(phone);
          setDisplay("ready");
        }
      },
      () => {
        if (!controller.signal.aborted) setDisplay("error");
      },
    );
    return () => controller.abort();
  }, [leadId, phone, attempt]);

  useEffect(() => () => clearTimeout(copiedTimer.current), []);

  const copy = async () => {
    let wrote = false;
    try {
      await navigator.clipboard.writeText(phone);
      wrote = true;
      await recordLeadPhoneAccess(leadId, "copied");
      setCopied(true);
      clearTimeout(copiedTimer.current);
      copiedTimer.current = setTimeout(() => setCopied(false), 1500);
    } catch {
      notify({
        id: "lead-phone-copy",
        tone: "error",
        title: wrote
          ? "Number copied. The audit entry didn't save."
          : "Couldn't copy the number",
      });
    }
  };

  return (
    <div className={styles.phone}>
      {display === "ready" && recordedPhone === phone ? (
        <>
          <span>{displayPhone(phone)}</span>
          <button type="button" onClick={() => void copy()}>
            {copied ? <Check size={14} /> : <Copy size={14} />}
            {copied ? "Copied" : "Copy"}
          </button>
          {admin ? (
            <span
              className={styles.admin}
              title="Full number access is recorded in your workspace's audit log"
            >
              <LockKeyhole size={12} /> Admin view
            </span>
          ) : null}
        </>
      ) : display === "error" ? (
        <button
          type="button"
          onClick={() => {
            setDisplay("loading");
            retry((value) => value + 1);
          }}
        >
          Show phone number
        </button>
      ) : (
        <span aria-live="polite">Loading number…</span>
      )}
    </div>
  );
}

function ReportCard({
  event,
  leadName,
}: {
  event: LeadEvent;
  leadName: string;
}) {
  const [playing, setPlaying] = useState<number | null>(null);
  const id = event.report?.id ?? event.submission_id;
  if (!id || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id))
    return null;
  const summary = event.report_summary;
  const moment = playing === null ? null : summary?.moments[playing];
  const playable = moment
    ? `/v1/conversation/acquisition/submissions/${encodeURIComponent(id)}/source#t=${moment.start_ms / 1000},${moment.end_ms / 1000}`
    : undefined;
  return (
    <div className={styles.report}>
      {summary?.score != null ? (
        <span
          className={styles.score}
          style={{ "--score": `${summary.score}%` } as CSSProperties}
          role="img"
          aria-label={`Score ${summary.score} out of 100`}
        >
          {summary.score}
        </span>
      ) : null}
      <div className={styles.reportText}>
        <div className={styles.eventTitle}>
          <strong>Report ready</strong>
          <span>
            {" "}
            · Call with {leadName}
            {event.duration_seconds
              ? ` · ${timestamp(event.duration_seconds * 1000)}`
              : ""}
          </span>
        </div>
        {summary?.assessment ? (
          <blockquote>{summary.assessment}</blockquote>
        ) : null}
        <div className={styles.reportLinks}>
          {summary?.moments.map((clip, index) => (
            <button
              type="button"
              key={`${clip.start_ms}-${clip.end_ms}`}
              aria-pressed={playing === index}
              onClick={() => setPlaying(playing === index ? null : index)}
            >
              <Play size={12} /> {timestamp(clip.start_ms)} {clip.label}
            </button>
          ))}
          <Link href={callHref(id)}>
            Open call report <ArrowRight size={14} />
          </Link>
        </div>
        {playable ? (
          <audio
            key={playable}
            controls
            autoPlay
            src={playable}
            aria-label="Selected call moment"
          />
        ) : null}
      </div>
    </div>
  );
}

function eventWords(
  event: LeadEvent,
  detail: LeadDetail,
): {
  title: string;
  text?: string | null;
  emphasis?: string;
} {
  const actor = event.actor_name;
  switch (event.kind) {
    case "note":
      return {
        title: actor ? "added a note" : "Note",
        emphasis: actor ?? undefined,
        text: event.note,
      };
    case "message":
      return {
        title: event.channel === "whatsapp" ? "WhatsApp sent" : "Message sent",
        text: [actor && `By ${actor}`, event.note ?? event.template_label]
          .filter(Boolean)
          .join(" · "),
      };
    case "stage":
    case "result":
      return {
        title: event.stage_label
          ? `Stage ${event.from_label ? event.from_label + " → " : ""}${event.stage_label}`
          : "Call result",
        text: [actor && `By ${actor}`, event.note ?? event.reason_label]
          .filter(Boolean)
          .join(" · "),
      };
    case "call":
      return {
        title:
          event.direction === "incoming"
            ? "Incoming call"
            : event.connected === false
              ? "Call not connected"
              : event.estimated
                ? "Dialled"
                : "Call",
        text: [
          event.duration_seconds && !event.estimated
            ? timestamp(event.duration_seconds * 1000)
            : null,
          actor && `With ${actor}`,
          event.note,
        ]
          .filter(Boolean)
          .join(" · "),
      };
    case "assigned":
    case "reassigned":
      return {
        title: event.owner_name
          ? event.kind === "reassigned"
            ? `Reassigned to ${event.owner_name}`
            : `Given to ${event.owner_name}${event.allocation_reason ? " by rule" : ""}`
          : "Owner changed",
        text: event.allocation_reason ?? actor,
      };
    case "captured":
    case "repeat":
      return {
        title: `${event.kind === "repeat" ? "Came in again from" : "Came in from"} ${event.source_label ?? (detail.lead.source === "meta" ? "Facebook form" : "Leads")}`,
        text: event.attribution?.form ?? detail.lead.form_name ?? null,
      };
    case "task":
      return {
        title: event.task_action === "done" ? "Task completed" : "Task",
        text: event.note,
      };
    case "scheduled":
      return {
        title: "Follow-up scheduled",
        text: event.next_action_at ? when(event.next_action_at) : event.note,
      };
    case "meeting":
      return { title: "Meeting", text: event.note ?? event.mode_label };
    case "suggestion":
      return { title: "Call suggestion", text: event.note };
    default:
      return {
        title: actor ? `${actor} updated this lead` : "Lead updated",
        text: event.changed?.join(", ") ?? event.note,
      };
  }
}

function savedFilter(key: string | null): ActivityFilter {
  if (!key || typeof localStorage === "undefined") return "Timeline";
  try {
    const value = localStorage.getItem(key);
    return sections.find((section) => section === value) ?? "Timeline";
  } catch {
    return "Timeline";
  }
}

function Timeline({
  detail,
  onNote,
  onTask,
  personId,
}: {
  detail: LeadDetail;
  onNote?: () => void;
  onTask?: () => void;
  personId?: string;
}) {
  const key = personId ? `sx:lead-activity:${personId}` : null;
  const [filter, setFilter] = useState(() => savedFilter(key));

  const select = (value: ActivityFilter) => {
    setFilter(value);
    if (!key) return;
    try {
      localStorage.setItem(key, value);
    } catch {
      /* Private window. */
    }
  };
  const events = detail.events.filter((event) => matches(event, filter));
  const day = (at: string) => new Date(at).toDateString();
  const dayLabel = (at: string) =>
    day(at) === new Date().toDateString()
      ? "Today"
      : new Date(at).toLocaleDateString("en-IN", {
          day: "numeric",
          month: "short",
          year: "numeric",
        });
  return (
    <section className={styles.timeline} aria-label="Lead activity">
      <div className={styles.timelineTop}>
        <div className={styles.tabs} aria-label="Activity views">
          {sections.map((section) => {
            const count =
              section === "Tasks"
                ? (detail.tasks?.length ?? 0)
                : section !== "Timeline" && section !== "History"
                  ? detail.events.filter((event) => matches(event, section))
                      .length
                  : 0;
            return (
              <button
                type="button"
                key={section}
                aria-pressed={filter === section}
                onClick={() => select(section)}
              >
                {section} {count > 0 ? <small>{count}</small> : null}
              </button>
            );
          })}
        </div>
        <select
          aria-label="Filter lead activity"
          value={filter}
          onChange={(event) => select(event.target.value as ActivityFilter)}
        >
          {sections.map((section) => (
            <option key={section} value={section}>
              {section === "Timeline" ? "All activity" : section}
            </option>
          ))}
        </select>
      </div>
      {onNote ? (
        <button className={styles.note} type="button" onClick={onNote}>
          <Pencil size={15} />{" "}
          {onTask ? "Write a note, or press / for a task…" : "Write a note"}{" "}
          <kbd>N</kbd>
        </button>
      ) : null}
      {events.length ? (
        <ol className={styles.events}>
          {events.map((event, index) => {
            const words = eventWords(event, detail);
            const report =
              event.kind === "call" &&
              !!event.submission_id &&
              (event.report?.state === "ready" || !!event.report_summary);
            const system = [
              "captured",
              "repeat",
              "assigned",
              "reassigned",
            ].includes(event.kind);
            const Icon = report
              ? FileText
              : event.kind === "call"
                ? Phone
                : event.kind === "message"
                  ? MessageCircle
                  : system
                    ? UserRoundPlus
                    : event.kind === "task"
                      ? CalendarClock
                      : Route;
            const at = system
              ? secondsClock.format(new Date(event.at)).toUpperCase()
              : time(event.at);
            return (
              <li
                className={styles.event}
                key={event.event_id ?? `${event.at}-${event.kind}-${index}`}
                data-system={system || undefined}
              >
                {index === 0 || day(events[index - 1].at) !== day(event.at) ? (
                  <p className={styles.day}>{dayLabel(event.at)}</p>
                ) : null}
                <time dateTime={event.at}>{at}</time>
                <span className={styles.eventIcon}>
                  {event.kind === "note" && event.actor_name ? (
                    <OwnerMark
                      name={event.actor_name}
                      photo={event.actor_photo_url}
                    />
                  ) : (
                    <Icon size={15} aria-hidden="true" />
                  )}
                </span>
                {report ? (
                  <ReportCard
                    event={event}
                    leadName={displayName(detail.lead.name)}
                  />
                ) : (
                  <div className={styles.eventText}>
                    <div className={styles.eventTitle}>
                      {words.emphasis ? (
                        <>
                          <strong>{words.emphasis}</strong> {words.title}
                        </>
                      ) : (
                        <strong>{words.title}</strong>
                      )}
                    </div>
                    {words.text ? (
                      <p
                        data-note={event.kind === "note" || undefined}
                        lang={
                          /\p{Script=Devanagari}/u.test(words.text)
                            ? "hi"
                            : undefined
                        }
                      >
                        {words.text}
                      </p>
                    ) : null}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      ) : (
        <p className={styles.empty}>
          No {filter === "Timeline" ? "activity" : filter.toLowerCase()} yet.
        </p>
      )}
    </section>
  );
}

type Answer = { label: string; value: string };

function Values({ rows }: { rows: readonly Answer[] }) {
  return (
    <dl className={styles.values}>
      {rows.map(({ label, value }, index) => (
        <div key={`${label}-${index}`}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

const optionalFields = [
  ["Email", "email"],
  ["Work", "work"],
  ["Company", "company"],
  ["Second phone", "second phone"],
  ["Visit date", "visit date"],
] as const;

function CallFields({
  detail,
  refresh,
}: {
  detail: LeadDetail;
  refresh: () => void;
}) {
  const [facts, setFacts] = useState<LeadFacts | null>(null);
  const [failed, setFailed] = useState(false);
  const [undoing, setUndoing] = useState<string | null>(null);
  const [chooseUndo, setChooseUndo] = useState(false);
  const leadId = detail.lead.lead_id;

  useEffect(() => {
    const controller = new AbortController();
    void readLeadFacts(leadId, controller.signal).then(
      (next) => {
        if (!controller.signal.aborted) {
          setFacts(next);
          setFailed(false);
        }
      },
      () => {
        if (!controller.signal.aborted) setFailed(true);
      },
    );
    return () => controller.abort();
  }, [leadId, detail.lead.revision]);

  const fills = facts?.filled ?? [];
  const fillIds = new Set(fills.map((field) => field.object_id));
  const findings = (facts?.facts ?? [])
    .filter(
      (fact) =>
        !fillIds.has(fact.object_id) &&
        !["rejected", "asked"].includes(fact.status) &&
        fact.display.trim(),
    )
    .slice(0, 4);
  const rows = [
    ...fills.map((fill) => ({
      label: fill.field.replaceAll("_", " "),
      value: fill.value,
    })),
    ...findings.map((fact) => ({ label: fact.label, value: fact.display })),
  ];
  const undoable = detail.can_edit ? fills.filter((fill) => fill.can_undo) : [];
  const known = new Set(
    [...detail.fields, ...rows].map((row) => row.label.toLowerCase()),
  );
  if ((detail.phone_numbers?.length ?? 0) > 1) known.add("second phone");
  if (detail.meeting) known.add("visit date");
  const empty = optionalFields.filter(([, key]) => !known.has(key));

  const undo = async (id: string) => {
    setUndoing(id);
    try {
      const saved = await undoLeadFill(id);
      setFacts(saved);
      setChooseUndo(false);
      refresh();
      notify({
        id: "lead-undo-fill",
        tone: "success",
        title: "Previous value restored",
      });
    } catch (problem) {
      notify({
        id: "lead-undo-fill",
        tone: "error",
        title: "Couldn't undo this field",
        message: problem instanceof Error ? problem.message : "Try again.",
      });
    } finally {
      setUndoing(null);
    }
  };

  return (
    <section className={styles.card}>
      <header>
        <h2>From the calls</h2>
        {fills.length ? <span className={styles.ai}>AI filled</span> : null}
        {undoable.length ? (
          <button
            type="button"
            disabled={undoing !== null}
            onClick={() => {
              if (undoable.length === 1) void undo(undoable[0].object_id);
              else setChooseUndo(!chooseUndo);
            }}
          >
            {undoing ? "Undoing…" : "Undo"}
          </button>
        ) : null}
      </header>
      {rows.length ? (
        <Values rows={rows} />
      ) : (
        <p className={styles.empty}>
          {failed
            ? "Call fields are unavailable."
            : facts
              ? "No fields from calls yet."
              : "Loading call fields…"}
        </p>
      )}
      {chooseUndo ? (
        <ul className={styles.undoChoices}>
          {undoable.map((fill) => (
            <li key={fill.object_id}>
              <button
                type="button"
                disabled={undoing !== null}
                onClick={() => void undo(fill.object_id)}
              >
                Undo {fill.field.replaceAll("_", " ")}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {empty.length ? (
        <div className={styles.fold}>
          <Plus size={14} />
          <span>
            <strong>{empty.length} empty.</strong>{" "}
            {empty.map(([label]) => label.toLowerCase()).join(", ")}
          </span>
        </div>
      ) : null}
    </section>
  );
}

function TaskCard({
  detail,
  onAdd,
  refresh,
}: {
  detail: LeadDetail;
  onAdd?: () => void;
  refresh: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const open = detail.tasks ?? [];
  const done = detail.completed_tasks ?? [];
  const tasks = [...open, ...done].sort(
    (a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at),
  );

  const change = async (task: TaskView) => {
    setBusy(task.task_id);
    try {
      await taskAction(task, task.status === "done" ? "undo" : "done");
      refresh();
    } catch (problem) {
      notify({
        id: "lead-page-task",
        tone: "error",
        title: "Task didn't change",
        message: problem instanceof Error ? problem.message : "Try again.",
      });
      refresh();
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className={styles.card}>
      <header>
        <h2>Tasks</h2>
        <span>{open.length} open</span>
        {onAdd ? (
          <button type="button" onClick={onAdd}>
            <Plus size={14} /> Add <kbd>T</kbd>
          </button>
        ) : null}
      </header>
      {tasks.length ? (
        <ul className={styles.tasks}>
          {tasks.map((task) => (
            <li
              key={task.task_id}
              data-done={task.status === "done" || undefined}
            >
              <button
                type="button"
                className={styles.taskCheck}
                disabled={!detail.can_edit || busy !== null}
                aria-label={`${task.status === "done" ? "Reopen" : "Complete"} task: ${task.title}`}
                onClick={() => void change(task)}
              >
                {task.status === "done" ? <Check size={13} /> : null}
              </button>
              <span>
                <strong>{task.title}</strong>
                <small>
                  {[
                    task.done_at
                      ? `Done ${time(task.done_at)}`
                      : dueWords(task, new Date()),
                    task.owner_name,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </small>
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className={styles.empty}>No tasks yet.</p>
      )}
    </section>
  );
}

export function DesktopLeadPage({
  detail,
  navigation,
  admin,
  personId,
  call,
  stage,
  stagePosition,
  stageCount,
  ownerReason,
  answers,
  outcome,
  onWhatsApp,
  onMore,
  onStage,
  onOwner,
  onNote,
  onTask,
  refresh,
}: {
  detail: LeadDetail;
  navigation: DesktopLeadActions;
  admin: boolean;
  personId?: string;
  call: ReactNode;
  stage: ReactNode;
  stagePosition: number;
  stageCount: number;
  ownerReason: string | null;
  answers: readonly Answer[];
  outcome: ReactNode;
  onWhatsApp?: () => void;
  onMore: () => void;
  onStage?: () => void;
  onOwner?: () => void;
  onNote?: () => void;
  onTask?: () => void;
  refresh: () => void;
}) {
  const { lead } = detail;
  const callBox = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    title.current?.closest("main")?.scrollTo(0, 0);
    title.current?.focus({ preventScroll: true });
  }, [lead.lead_id]);

  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        Array.from(
          document.querySelectorAll(
            "dialog[open], [role=dialog][aria-modal=true]",
          ),
        ).some((item) => item.getClientRects().length > 0) ||
        (event.target instanceof HTMLElement &&
          event.target.closest(
            "input, textarea, select, [contenteditable=true]",
          ))
      )
        return;
      const actions: Record<string, (() => void) | undefined> = {
        Escape: navigation.close,
        j: navigation.next,
        k: navigation.previous,
        n: onNote,
        t: onTask,
        "/": onTask,
        c: () =>
          callBox.current?.querySelector<HTMLElement>("a, button")?.click(),
      };
      const action =
        actions[event.key === "Escape" ? event.key : event.key.toLowerCase()];
      if (action) {
        event.preventDefault();
        action();
      }
    };
    window.addEventListener("keydown", shortcut, true);
    return () => window.removeEventListener("keydown", shortcut, true);
  }, [navigation, onNote, onTask]);

  const arrived = arrivedAt(lead);
  const language = detail.fields.find(
    (field) => field.label.toLowerCase() === "language",
  )?.value;
  const city = detail.fields.find(
    (field) => field.label.toLowerCase() === "city",
  )?.value;
  const form = lead.form_name ?? detail.attribution?.form;
  const first =
    detail.first_call_at ??
    detail.events.filter((event) => event.kind === "call").at(-1)?.at;
  const next = detail.tasks?.[0];
  const owner = lead.owner_name ?? "Unassigned";
  const ownerDisplay = (
    <>
      <OwnerMark name={owner} photo={lead.owner_photo_url} />
      {owner}
    </>
  );
  const lastStage = detail.events.find(
    (event) => event.kind === "stage" && event.stage_label === lead.stage_label,
  );
  const pips =
    stagePosition >= 0 && stageCount <= 12 ? (
      <span className={styles.pips} aria-hidden="true">
        {Array.from({ length: stageCount }, (_, index) => (
          <i
            key={index}
            data-state={
              index < stagePosition
                ? "done"
                : index === stagePosition
                  ? "current"
                  : "ahead"
            }
          />
        ))}
      </span>
    ) : null;

  return (
    <article className={styles.page}>
      <div className={styles.navigation}>
        <button
          className={styles.back}
          type="button"
          onClick={navigation.close}
        >
          <ArrowLeft size={15} /> Back to leads
        </button>
        {navigation.place ? (
          <div className={styles.place}>
            <button
              type="button"
              disabled={!navigation.previous}
              onClick={navigation.previous}
              aria-label="Previous lead"
            >
              <ChevronLeft size={15} />
            </button>
            <button
              type="button"
              disabled={!navigation.next}
              onClick={navigation.next}
              aria-label="Next lead"
            >
              <ChevronRight size={15} />
            </button>
            <span>{navigation.place}</span>
          </div>
        ) : null}
      </div>
      <header className={styles.hero}>
        <div className={styles.identity}>
          <Avatar name={displayName(lead.name)} size={54} />
          <div>
            <div className={styles.name}>
              <h1 ref={title} tabIndex={-1}>
                {displayName(lead.name)}
              </h1>
              {city || language ? (
                <p>
                  {city}
                  {city && language ? " · " : ""}
                  {language ? (
                    <>
                      Speaks{" "}
                      <span
                        lang={
                          /\p{Script=Devanagari}/u.test(language)
                            ? "hi"
                            : undefined
                        }
                      >
                        {language}
                      </span>
                    </>
                  ) : null}
                </p>
              ) : null}
            </div>
            {detail.phone ? (
              <LeadPhone
                key={lead.lead_id}
                leadId={lead.lead_id}
                phone={detail.phone}
                admin={admin}
              />
            ) : null}
          </div>
        </div>
        <div className={styles.actions}>
          <div ref={callBox} className={styles.call}>
            {call}
          </div>
          {onWhatsApp ? (
            <button type="button" onClick={onWhatsApp}>
              <MessageCircle size={16} /> WhatsApp
            </button>
          ) : null}
          <button type="button" onClick={onMore} aria-haspopup="dialog">
            <Ellipsis size={17} /> More
          </button>
        </div>
      </header>
      <div className={styles.facts}>
        <div
          className={styles.fact}
          title={[detail.attribution?.page, detail.attribution?.ad]
            .filter(Boolean)
            .join(" · ")}
        >
          <span>Came in</span>
          <strong>
            {date.format(new Date(arrived))},{" "}
            {secondsClock.format(new Date(arrived)).toUpperCase()}
          </strong>
          <small>
            {[form && `From ${form}`, lead.source_label, ago(arrived)]
              .filter(Boolean)
              .join(" · ")}
          </small>
          <div className={styles.timing}>
            <small>First call · {first ? time(first) : "Not called yet"}</small>
            <small title={next?.title}>
              Next task · {next ? dueWords(next, new Date()) : "None scheduled"}
            </small>
          </div>
        </div>
        <div className={styles.fact}>
          <span>
            Stage
            {stagePosition >= 0
              ? ` · ${stagePosition + 1} of ${stageCount}`
              : ""}
          </span>
          {onStage ? (
            <button type="button" aria-haspopup="dialog" onClick={onStage}>
              {pips}
              {stage}
              <ChevronDown size={15} />
            </button>
          ) : (
            stage
          )}
          {lastStage ? <small>Since {time(lastStage.at)}</small> : null}
        </div>
        <div className={styles.fact}>
          <span>Owner</span>
          {onOwner ? (
            <button type="button" aria-haspopup="dialog" onClick={onOwner}>
              {ownerDisplay}
              <ChevronDown size={15} />
            </button>
          ) : (
            <strong className={styles.owner}>{ownerDisplay}</strong>
          )}
          {ownerReason ? <small>{ownerReason}</small> : null}
        </div>
      </div>
      {outcome}
      <div className={styles.body}>
        <Timeline
          key={personId}
          detail={detail}
          onNote={onNote}
          onTask={onTask}
          personId={personId}
        />
        <aside className={styles.side} aria-label="Lead details">
          <TaskCard detail={detail} onAdd={onTask} refresh={refresh} />
          {answers.length ? (
            <section className={styles.card}>
              <header>
                <h2>Form answers</h2>
                {form ? <span>{form}</span> : null}
              </header>
              <Values rows={answers} />
            </section>
          ) : null}
          <CallFields key={lead.lead_id} detail={detail} refresh={refresh} />
        </aside>
      </div>
    </article>
  );
}
