"use client";

/**
 * Tasks (owner, 24 Oct 2026; work-memory engine): the seller's own promises, in
 * three lists: Overdue, Today and Upcoming, earliest first. Done takes a task
 * off with an Undo; Later moves it by 15 minutes, an hour, to this evening or
 * tomorrow. A tap anywhere else opens the lead. + adds one (owner order, 30
 * Oct 2026, fix 4), and the list then shows the tab it landed in. A task of
 * your own has no lead (migration 0147): its row says so and opens nothing.
 */

import {
  Check,
  Clock,
  CloudOff,
  ListTodo,
  MapPin,
  Plus,
  RotateCcw,
} from "lucide-react";
import dynamic from "next/dynamic";
import { useEffect, useState } from "react";

import { displayName } from "../display-name";
import { notify } from "../notice-center";
import { Button, Empty, Segmented, Skeleton } from "../ui/kit";
import { ActionSheet } from "./action-sheet";
import { InlineEmpty } from "./desk-view";
import { useListLoadWatch } from "./load-watch";
import {
  LeadsError,
  readTasks,
  snoozeTask,
  taskAction,
  type TaskBucket,
  type TaskList,
  type TaskListing,
  type ListedTask,
  type TaskSnoozeChoice,
} from "./leads-client";
import {
  BUCKETS,
  SNOOZES,
  bucketFor,
  bucketLabel,
  dueWords,
  kindOf,
} from "./task-words";
import { useTasksChanged } from "./tasks-changed";
import styles from "./tasks.module.css";

const AddTaskSheet = dynamic(
  () => import("./add-task-sheet").then((module) => module.AddTaskSheet),
  { ssr: false },
);

type Loaded = TaskList & { view: TaskListing; round: number };

/** A write the phone kept counts as made: it goes when Sales X-Ray answers. */
function kept(reason: unknown): reason is LeadsError {
  return reason instanceof LeadsError && reason.kept === true;
}

/** The task's lead, once: not when the title already names them ("Call back
 *  Asha"); "Your own" for a task on no lead. */
function leadWords(task: { title: string; lead_name: string | null }): string {
  if (!task.lead_name) return "Your own";
  const name = displayName(task.lead_name);
  return task.title.toLowerCase().includes(name.toLowerCase()) ? "" : name;
}

/** Whose a task is when it isn't the viewer's own: "for Priya" (orchestrator, owner
 *  bugs 218-219, 15 Nov 2026: a task added on a seller's lead stays the seller's). */
export function forWhom(
  task: { owner_person_id: string | null; owner_name?: string | null },
  me: string | null | undefined,
): string {
  if (!me || !task.owner_person_id || task.owner_person_id === me) return "";
  const first = task.owner_name?.trim().split(/\s+/)[0];
  return first ? `for ${first}` : "";
}

