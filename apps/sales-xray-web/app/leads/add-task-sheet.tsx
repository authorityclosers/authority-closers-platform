"use client";

/**
 * Add task (owner order, 30 Oct 2026, fix 4: the + sheet's Add task opened
 * nothing). One sheet for a promise to keep: what to do, for which lead, when,
 * and whether to be reminded a little early. It opens from the + sheet and
 * from Tasks.
 *
 * The lead is optional (owner's spec, 30 Oct 2026; migration 0147): with no
 * lead the task is your own, on your list. A task on a lead is on the lead
 * owner's list and reminds them (lead_desk/tasks.py): on a teammate's lead it
 * is theirs, and the form says so. The server reminds on the phone once, at
 * the reminder's time (lead_desk/task_push.py); early means 15 minutes before
 * the task, otherwise at its time.
 */

import { ArrowLeft, Check, Pencil, Search } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { displayName } from "../display-name";
import { notify } from "../notice-center";
import { Button } from "../ui/kit";
import { Sheet } from "../ui/sheet";
import { useWorkspaceAccess } from "../workspace-access";
import {
  addOwnTask,
  addTask,
  commandId,
  LeadsError,
  readTasks,
  searchDesk,
  type LeadRow,
  type NewTask,
  type TaskKind,
} from "./leads-client";
import { ReminderTime, reminderAt, type ReminderPick } from "./reminder-time";
import { dueWords, kindOf } from "./task-words";
import { useDraft } from "./drafts";
import { tasksChanged } from "./tasks-changed";
import knob from "../ui/knob.module.css";
import styles from "./add-task-sheet.module.css";

/** The kinds a seller adds by hand, the most used first. Tasks are the
    non-calling work (lead_desk/tasks.py CALLING_KINDS): a call back is booked
    as a follow-up, so it is not one of them (persona QA 8417b4d1, 31 Oct 2026). */
const KINDS: readonly TaskKind[] = [
  "whatsapp",
  "meeting",
  "send_file",
  "other",
];

/** "Remind me early": this many minutes before the task; off, at its time. */
export const EARLY_MINUTES = 15;

/** The most leads a search shows. */
const FOUND = 6;

export type TaskLead = {
  lead_id: string;
  name: string;
  /** Whose list the task goes on: the lead's owner. */
  owner_person_id?: string | null;
  owner_name?: string | null;
};

/** A teammate's lead: the task is theirs (null when it is yours or unknown). */
function theirs(lead: TaskLead, me: string | null): string | null {
  if (!me || !lead.owner_person_id || lead.owner_person_id === me) return null;
  return lead.owner_name ? displayName(lead.owner_name) : "the lead's owner";
}

