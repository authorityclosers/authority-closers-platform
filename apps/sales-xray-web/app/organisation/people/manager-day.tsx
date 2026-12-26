"use client";

/**
 * What whoever leads the team does for one seller, from their page: see the
 * day against the target and change it, hand over the follow-ups that are
 * late, give a task and write a message. The numbers are the Team page's own
 * (team/team-rows.ts), so both say the same.
 */
import { AlarmClock, ListChecks, Target, Undo2 } from "lucide-react";
import { useMemo, useState, useSyncExternalStore } from "react";

import { retryHome, useHomeRead } from "../../dashboard/home-load";
import { displayName } from "../../display-name";
import { WhatsAppLogo } from "../../leads/brand-glyphs";
import {
  commandId,
  giveTask,
  LeadsError,
  readLeads,
  readTeam,
  whatsappHref,
  type RepView,
} from "../../leads/leads-client";
import {
  applyShare,
  leftWords,
  readTeamTargets,
  type SellerTargets,
} from "../../leads/team-engine-client";
import { notify } from "../../notice-center";
import { readEffort } from "../../performance/performance-client";
import { SlideText } from "../../report-library/call-parts";
import { haptic, tick } from "../../ui/haptics";
import { Sheet } from "../../ui/sheet";
import { Initials } from "../family";
import family from "../family.module.css";
import { TargetsSheet } from "../team/targets-sheet";
import team from "../team/team.module.css";
import { count, teamRows, type TeamRow } from "../team/team-rows";
import styles from "./manager-day.module.css";
import { readHandedOver, takeBack } from "./take-back";

const OFFLINE = "Check your connection and try again.";
const words = (error: unknown) =>
  error instanceof LeadsError ? error.message : OFFLINE;

const everyMinute = (onChange: () => void) => {
  const timer = window.setInterval(onChange, 30_000);
  return () => window.clearInterval(timer);
};
const thisMinute = () => Math.floor(Date.now() / 60_000);
const noMinute = () => 0;

/** The most leads one hand-over takes (lead_desk/contracts.py). */
const MOST = 1000;

/** The seller's late follow-ups, the very list Home's number opens. */
export async function lateLeads(personId: string): Promise<string[]> {
  const ids = new Set<string>();
  for (let offset = 0; ids.size < MOST; ) {
    const page = await readLeads({
      scope: "team",
      owner: personId,
      offset,
      more: { side: "inbound", view: "to_call", due: "late" },
    });
    page.leads.forEach((lead) => ids.add(lead.lead_id));
    if (page.next_offset === null || !page.leads.length) break;
    offset = page.next_offset;
  }
  return [...ids].slice(0, MOST);
}

/* ----- Hand over late follow-ups ------------------------------------------ */

const TEAM = "team";