export function TasksView({
  onOpen,
  now = () => new Date(),
  me = null,
  desktopView,
  onView,
}: {
  onOpen: (leadId: string) => void;
  now?: () => Date;
  /** The viewer: a task that isn't theirs says whose it is. */
  me?: string | null;
  desktopView?: TaskListing;
  onView?: (view: TaskListing) => void;
}) {
  // Home's "N overdue" opens Overdue (?tasks=overdue); Today otherwise.
  const [localView, setView] = useState<TaskBucket>(() => {
    if (typeof window === "undefined") return "today";
    const asked = new URLSearchParams(window.location.search).get("tasks");
    return asked === "overdue" || asked === "upcoming" ? asked : "today";
  });
  const view = desktopView ?? localView;
  const Heading = desktopView ? "h2" : "h1";
  const [round, setRound] = useState(0);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  // A read that failed: its words, for the list's own Try again.
  const [failed, setFailed] = useState<{
    view: TaskListing;
    round: number;
    message: string;
  } | null>(null);
  // Taken off this list while the change is on its way (or kept on the phone).
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const [later, setLater] = useState<ListedTask | null>(null);
  // A new form each time + opens it.
  const [adding, setAdding] = useState({ open: false, round: 0 });

  useEffect(() => {
    const controller = new AbortController();
    readTasks(view, controller.signal).then(
      (list) => setLoaded({ ...list, view, round }),
      (reason: unknown) => {
        if (reason instanceof DOMException && reason.name === "AbortError")
          return;
        setFailed({
          view,
          round,
          message:
            reason instanceof LeadsError
              ? reason.message
              : "Your tasks didn't load",
        });
      },
    );
    return () => controller.abort();
  }, [view, round]);

  const shown = loaded && loaded.view === view ? loaded : null;
  const failure =
    failed && failed.view === view && failed.round === round ? failed : null;
  // Never loading boxes for ever (simplify pass, 2 Nov 2026): a slow or failed
  // read says so in the corner card with Retry, as the Leads list does.
  useListLoadWatch({
    question: `tasks:${view}`,
    waiting: !shown && !failure,
    failed: !!failure,
    showing: !!shown,
    onRetry: () => setRound((value) => value + 1),
  });
  const tasks = (shown?.tasks ?? []).filter((task) => !gone.has(task.task_id));
  const reload = () => setRound((value) => value + 1);
  // A task added from the header's + or a lead lists at once (218, 219).
  useTasksChanged(reload);
  const hide = (task: ListedTask, hidden: boolean) =>
    setGone((value) => {
      const next = new Set(value);
      if (hidden) next.add(task.task_id);
      else next.delete(task.task_id);
      return next;
    });

  const undo = async (task: ListedTask) => {
    try {
      await taskAction(task, "undo");
      hide(task, false);
      reload();
    } catch (reason) {
      if (kept(reason)) return;
      notify({
        id: `task-undo-${task.task_id}`,
        tone: "error",
        title: "Not undone",
        message: reason instanceof LeadsError ? reason.message : "Try again.",
      });
    }
  };

  const done = async (task: ListedTask) => {
    hide(task, true);
    try {
      const after = await taskAction(task, "done");
      notify({
        id: `task-done-${task.task_id}`,
        tone: "success",
        title: `Done: ${task.title}`,
        action: { label: "Undo", run: () => void undo(after) },
        timeout: 6000,
      });
      reload();
    } catch (reason) {
      if (kept(reason)) {
        notify({
          id: `task-kept-${task.task_id}`,
          tone: "info",
          title: `Done: ${task.title}`,
          message: reason.message,
        });
        return;
      }
      hide(task, false);
      notify({
        id: `task-done-failed-${task.task_id}`,
        tone: "error",
        title: "Not marked done",
        message: reason instanceof LeadsError ? reason.message : "Try again.",
      });
    }
  };

  const snooze = async (task: ListedTask, choice: TaskSnoozeChoice) => {
    setLater(null);
    hide(task, true);
    try {
      const after = await snoozeTask(task, choice);
      notify({
        id: `task-later-${task.task_id}`,
        tone: "success",
        title: `Moved to ${dueWords(after, now())}`,
        timeout: 4000,
      });
      hide(task, false);
      reload();
    } catch (reason) {
      if (kept(reason)) {
        notify({
          id: `task-kept-${task.task_id}`,
          tone: "info",
          title: "Moved",
          message: reason.message,
        });
        return;
      }
      hide(task, false);
      notify({
        id: `task-later-failed-${task.task_id}`,
        tone: "error",
        title: "Not moved",
        message: reason instanceof LeadsError ? reason.message : "Try again.",
      });
    }
  };

  const hour = now().getHours();
  const snoozes = SNOOZES.filter(
    (choice) => choice.key !== "evening" || hour < 17,
  );

  return (
    <section className={styles.tasks} aria-labelledby="tasks-heading">
      {/* The screen's own title, so its one h1: the page had none, and the
          title read as a heading-sized label over the lists' switch (QA
          robot 62d680b6, 9 Nov 2026, /leads?tab=tasks at 360, seen 104
          times). The same class: it looks as it did. */}
      <Heading id="tasks-heading" className={styles.title}>
        Tasks
      </Heading>
      <div className={styles.head}>
        <Segmented
          label="Which tasks"
          items={[
            ...BUCKETS.map((bucket) => ({
              key: bucket.key,
              label: bucketLabel(
                bucket,
                shown?.counts ?? loaded?.counts ?? null,
              ),
            })),
            ...(desktopView ? [{ key: "done" as const, label: "Done" }] : []),
          ]}
          value={view}
          onChange={(next) => {
            if (onView) onView(next);
            else if (next !== "done") setView(next);
          }}
        />
        <button
          type="button"
          className={styles.add}
          aria-label="Add task"
          aria-haspopup="dialog"
          onClick={() =>
            setAdding((form) => ({ open: true, round: form.round + 1 }))
          }
        >
          <Plus size={20} aria-hidden="true" />
        </button>
      </div>
      {failure && !shown ? (
        <InlineEmpty
          icon={CloudOff}
          title={failure.message}
          text="Your tasks are safe. Try again in a moment."
          action={<Button onClick={reload}>Try again</Button>}
        />
      ) : !shown ? (
        <ol className={styles.list} aria-busy="true">
          {Array.from({ length: 5 }, (_, index) => (
            <li key={index} className={styles.skeleton}>
              <Skeleton width={32} height={32} />
              <Skeleton width="60%" height={14} />
            </li>
          ))}
        </ol>
      ) : tasks.length === 0 ? (
        <Empty
          icon={ListTodo}
          title={
            view === "overdue"
              ? "Nothing overdue"
              : view === "today"
                ? "Nothing due today"
                : view === "done"
                  ? "No completed tasks"
                  : "Nothing coming up"
          }
          text={view === "done" ? undefined : "Add one with +."}
        />
      ) : (
        <ol
          className={styles.list}
          aria-label={`${view} tasks, ${view === "done" ? "latest" : "earliest"} first`}
        >
          {tasks.map((task) => {
            const kind = kindOf(task.kind);
            const Icon = kind.icon;
            const leadId = task.lead_id;
            const body = (
              <>
                <span
                  className={styles.icon}
                  data-kind={task.kind}
                  aria-hidden="true"
                >
                  <Icon size={16} />
                </span>
                <span className={styles.text}>
                  <strong>{task.title}</strong>
                  <span>
                    {[kind.label, leadWords(task), forWhom(task, me)]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                  {task.location ? (
                    <small>
                      <MapPin size={12} aria-hidden="true" /> {task.location}
                    </small>
                  ) : null}
                  {task.note ? <small>{task.note}</small> : null}
                </span>
                <time
                  dateTime={task.starts_at}
                  data-late={task.overdue ? "" : undefined}
                >
                  {dueWords(task, now())}
                </time>
              </>
            );
            return (
              <li key={task.task_id} className={styles.item}>
                {leadId ? (
                  <button
                    type="button"
                    className={styles.row}
                    data-lead-row=""
                    onClick={() => onOpen(leadId)}
                  >
                    {body}
                  </button>
                ) : (
                  <span className={styles.row} data-static="">
                    {body}
                  </span>
                )}
                <span className={styles.acts}>
                  {view === "done" ? (
                    <button
                      type="button"
                      className={styles.act}
                      aria-label={`Reopen: ${task.title}`}
                      onClick={() => void undo(task)}
                    >
                      <RotateCcw size={18} aria-hidden="true" />
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        className={styles.act}
                        aria-label={`Later: ${task.title}`}
                        onClick={() => setLater(task)}
                      >
                        <Clock size={18} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className={styles.act}
                        data-done=""
                        aria-label={`Done: ${task.title}`}
                        onClick={() => void done(task)}
                      >
                        <Check size={18} aria-hidden="true" />
                      </button>
                    </>
                  )}
                </span>
              </li>
            );
          })}
        </ol>
      )}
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
      {adding.round > 0 ? (
        <AddTaskSheet
          key={adding.round}
          open={adding.open}
          onClose={() => setAdding((form) => ({ ...form, open: false }))}
          onAdded={(at) => {
            setAdding((form) => ({ ...form, open: false }));
            // The list shows the tab the new task landed in.
            const next = bucketFor(at, now());
            if (onView) onView(next);
            else setView(next);
            reload();
          }}
        />
      ) : null}
    </section>
  );
}