function LeadPicker({
  lead,
  me,
  onPick,
}: {
  lead: TaskLead | null;
  me: string | null;
  onPick: (lead: TaskLead | null) => void;
}) {
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<{ q: string; leads: LeadRow[] } | null>(
    null,
  );
  const words = query.trim();
  useEffect(() => {
    if (lead || words.length < 2) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      searchDesk(words, controller.signal).then(
        (result) => setFound({ q: words, leads: result.leads }),
        () => {
          // A failed search shows nothing; typing again searches again.
        },
      );
    }, 250);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [lead, words]);

  if (lead) {
    const owner = theirs(lead, me);
    return (
      <div className={styles.pickedWrap}>
        <div className={styles.picked}>
          <Check size={16} aria-hidden="true" />
          <span>{displayName(lead.name)}</span>
          <button
            type="button"
            className={styles.textButton}
            onClick={() => onPick(null)}
          >
            Change
          </button>
        </div>
        {owner ? (
          <p className={styles.hint}>
            {owner}&apos;s lead: the task goes on their list and reminds them.
          </p>
        ) : null}
      </div>
    );
  }
  const shown = found && found.q === words ? found.leads.slice(0, FOUND) : null;
  return (
    <div className={styles.picker}>
      <label className={styles.search}>
        <Search size={16} aria-hidden="true" />
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Name or number"
          aria-label="Which lead"
          autoComplete="off"
          enterKeyHint="search"
        />
      </label>
      {shown ? (
        shown.length ? (
          <ul className={styles.found} aria-label="Leads found">
            {shown.map((row) => (
              <li key={row.lead_id}>
                <button
                  type="button"
                  className={styles.foundRow}
                  onClick={() =>
                    onPick({
                      lead_id: row.lead_id,
                      name: row.name,
                      owner_person_id: row.owner_person_id,
                      owner_name: row.owner_name,
                    })
                  }
                >
                  <strong>{displayName(row.name)}</strong>
                  <small>
                    {[
                      row.stage_label,
                      row.phone_last4 && `…${row.phone_last4}`,
                      row.owner_person_id &&
                        row.owner_person_id !== me &&
                        row.owner_name &&
                        `${displayName(row.owner_name)}'s`,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </small>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className={styles.hint}>No lead matches “{words}”.</p>
        )
      ) : null}
    </div>
  );
}

/** WhatsApp's own mark for its kind (owner, 15 Dec 2026: "WhatsApp ka logo"). */
function WhatsAppMark({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M12 2.4a9.6 9.6 0 0 0-8.3 14.4L2.4 21.6l4.9-1.3A9.6 9.6 0 1 0 12 2.4Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
      <path
        d="M8.7 7.6c.2-.4.5-.5.8-.5h.6c.2 0 .4.1.5.4l.8 1.9c.1.2 0 .5-.1.7l-.5.6c-.1.2-.1.4 0 .6.6 1.1 1.5 2 2.6 2.6.2.1.4.1.6 0l.6-.5c.2-.2.5-.2.7-.1l1.9.8c.3.1.4.3.4.5v.6c0 .3-.2.6-.5.8-.6.4-1.4.5-2.1.3-2.9-.8-5.2-3.1-6-6-.2-.7-.1-1.5.3-2.1Z"
        fill="currentColor"
      />
    </svg>
  );
}

function KindIcon({ kind, size = 16 }: { kind: TaskKind; size?: number }) {
  if (kind === "whatsapp") return <WhatsAppMark size={size} />;
  const Icon = kindOf(kind).icon;
  return <Icon size={size} aria-hidden="true" />;
}

/** Task words used before, on this phone, newest first. */
const TITLES_KEY = "sx:task-titles";
const TITLES_KEPT = 30;

function keptTitles(): string[] {
  try {
    const value = JSON.parse(localStorage.getItem(TITLES_KEY) ?? "[]");
    return Array.isArray(value)
      ? value.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

function keepTitle(title: string) {
  const clean = title.trim();
  if (!clean) return;
  try {
    const next = [
      clean,
      ...keptTitles().filter(
        (item) => item.toLowerCase() !== clean.toLowerCase(),
      ),
    ].slice(0, TITLES_KEPT);
    localStorage.setItem(TITLES_KEY, JSON.stringify(next));
  } catch {
    /* storage blocked: no suggestions kept */
  }
}

/** Suggestions for "What to do": what you wrote before and your open tasks. */
function useTitleSuggestions(on: boolean) {
  const [titles, setTitles] = useState<string[]>([]);
  useEffect(() => {
    if (!on) return;
    const controller = new AbortController();
    const kept = keptTitles();
    const first = setTimeout(() => setTitles(kept), 0);
    void (async () => {
      try {
        const lists = await Promise.all(
          (["today", "upcoming", "overdue"] as const).map((view) =>
            readTasks(view, controller.signal),
          ),
        );
        if (controller.signal.aborted) return;
        const seen = new Set(kept.map((item) => item.toLowerCase()));
        const more: string[] = [];
        for (const list of lists)
          for (const task of list?.tasks ?? []) {
            const title = (task.title ?? "").trim();
            if (title && !seen.has(title.toLowerCase())) {
              seen.add(title.toLowerCase());
              more.push(title);
            }
          }
        setTitles([...kept, ...more]);
      } catch {
        /* no list read: the kept words are enough */
      }
    })();
    return () => {
      clearTimeout(first);
      controller.abort();
    };
  }, [on]);
  return titles;
}

/** A task closer than the early reminder has no time for one: it reminds at
 *  its own time, and the switch isn't offered. */
const hasEarly = (at: Date, now: Date) =>
  at.getTime() - now.getTime() > EARLY_MINUTES * 60_000;

const STEPS = ["What", "Who", "When", "Check"] as const;

function StepPane({ id, children }: { id: string; children: ReactNode }) {
  return (
    <div key={id} className={styles.stepPane} data-step-pane={id}>
      {children}
    </div>
  );
}

export function AddTaskSheet({
  open,
  onClose,
  onAdded,
  lead: given = null,
  onOpenTasks,
  now = () => new Date(),
  guided = true,
}: {
  open: boolean;
  onClose: () => void;
  /** Saved (or kept on the phone until Sales X-Ray answers): its time. */
  onAdded: (at: Date) => void;
  /** A lead already chosen (opened from a lead). */
  lead?: TaskLead | null;
  /** Where "Open Tasks" in the saved card goes; none where Tasks is open. */
  onOpenTasks?: () => void;
  now?: () => Date;
  /** One step at a time, then a check (owner, 15 Dec 2026); false opens the
   *  whole form at once, as "Edit all" does. */
  guided?: boolean;
}) {
  const me = useWorkspaceAccess()?.context?.personId ?? null;
  const [mode, setMode] = useState<"guided" | "form">(
    guided ? "guided" : "form",
  );
  const [step, setStep] = useState(0);
  // Each opening starts at its first step.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setStep(0);
      setMode(guided ? "guided" : "form");
    }
  }
  // One command per task: Add again after a failure never adds twice, and
  // the next task gets a new one (W8, AC tester, 4 Nov 2026: the sheet stays
  // open on the lead, and a second meeting's save came back as the first,
  // already done, task).
  const [command, setCommand] = useState(commandId);
  // A draft per lead (or one's own): Back, Forward or a refresh keep it
  // (robot, 1 Nov 2026: 2e72e8fa, 11ef4f38, 0f5c0fb1); saving clears it.
  const [title, setTitle] = useDraft(`task:${given?.lead_id ?? "own"}`);
  const [kind, setKind] = useState<TaskKind>(KINDS[0]);
  const [lead, setLead] = useState<TaskLead | null>(given);
  // The shared reminder times (owner, 22 Nov 2026): in an hour by default.
  const [pick, setPick] = useState<ReminderPick>("hour");
  const [custom, setCustom] = useState("");
  const [early, setEarly] = useState(true);
  const [busy, setBusy] = useState(false);
  const titles = useTitleSuggestions(open && mode === "guided");
  const typed = title.trim().toLowerCase();
  const suggestions = titles
    .filter(
      (item) =>
        item.toLowerCase() !== typed &&
        (!typed || item.toLowerCase().includes(typed)),
    )
    .slice(0, 5);

  const save = async () => {
    if (busy) return;
    // Counted at the tap: "In 2 min" is two minutes from now.
    const at = reminderAt(pick, custom, now()) ?? now();
    setBusy(true);
    const when = dueWords({ starts_at: at.toISOString() }, now());
    const task: NewTask = {
      kind,
      starts_at: at.toISOString(),
      title: title.trim() || null,
      remind_before_minutes: early && hasEarly(at, now()) ? EARLY_MINUTES : 0,
    };
    try {
      if (lead) await addTask(lead.lead_id, task, command);
      else await addOwnTask(task, command);
      keepTitle(title);
      const owner = lead ? theirs(lead, me) : null;
      notify({
        id: "task-added",
        tone: "success",
        title: `Task added for ${when}`,
        message: !lead
          ? "On your list"
          : owner
            ? `${displayName(lead.name)} · on ${owner}'s list`
            : displayName(lead.name),
        ...(onOpenTasks
          ? { action: { label: "Open Tasks", run: onOpenTasks } }
          : {}),
        timeout: 5000,
      });
      setTitle("");
      setCommand(commandId());
      onAdded(at);
      // Home's and Tasks' lists show it now, not after a refresh (218, 219).
      tasksChanged();
    } catch (reason) {
      if (reason instanceof LeadsError && reason.kept) {
        notify({
          id: "task-added",
          tone: "info",
          title: `Task kept for ${when}`,
          message: reason.message,
        });
        setTitle("");
        setCommand(commandId());
        onAdded(at);
        tasksChanged();
        return;
      }
      notify({
        id: "task-added",
        tone: "error",
        title: "The task wasn't added",
        message:
          reason instanceof LeadsError
            ? reason.message
            : "Sales XRay isn't answering. Try again.",
      });
    } finally {
      setBusy(false);
    }
  };

  if (mode === "guided") {
    const at = reminderAt(pick, custom, now()) ?? now();
    const next = () =>
      setStep((value) => Math.min(STEPS.length - 1, value + 1));
    return (
      <Sheet
        open={open}
        onClose={() => {
          if (!busy) onClose();
        }}
        title="Add task"
        wide="center"
        footer={
          <div className={styles.wizardFoot}>
            {step > 0 ? (
              <button
                type="button"
                className={styles.back}
                onClick={() => setStep((value) => value - 1)}
                aria-label="Back"
              >
                <ArrowLeft size={18} aria-hidden="true" />
              </button>
            ) : null}
            {step < STEPS.length - 1 ? (
              <Button variant="primary" className={styles.add} onClick={next}>
                {step === 1 && !lead ? "Skip · my own task" : "Next"}
              </Button>
            ) : (
              <Button
                variant="primary"
                className={styles.add}
                disabled={busy}
                onClick={() => void save()}
              >
                {busy ? "Adding…" : "Add task"}
              </Button>
            )}
          </div>
        }
      >
        <div className={styles.wizard} data-step={step}>
          <ol className={styles.dots} aria-label="Steps">
            {STEPS.map((name, index) => (
              <li
                key={name}
                aria-current={index === step ? "step" : undefined}
                data-done={index < step ? "" : undefined}
              >
                <span>{name}</span>
              </li>
            ))}
          </ol>
          {step === 0 ? (
            <StepPane id="what">
              <h3 className={styles.ask}>What to do?</h3>
              <div className={styles.kindRow} role="group" aria-label="Kind">
                {KINDS.map((key) => (
                  <button
                    key={key}
                    type="button"
                    className={styles.kind}
                    aria-pressed={kind === key}
                    onClick={() => setKind(key)}
                  >
                    <KindIcon kind={key} size={18} />
                    <span>{kindOf(key).label}</span>
                  </button>
                ))}
              </div>
              <input
                className={styles.bigInput}
                type="text"
                value={title}
                maxLength={200}
                onChange={(event) => setTitle(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") next();
                }}
                placeholder="Send the brochure"
                aria-label="What to do"
                autoComplete="off"
              />
              {suggestions.length ? (
                <ul className={styles.suggest} aria-label="Used before">
                  {suggestions.map((item) => (
                    <li key={item}>
                      <button
                        type="button"
                        onClick={() => {
                          setTitle(item);
                          next();
                        }}
                      >
                        {item}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </StepPane>
          ) : step === 1 ? (
            <StepPane id="who">
              <h3 className={styles.ask}>For which lead?</h3>
              <LeadPicker
                lead={lead}
                me={me}
                onPick={(picked) => {
                  setLead(picked);
                  if (picked) next();
                }}
              />
            </StepPane>
          ) : step === 2 ? (
            <StepPane id="when">
              <h3 className={styles.ask}>When?</h3>
              <ReminderTime
                pick={pick}
                custom={custom}
                now={now}
                onPick={(value) => {
                  setPick(value);
                  if (value !== "custom") next();
                }}
                onCustom={setCustom}
              />
            </StepPane>
          ) : (
            <StepPane id="check">
              <div className={styles.check}>
                <span className={styles.checkIcon}>
                  <KindIcon kind={kind} size={22} />
                </span>
                <div className={styles.checkWords}>
                  <strong>{title.trim() || kindOf(kind).label}</strong>
                  <span>
                    {lead ? displayName(lead.name) : "Your own task"} ·{" "}
                    {dueWords({ starts_at: at.toISOString() }, now())}
                  </span>
                </div>
              </div>
              {hasEarly(at, now()) ? (
                <label className={styles.switch}>
                  <span className={styles.switchWords}>
                    <strong>Remind me {EARLY_MINUTES} minutes early</strong>
                  </span>
                  <input
                    type="checkbox"
                    role="switch"
                    className={knob.knob}
                    checked={early}
                    onChange={(event) => setEarly(event.target.checked)}
                  />
                </label>
              ) : null}
              <button
                type="button"
                className={styles.editAll}
                onClick={() => setMode("form")}
              >
                <Pencil size={14} aria-hidden="true" />
                Edit all
              </button>
            </StepPane>
          )}
        </div>
      </Sheet>
    );
  }

  return (
    <Sheet
      open={open}
      onClose={() => {
        if (!busy) onClose();
      }}
      title="Add task"
      wide="center"
      footer={
        <Button
          variant="primary"
          className={styles.add}
          disabled={busy}
          onClick={() => void save()}
        >
          {busy ? "Adding…" : "Add task"}
        </Button>
      }
    >
      <div className={styles.form}>
        <label className={styles.field}>
          <span>What to do</span>
          <input
            type="text"
            value={title}
            maxLength={200}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="Send the brochure"
            autoComplete="off"
          />
        </label>
        <div className={styles.chips} role="group" aria-label="Kind">
          {KINDS.map((key) => {
            const item = kindOf(key);
            return (
              <button
                key={key}
                type="button"
                className={styles.chip}
                aria-pressed={kind === key}
                onClick={() => setKind(key)}
              >
                <KindIcon kind={key} size={15} />
                {item.label}
              </button>
            );
          })}
        </div>

        <div className={styles.field}>
          <span>For which lead (optional)</span>
          <LeadPicker lead={lead} me={me} onPick={setLead} />
        </div>

        <ReminderTime
          label="When"
          pick={pick}
          custom={custom}
          now={now}
          onPick={setPick}
          onCustom={setCustom}
        />

        {hasEarly(reminderAt(pick, custom, now()) ?? now(), now()) ? (
          <label className={styles.switch}>
            <span className={styles.switchWords}>
              <strong>Remind me {EARLY_MINUTES} minutes early</strong>
            </span>
            <input
              type="checkbox"
              role="switch"
              className={knob.knob}
              checked={early}
              onChange={(event) => setEarly(event.target.checked)}
            />
          </label>
        ) : null}
      </div>
    </Sheet>
  );
}