function HandOverSheet({
  open,
  onClose,
  row,
  firstName,
  reps,
  photos,
}: {
  open: boolean;
  onClose: () => void;
  row: TeamRow;
  firstName: string;
  reps: readonly RepView[];
  photos: Readonly<Record<string, string | null | undefined>>;
}) {
  const others = reps
    .filter((rep) => rep.person_id !== row.personId && rep.available)
    .sort((a, b) => a.open_leads - b.open_leads);
  const [to, setTo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const chosen = others.find((rep) => rep.person_id === to) ?? null;
  const close = () => {
    setTo(null);
    onClose();
  };
  const move = async () => {
    if (busy || !to) return;
    setBusy(true);
    const command = commandId();
    try {
      const ids = await lateLeads(row.personId);
      const done = ids.length
        ? await applyShare({
            command_id: command,
            lead_ids: ids,
            rule: "even",
            sellers: chosen
              ? [chosen.person_id]
              : others.map((rep) => rep.person_id),
            spread_all: true,
            preview: false,
          })
        : null;
      const moved = done?.moved ?? 0;
      const left = done ? leftWords(done.left).join(", ") : "";
      haptic(moved ? "success" : "error");
      notify({
        id: "hand-over",
        tone: moved ? "success" : "info",
        title: moved
          ? `${count(moved, "lead")} with ${chosen ? displayName(chosen.name) : "the team"} now`
          : ids.length
            ? "No lead was moved"
            : "Nothing is late any more",
        message: left || undefined,
        timeout: 10_000,
        action:
          moved && done?.undo_until
            ? {
                label: "Undo",
                icon: "none",
                run: () => void takeBack(command, firstName),
              }
            : undefined,
      });
      retryHome();
      close();
    } catch (error) {
      haptic("error");
      notify({
        id: "hand-over",
        tone: "error",
        title: "The leads weren't moved",
        message: words(error),
      });
    } finally {
      setBusy(false);
    }
  };
  const choice = (
    key: string,
    name: string,
    sub: string,
    face: RepView | null,
  ) => (
    <li key={key}>
      <button
        data-sx-feature="person_hand_over_to"
        data-sx-kind="change"
        type="button"
        className={styles.choice}
        aria-pressed={to === key}
        onClick={() => {
          tick();
          setTo(key);
        }}
      >
        {face ? (
          <Initials
            name={face.name}
            id={face.person_id}
            photo={photos[face.person_id] ?? null}
            size={40}
          />
        ) : (
          <span className={family.tile}>
            <ListChecks aria-hidden="true" />
          </span>
        )}
        <span className={styles.choiceText}>
          <strong>
            <SlideText>{name}</SlideText>
          </strong>
          <small>{sub}</small>
        </span>
      </button>
    </li>
  );
  return (
    <Sheet
      data-sx-feature="person_hand_over_sheet"
      open={open}
      onClose={close}
      title="Hand over"
      description={count(row.late, "late follow-up")}
      wide="center"
      footer={
        others.length ? (
          <button
            data-sx-feature="person_hand_over_save"
            type="button"
            className={`${family.primary} ${team.wide}`}
            disabled={busy || !to}
            onClick={() => void move()}
          >
            {busy ? "Moving…" : `Hand over ${count(row.late, "lead")}`}
          </button>
        ) : undefined
      }
    >
      {others.length ? (
        <ul className={styles.choices}>
          {others.length > 1
            ? choice(TEAM, "The whole team", "The same number each", null)
            : null}
          {others.map((rep) =>
            choice(
              rep.person_id,
              displayName(rep.name),
              rep.open_leads
                ? count(rep.open_leads, "open lead")
                : "No open leads",
              rep,
            ),
          )}
        </ul>
      ) : (
        <p className={styles.line}>Nobody else is taking leads now.</p>
      )}
    </Sheet>
  );
}

/* ----- Give a task --------------------------------------------------------- */

const INDIA_MS = 330 * 60_000;

/** This India day and time, some days on. */
function indiaTime(now: number, days: number, hour: number, minute: number) {
  const local = new Date(now + INDIA_MS);
  return new Date(
    Date.UTC(
      local.getUTCFullYear(),
      local.getUTCMonth(),
      local.getUTCDate() + days,
      hour,
      minute,
    ) - INDIA_MS,
  );
}

/** When a task can be due: this evening while there is time left for it. */
export function taskTimes(now: number) {
  const evening = indiaTime(now, 0, 18, 0);
  return [
    ...(evening.getTime() - now > 30 * 60_000
      ? [{ key: "today", label: "Today, 6 pm", at: evening }]
      : []),
    {
      key: "tomorrow",
      label: "Tomorrow, 10:30 am",
      at: indiaTime(now, 1, 10, 30),
    },
  ];
}

const TASKS = [
  "Call every late follow-up first",
  "Listen to your last call and note one thing to improve",
  "Practise your opening before the first call",
] as const;

function TaskSheet({
  open,
  onClose,
  personId,
  firstName,
  now,
}: {
  open: boolean;
  onClose: () => void;
  personId: string;
  firstName: string;
  now: number;
}) {
  const [title, setTitle] = useState("");
  const [when, setWhen] = useState<string | null>(null);
  // Asked, and no answer came: the same task again is the same request, so it
  // is never on the list twice; another task is another request.
  const [asked, setAsked] = useState<{ id: string; what: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const times = taskTimes(now);
  const due = times.find((time) => time.key === when) ?? times[0];
  const close = () => {
    setTitle("");
    setWhen(null);
    onClose();
  };
  const save = async () => {
    const text = title.trim();
    if (busy || !text) return;
    setBusy(true);
    const starts_at = due.at.toISOString();
    const what = `${starts_at} ${text}`;
    const id = asked?.what === what ? asked.id : commandId();
    setAsked({ id, what });
    try {
      await giveTask(personId, { kind: "other", title: text, starts_at }, id);
      haptic("success");
      setAsked(null);
      close();
      notify({
        id: "give-task",
        tone: "success",
        title: `The task is on ${firstName}'s list`,
        timeout: 4000,
      });
    } catch (error) {
      haptic("error");
      notify({
        id: "give-task",
        tone: "error",
        title: "The task wasn't given",
        message: words(error),
      });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      data-sx-feature="person_task_sheet"
      open={open}
      onClose={close}
      title="Give a task"
      description={firstName}
      wide="center"
      footer={
        <button
          data-sx-feature="person_task_save"
          type="button"
          className={`${family.primary} ${team.wide}`}
          disabled={busy || !title.trim()}
          onClick={() => void save()}
        >
          Give task
        </button>
      }
    >
      <div className={styles.form}>
        <ul className={styles.ready} aria-label="Ready tasks">
          {TASKS.map((task) => (
            <li key={task}>
              <button
                data-sx-feature="person_task_ready"
                data-sx-kind="change"
                type="button"
                aria-pressed={title === task}
                onClick={() => {
                  tick();
                  setTitle(task);
                }}
              >
                {task}
              </button>
            </li>
          ))}
        </ul>
        <label className={family.field}>
          <span>Task</span>
          <textarea
            data-sx-feature="person_task_words"
            rows={2}
            maxLength={120}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
          />
        </label>
        <div className={styles.when} role="group" aria-label="Due">
          {times.map((time) => (
            <button
              data-sx-feature="person_task_when"
              data-sx-kind="change"
              key={time.key}
              type="button"
              aria-pressed={due.key === time.key}
              onClick={() => {
                tick();
                setWhen(time.key);
              }}
            >
              {time.label}
            </button>
          ))}
        </div>
      </div>
    </Sheet>
  );
}

/* ----- Write a message ----------------------------------------------------- */

/** Prepared words, from the day's own numbers: praise first where it is
 *  earned, a nudge first where something waits. */
export function messageChoices(row: TeamRow, firstName: string) {
  const praise = {
    key: "praise",
    label: "Praise",
    text: row.calls
      ? `Well done, ${firstName}! ${count(row.calls, "call")} today${
          row.target && row.calls >= row.target ? ", target done" : ""
        }. Keep it up.`
      : `Well done, ${firstName}! Good work. Keep it up.`,
  };
  const nudge = {
    key: "nudge",
    label: "Nudge",
    text: row.late
      ? `Hi ${firstName}, ${count(row.late, "follow-up")} ${
          row.late === 1 ? "is" : "are"
        } late. Please call ${row.late === 1 ? "it" : "them"} first.`
      : row.calls
        ? `Hi ${firstName}, ${count(row.calls, "call")} so far. Need any help today?`
        : `Hi ${firstName}, no calls yet today. Need any help to start?`,
  };
  return row.needs.length ? [nudge, praise] : [praise, nudge];
}

function MessageSheet({
  open,
  onClose,
  row,
  firstName,
}: {
  open: boolean;
  onClose: () => void;
  row: TeamRow;
  firstName: string;
}) {
  const choices = messageChoices(row, firstName);
  const [kind, setKind] = useState<string | null>(null);
  const [own, setOwn] = useState<string | null>(null);
  const picked = choices.find((choice) => choice.key === kind) ?? choices[0];
  const text = own ?? picked.text;
  const close = () => {
    setKind(null);
    setOwn(null);
    onClose();
  };
  return (
    <Sheet
      data-sx-feature="person_message_sheet"
      open={open}
      onClose={close}
      title="Write a message"
      // No number of a teammate is shown in the app: WhatsApp asks who to.
      description={`Choose ${firstName} in WhatsApp`}
      wide="center"
      footer={
        <a
          data-sx-feature="person_message_open"
          className={`${family.primary} ${team.wide}`}
          style={text.trim() ? undefined : { opacity: 0.5 }}
          href={whatsappHref("", text.trim())}
          target="_blank"
          rel="noreferrer"
          aria-disabled={text.trim() ? undefined : true}
          onClick={(event) => {
            if (!text.trim()) event.preventDefault();
            else close();
          }}
        >
          <WhatsAppLogo size={22} />
          Open WhatsApp
        </a>
      }
    >
      <div className={styles.form}>
        <div className={styles.when} role="group" aria-label="Kind">
          {choices.map((choice) => (
            <button
              data-sx-feature="person_message_kind"
              data-sx-kind="change"
              key={choice.key}
              type="button"
              aria-pressed={picked.key === choice.key}
              onClick={() => {
                tick();
                setKind(choice.key);
                setOwn(null);
              }}
            >
              {choice.label}
            </button>
          ))}
        </div>
        <label className={family.field}>
          <span>Message</span>
          <textarea
            data-sx-feature="person_message_words"
            rows={4}
            maxLength={500}
            value={text}
            onChange={(event) => setOwn(event.target.value)}
          />
        </label>
      </div>
    </Sheet>
  );
}

/* ----- Handed over today --------------------------------------------------- */

/** One hand-over of today, with the way back. */
function HandedOver({
  jobId,
  words,
  firstName,
}: {
  jobId: string;
  words: string;
  firstName: string;
}) {
  const [state, setState] = useState<"there" | "busy" | "gone">("there");
  if (state === "gone") return null;
  return (
    <div className={family.row}>
      <span className={family.tile}>
        <Undo2 aria-hidden="true" />
      </span>
      <span className={family.rowText}>
        <span className={styles.title}>{words}</span>
      </span>
      <button
        data-sx-feature="person_hand_over_take_back"
        type="button"
        className={`${family.outline} ${styles.act}`}
        disabled={state === "busy"}
        onClick={() => {
          setState("busy");
          void takeBack(jobId, firstName).then((done) =>
            setState(done ? "gone" : "there"),
          );
        }}
      >
        Take back
      </button>
    </div>
  );
}

/* ----- The card ------------------------------------------------------------ */

type Open = "targets" | "hand-over" | "task" | "message" | null;

export function ManagerDay({
  personId,
  firstName,
}: {
  personId: string;
  firstName: string;
}) {
  // The Team page's own keys: coming from there, the card is there at once.
  const effort = useHomeRead("effort:1", (signal) => readEffort(1, signal));
  const reps = useHomeRead("team:reps", (signal) => readTeam(signal), false);
  const aims = useHomeRead(
    "team:targets",
    (signal) => readTeamTargets(signal),
    false,
  );
  const handed = useHomeRead(`team:handed-over:${personId}`, (signal) =>
    readHandedOver(personId, signal),
  );
  const [saved, setSaved] = useState<{
    over: unknown;
    sellers: SellerTargets[];
  } | null>(null);
  const [open, setOpen] = useState<Open>(null);
  const minute = useSyncExternalStore(everyMinute, thisMinute, noMinute);
  const targets = useMemo(
    () =>
      (saved?.over === aims.value ? saved?.sellers : null) ??
      aims.value?.sellers ??
      [],
    [saved, aims.value],
  );
  const row = useMemo(
    () =>
      effort.value
        ? (teamRows({
            effort: effort.value,
            team: reps.value,
            targets,
            now: minute * 60_000,
          }).find((item) => item.personId === personId) ?? null)
        : null,
    [effort.value, reps.value, targets, minute, personId],
  );
  const waiting =
    (!effort.value && !effort.failed) ||
    (!reps.value && !reps.failed) ||
    (!aims.value && !aims.failed);
  if (waiting)
    return (
      <div className={styles.room} aria-busy="true" aria-label="Loading" />
    );
  // Somebody who works no leads has no day to lead.
  if (!row) return null;
  const week = targets
    .find((item) => item.person_id === personId)
    ?.progress.find(
      (line) => line.metric === "meetings" && line.period === "week",
    );
  const close = () => setOpen(null);
  return (
    <section className={family.card} aria-label={`Lead ${firstName}`}>
      {aims.value ? (
        <div className={family.row}>
          <span className={family.tile}>
            <Target aria-hidden="true" />
          </span>
          <span className={family.rowText}>
            <span className={styles.title}>
              {row.target
                ? `${row.calls} of ${count(row.target, "call")} today`
                : "No daily target"}
            </span>
            {week ? (
              <span className={family.rowSub}>
                {`${week.done} of ${count(week.target, "meeting")} this week`}
              </span>
            ) : null}
          </span>
          <button
            data-sx-feature="person_targets_open"
            type="button"
            className={`${family.outline} ${styles.act}`}
            onClick={() => setOpen("targets")}
          >
            {row.target || week ? "Change" : "Set"}
          </button>
        </div>
      ) : null}
      {row.late ? (
        <div className={family.row}>
          <span className={family.tile} data-tone="amber">
            <AlarmClock aria-hidden="true" />
          </span>
          <span className={family.rowText}>
            <span className={styles.title}>
              {count(row.late, "late follow-up")}
            </span>
          </span>
          {/* Without the team's list nobody can be chosen. */}
          {reps.value ? (
            <button
              data-sx-feature="person_hand_over_open"
              type="button"
              className={`${family.outline} ${styles.act}`}
              onClick={() => setOpen("hand-over")}
            >
              Hand over
            </button>
          ) : null}
        </div>
      ) : null}
      {(handed.value ?? []).map((job) => (
        <HandedOver
          key={job.job_id}
          jobId={job.job_id}
          words={job.words}
          firstName={firstName}
        />
      ))}
      <div className={styles.two}>
        <button
          data-sx-feature="person_task_open"
          type="button"
          className={`${family.neutral} ${styles.act}`}
          onClick={() => setOpen("task")}
        >
          <ListChecks size={18} aria-hidden="true" />
          Give a task
        </button>
        <button
          data-sx-feature="person_message_write"
          type="button"
          className={`${family.neutral} ${styles.act}`}
          onClick={() => setOpen("message")}
        >
          <WhatsAppLogo size={20} />
          Message
        </button>
      </div>
      <TargetsSheet
        open={open === "targets"}
        onClose={close}
        people={[row]}
        who={firstName}
        current={targets}
        // The answer is the whole team's; whoever has no target is not in it.
        onSaved={(sellers) => setSaved({ over: aims.value, sellers })}
      />
      <HandOverSheet
        open={open === "hand-over"}
        onClose={close}
        row={row}
        firstName={firstName}
        reps={reps.value?.reps ?? []}
        photos={Object.fromEntries(
          (effort.value?.sellers ?? []).map((seller) => [
            seller.person_id,
            seller.photo_url,
          ]),
        )}
      />
      <TaskSheet
        open={open === "task"}
        onClose={close}
        personId={personId}
        firstName={firstName}
        now={minute * 60_000}
      />
      <MessageSheet
        open={open === "message"}
        onClose={close}
        row={row}
        firstName={firstName}
      />
    </section>
  );
}
