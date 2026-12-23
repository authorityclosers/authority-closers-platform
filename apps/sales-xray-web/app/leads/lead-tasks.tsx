"use client";

/**
 * The lead's open tasks on the lead, the next one first (work-memory engine):
 * what, when, Snooze and Done (competitor teardown 10, 2 Nov 2026: Snooze
 * beside Done, as in Tasks). A task Sales XRay added by itself from a call says
 * so, with Undo. Everything else about a task is in Tasks.
 */

import { Check, Clock } from "lucide-react";
import { useRef, useState } from "react";

import {
  CallDataError,
  takeBackCommitment,
  type Commitment,
} from "../call-engine/call-data-client";
import { notify } from "../notice-center";
import { ActionSheet } from "./action-sheet";
import page from "./lead-page.module.css";
import {
  LeadsError,
  commandId,
  readLead,
  snoozeTask,
  taskAction,
  type LeadDetail,
  type TaskSnoozeChoice,
  type TaskView,
} from "./leads-client";
import { dueWords, kindOf, onLeadPage, SNOOZES } from "./task-words";
import { changedElsewhere, tasksChanged } from "./tasks-changed";
import styles from "./tasks.module.css";

/** How long a ticked task stays on the lead before it leaves the list. */
const TICK_HOLD_MS = 600;
/** The next few; See more opens the rest, which the heading counts. */
const SHOWN = 3;
/** How the server starts the note of a task that added itself. */
const AUTO_NOTE = /^Auto from call(?: · )?/;

export function LeadTasks({
  detail,
  onChanged,
  agreed = [],
  onTakenBack,
  now = () => new Date(),
}: {
  detail: LeadDetail;
  onChanged: (detail: LeadDetail) => void;
  /** What the lead's calls left open: the tasks that added themselves. */
  agreed?: readonly Commitment[];
  /** One of them was taken back, or is no longer as it was. */
  onTakenBack?: () => void;
  now?: () => Date;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [later, setLater] = useState<TaskView | null>(null);
  const [all, setAll] = useState(false);
  // Ticked here and not yet gone: struck through, its check filled.
  const [ticked, setTicked] = useState<string[]>([]);
  // A second tap sends the same command: an Undo that did arrive, its answer
  // lost on the way, is found done and not refused.
  const undos = useRef(new Map<string, string>());
  const tasks = detail.tasks ?? [];
  if (tasks.length === 0) return null;

  /** The lead as it is now, and every task list on screen with it. A read
   *  that fails takes nothing back: the change itself was made. */
  const reread = async () => {
    tasksChanged();
    try {
      onChanged(await readLead(detail.lead.lead_id));
      return true;
    } catch {
      return false;
    }
  };
  const untick = (task: TaskView) =>
    setTicked((ids) => ids.filter((id) => id !== task.task_id));
  /** The server left the task as it is: somebody got to it first. The lead
   *  reads again, so the task shows as it is now. */
  const elsewhere = async (heading: string, after: TaskView) => {
    notify({
      id: `lead-task-${after.task_id}`,
      tone: "info",
      title: heading,
      message: changedElsewhere(after),
    });
    await reread();
  };

  // Snooze, with the Tasks list's choices ("This evening" only before 5 PM).
  const snooze = async (task: TaskView, choice: TaskSnoozeChoice) => {
    setLater(null);
    setBusy(task.task_id);
    try {
      const after = await snoozeTask(task, choice);
      // A move the server made counts one more, whatever the time it gave.
      if (after.status !== "open" || after.snoozes <= task.snoozes)
        return await elsewhere("Not moved", after);
      notify({
        id: `lead-task-${task.task_id}`,
        tone: "success",
        title: `Moved to ${dueWords(after, now())}`,
        message: task.title,
        timeout: 4000,
      });
      await reread();
    } catch (reason) {
      const kept = reason instanceof LeadsError && reason.kept;
      notify({
        id: `lead-task-${task.task_id}`,
        tone: kept ? "info" : "error",
        title: kept ? "Moved" : "Not moved",
        message: reason instanceof LeadsError ? reason.message : "Try again.",
      });
    } finally {
      setBusy(null);
    }
  };
  const snoozes = SNOOZES.filter(
    (choice) => choice.key !== "evening" || now().getHours() < 17,
  );

  // Back on the list from the Done card's Undo.
  const undo = async (task: TaskView) => {
    try {
      await taskAction(task, "undo");
      untick(task);
      notify({
        id: `lead-task-${task.task_id}`,
        tone: "success",
        title: "Back on your list",
        message: task.title,
        timeout: 3000,
      });
      await reread();
    } catch (reason) {
      const kept = reason instanceof LeadsError && reason.kept;
      if (kept) untick(task);
      notify({
        id: `lead-task-${task.task_id}`,
        tone: kept ? "info" : "error",
        title: kept ? "Back on your list" : "Not undone",
        message: reason instanceof LeadsError ? reason.message : "Try again.",
      });
    }
  };

  // Done ticks at once and holds a moment before the task leaves, with Undo in
  // its card (Redmi QA, 10 Nov 2026: the row just vanished 2-3 s later, with
  // no tick and no Undo).
  const done = async (task: TaskView) => {
    setBusy(task.task_id);
    setTicked((ids) => [...ids, task.task_id]);
    try {
      const saved = await taskAction(task, "done");
      if (saved.status !== "done") {
        untick(task);
        return await elsewhere("Not marked done", saved);
      }
      notify({
        id: `lead-task-${task.task_id}`,
        tone: "success",
        title: "Done",
        message: task.title,
        timeout: 5000,
        action: { label: "Undo", run: () => void undo(saved) },
      });
      await new Promise((resolve) => window.setTimeout(resolve, TICK_HOLD_MS));
      if (await reread()) untick(task);
    } catch (reason) {
      untick(task);
      const kept = reason instanceof LeadsError && reason.kept;
      notify({
        id: `lead-task-${task.task_id}`,
        tone: kept ? "info" : "error",
        title: kept ? `Done: ${task.title}` : "Not marked done",
        message: reason instanceof LeadsError ? reason.message : "Try again.",
      });
    } finally {
      setBusy(null);
    }
  };

  // A task that added itself, taken back in one tap: the server cancels it and
  // puts the seller's own next call back.
  const takeBack = async (task: TaskView, thing: Commitment) => {
    setBusy(task.task_id);
    const command = undos.current.get(thing.id) ?? commandId();
    undos.current.set(thing.id, command);
    try {
      await takeBackCommitment(thing.id, command);
      notify({
        id: `lead-task-${task.task_id}`,
        tone: "success",
        title: "Taken off the plan",
        message: task.title,
        timeout: 4000,
      });
      onTakenBack?.();
      await reread();
    } catch (reason) {
      const elsewhere =
        reason instanceof CallDataError && reason.status === 409;
      notify({
        id: `lead-task-${task.task_id}`,
        tone: elsewhere ? "info" : "error",
        title: "Not undone",
        message:
          reason instanceof CallDataError ? reason.message : "Try again.",
      });
      // Answered or done on another screen: it shows as it is now.
      if (elsewhere) {
        onTakenBack?.();
        await reread();
      }
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className={styles.leadTasks} aria-label="Open tasks">
      <h3>
        {tasks.length === 1 ? "Open task" : `Open tasks (${tasks.length})`}
      </h3>
      <ol className={styles.list}>
        {(all ? tasks : tasks.slice(0, SHOWN)).map((task) => {
          const kind = kindOf(task.kind);
          const Icon = kind.icon;
          const title = onLeadPage(task.title, detail.lead.name);
          const itself = agreed.find(
            (thing) => thing.can_undo && thing.task?.task_id === task.task_id,
          );
          const note = itself ? task.note?.replace(AUTO_NOTE, "") : task.note;
          return (
            <li
              key={task.task_id}
              className={styles.item}
              data-ticked={ticked.includes(task.task_id) || undefined}
            >
              <span className={styles.row} data-static="">
                <span
                  className={styles.icon}
                  data-kind={task.kind}
                  aria-hidden="true"
                >
                  <Icon size={16} />
                </span>
                <span className={styles.text}>
                  {/* The seller's own words ("Send QA brochure"); without
                      them the server names it by its kind, so the kind shows
                      then (Redmi QA, 10 Nov 2026: the row read "WhatsApp"
                      and the words were only in its label). */}
                  <strong>{title || kind.label}</strong>
                  {note ? <small>{note}</small> : null}
                </span>
                <time
                  dateTime={task.starts_at}
                  data-late={task.overdue ? "" : undefined}
                >
                  {dueWords(task, now())}
                </time>
              </span>
              {detail.can_edit ? (
                <span className={styles.acts}>
                  <button
                    type="button"
                    className={styles.act}
                    aria-label={`Later: ${task.title}`}
                    disabled={busy === task.task_id}
                    onClick={() => setLater(task)}
                  >
                    <Clock size={18} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className={styles.act}
                    data-done=""
                    aria-label={`Done: ${task.title}`}
                    disabled={busy === task.task_id}
                    onClick={() => void done(task)}
                  >
                    <Check size={18} aria-hidden="true" />
                  </button>
                </span>
              ) : null}
              {itself ? (
                <span className={styles.itself}>
                  Auto-added from the call
                  {detail.can_edit ? (
                    <button
                      type="button"
                      data-sx-feature="lead_task_take_back"
                      aria-label={`Undo: ${task.title}`}
                      disabled={busy === task.task_id}
                      onClick={() => void takeBack(task, itself)}
                    >
                      Undo
                    </button>
                  ) : null}
                </span>
              ) : null}
            </li>
          );
        })}
      </ol>
      {tasks.length > SHOWN ? (
        <button
          type="button"
          className={page.textAction}
          aria-expanded={all}
          onClick={() => setAll((now) => !now)}
        >
          {all ? "See less" : "See more"}
        </button>
      ) : null}
      <ActionSheet
        open={!!later}
        title="Do it later"
        sub={later?.title}
        onClose={() => setLater(null)}
      >
        <div className={styles.choices}>
          {snoozes.map((choice) => (
            <button
              key={choice.key}
              type="button"
              className={styles.choice}
              onClick={() => later && void snooze(later, choice.key)}
            >
              {choice.label}
            </button>
          ))}
        </div>
      </ActionSheet>
    </section>
  );
}
