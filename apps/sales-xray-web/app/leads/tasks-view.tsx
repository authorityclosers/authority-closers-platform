"use client";

/**
 * Tasks: a person's own promises on one page, the late ones first, then today's,
 * then what is coming. Each row has its tick, its words (a tap changes them),
 * its time (a tap moves it) and its lead (a tap opens the lead). Done takes a
 * task off with an Undo. A task of your own has no lead (migration 0147), so
 * its row has none to open. Home's "N overdue" lands on Overdue, the first
 * group (?tasks=overdue).
 */

import {
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  CloudOff,
  ListTodo,
  MapPin,
  Plus,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { displayName } from "../display-name";
import { useCanHere } from "../workspace-role";
import { notify } from "../notice-center";
import glass from "../dashboard/needs-now.module.css";
import { SlideText } from "../report-library/call-parts";
import { useLastAnswer } from "../shell/last-answer";
import { tick } from "../ui/haptics";
import { Button, Empty } from "../ui/kit";
import { late } from "../ui/late";
import { ActionSheet } from "./action-sheet";
import { InlineEmpty } from "./desk-view";
import { TasksWait } from "./leads-skeleton";
import { useListLoadWatch } from "./load-watch";
import {
  LeadsError,
  readTasks,
  snoozeTask,
  taskAction,
  type TaskBucket,
  type TaskList,
  type ListedTask,
  type TaskSnoozeChoice,
} from "./leads-client";
import {
  BUCKETS,
  SNOOZES,
  dueWords,
  forWhom,
  fromWhom,
  keptTasks,
  kindOf,
} from "./task-words";
import {
  changedElsewhere,
  tasksChanged,
  useTasksChanged,
  useTasksFresh,
} from "./tasks-changed";
import { useKeepTasksRoom } from "./tasks-room";
import styles from "./tasks-page.module.css";
import sheet from "./tasks.module.css";

export { forWhom };

const AddTaskSheet = late(() =>
  import("./add-task-sheet").then((module) => module.AddTaskSheet),
);

const EditTaskSheet = late(() =>
  import("./edit-task-sheet").then((module) => module.EditTaskSheet),
);

type Lists = Record<TaskBucket, TaskList>;

/** How many of what is coming show at first; the rest is one tap away. */
const COMING = 8;
/** How long a ticked row takes to leave (tasks-page.module.css). */
const LEAVES = 420;

/** A write the phone kept counts as made: it goes when Sales X-Ray answers. */
function kept(reason: unknown): reason is LeadsError {
  return reason instanceof LeadsError && reason.kept === true;
}

export function TasksView({
  onOpen,
  onCall,
  now = () => new Date(),
  me = null,
}: {
  onOpen: (leadId: string) => void;
  /** Call the lead of a task to call, through the lead page's own Call. */
  onCall?: (leadId: string) => void;
  now?: () => Date;
  /** The viewer: a task that isn't theirs says whose it is. */
  me?: string | null;
}) {
  // Who works no leads (a viewer) can't call from here: the lead only opened.
  const calls = useCanHere()("leads.work") === true;
  const [round, setRound] = useState(0);
  const [read, setLists] = useState<Lists | null>(null);
  // Today's lists as they stood last; yesterday's are never drawn as today's.
  const { last, keep, refused } = useLastAnswer<Lists>(
    keptTasks(now()),
    (value) =>
      BUCKETS.every(({ key }) => Array.isArray((value as Lists)[key].tasks)),
  );
  const [denied, setDenied] = useState(false);
  const lists = read ?? (denied ? null : last);
  // A read that failed: its words, for the page's own Try again.
  const [failed, setFailed] = useState<{
    round: number;
    message: string;
  } | null>(null);
  // Taken off this list while the change is on its way (or kept on the phone).
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  // Ticked a moment ago: the row says so, then leaves.
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [later, setLater] = useState<ListedTask | null>(null);
  const [changing, setChanging] = useState<ListedTask | null>(null);
  const [whole, setWhole] = useState(false);
  // A new form each time + opens it.
  const [adding, setAdding] = useState({ open: false, round: 0 });

  useEffect(() => {
    const controller = new AbortController();
    Promise.all(
      BUCKETS.map(({ key }) => readTasks(key, controller.signal)),
    ).then(
      ([overdue, today, upcoming]) => {
        const lists = { overdue, today, upcoming };
        keep(lists);
        setLists(lists);
      },
      (reason: unknown) => {
        if (reason instanceof DOMException && reason.name === "AbortError")
          return;
        if (refused(reason)) {
          setDenied(true);
          setLists(null);
        }
        setFailed({
          round,
          message:
            reason instanceof LeadsError
              ? reason.message
              : "Your tasks didn't load",
        });
      },
    );
    return () => controller.abort();
  }, [round, keep, refused]);

  const failure = failed && failed.round === round ? failed : null;
  // Never loading boxes for ever (simplify pass, 2 Nov 2026): a slow or failed
  // read says so in the corner card with Retry, as the Leads list does.
  useListLoadWatch({
    question: "tasks",
    waiting: !lists && !failure,
    failed: !!failure,
    showing: !!lists,
    onRetry: () => setRound((value) => value + 1),
  });
  const groups = BUCKETS.map((bucket) => ({
    ...bucket,
    tasks: (lists?.[bucket.key].tasks ?? []).filter(
      (task) => !gone.has(task.task_id),
    ),
  })).filter((group) => group.tasks.length > 0);
  const standing = useRef<HTMLDivElement>(null);
  useKeepTasksRoom(
    standing,
    groups.map(({ key, tasks }) => `${key}${tasks.length}`).join(),
  );
  const reload = () => setRound((value) => value + 1);
  // A task added from the header's + or a lead lists at once (218, 219).
  useTasksChanged(reload);
  // Left open: read again on coming back to the app, and on a new day.
  useTasksFresh();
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
      // This page, or the one the person is on by now.
      tasksChanged();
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

  const leaving = useRef(new Set<number>());
  useEffect(() => {
    const timers = leaving.current;
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, []);
  /** The tick fills and the row closes up, then it is off the page. */
  const leave = (task: ListedTask) => {
    const mark = (on: boolean) =>
      setTicked((value) => {
        const next = new Set(value);
        if (on) next.add(task.task_id);
        else next.delete(task.task_id);
        return next;
      });
    mark(true);
    const timer = window.setTimeout(() => {
      leaving.current.delete(timer);
      hide(task, true);
      mark(false);
    }, LEAVES);
    leaving.current.add(timer);
    return () => {
      window.clearTimeout(timer);
      leaving.current.delete(timer);
      mark(false);
      hide(task, false);
    };
  };

  /** The server left the task as it is: somebody got to it first. Its row is
   *  back and the lists read again: still open, it shows as it is now. */
  const elsewhere = (heading: string, after: ListedTask, back: () => void) => {
    back();
    notify({
      id: `task-change-${after.task_id}`,
      tone: "info",
      title: heading,
      message: changedElsewhere(after),
    });
    reload();
  };

  const done = async (task: ListedTask) => {
    tick();
    const back = leave(task);
    try {
      const after = await taskAction(task, "done");
      if (after.status !== "done")
        return elsewhere("Not marked done", after, back);
      notify({
        id: `task-done-${task.task_id}`,
        tone: "success",
        title: `Done: ${task.title}`,
        action: { label: "Undo", run: () => void undo(after) },
        timeout: 6000,
      });
      window.setTimeout(reload, LEAVES);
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
      back();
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
      // A move the server made counts one more, whatever the time it gave.
      if (after.status !== "open" || after.snoozes <= task.snoozes)
        return elsewhere("Not moved", after, () => hide(task, false));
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

  const add = () =>
    setAdding((form) => ({ open: true, round: form.round + 1 }));

  return (
    <section className={styles.page} aria-labelledby="tasks-heading">
      <h1 id="tasks-heading" className={styles.title}>
        Tasks
      </h1>
      <button
        type="button"
        className={styles.add}
        data-sx-feature="tasks_add"
        aria-haspopup="dialog"
        onClick={add}
      >
        <span className={`${glass.go} ${glass.glass}`} aria-hidden="true">
          <Plus size={20} strokeWidth={2.4} />
        </span>
        Add task
      </button>
      {failure && !lists ? (
        <InlineEmpty
          icon={CloudOff}
          title={failure.message}
          text="Your tasks are safe. Try again in a moment."
          action={<Button onClick={reload}>Try again</Button>}
        />
      ) : !lists ? (
        <div className={styles.groups} aria-busy="true" aria-label="Loading">
          <TasksWait />
        </div>
      ) : groups.length === 0 ? (
        <Empty
          icon={ListTodo}
          title="No tasks"
          text="Add one and your phone reminds you in time."
        />
      ) : (
        <div
          ref={standing}
          className={styles.groups}
          data-count={groups.length}
        >
          {groups.map(({ key, label, tasks }) => {
            const shown =
              key === "upcoming" && !whole ? tasks.slice(0, COMING) : tasks;
            return (
              <section
                key={key}
                className={styles.group}
                data-bucket={key}
                aria-labelledby={`tasks-${key}`}
              >
                <h2 id={`tasks-${key}`}>
                  {label} <b>{tasks.length}</b>
                </h2>
                <ol className={styles.list}>
                  {shown.map((task) => (
                    <Row
                      key={task.task_id}
                      task={task}
                      ticked={ticked.has(task.task_id)}
                      whose={forWhom(task, me) || fromWhom(task, me)}
                      due={dueWords(task, now())}
                      onDone={() => void done(task)}
                      onLater={() => setLater(task)}
                      onChange={() => setChanging(task)}
                      onOpen={onOpen}
                      onCall={calls ? onCall : undefined}
                    />
                  ))}
                </ol>
                {shown.length < tasks.length ? (
                  <button
                    type="button"
                    className={styles.more}
                    data-sx-feature="tasks_show_all_coming"
                    onClick={() => setWhole(true)}
                  >
                    Show all {tasks.length}
                    <ChevronDown size={18} aria-hidden="true" />
                  </button>
                ) : null}
              </section>
            );
          })}
        </div>
      )}
      <ActionSheet
        open={!!later}
        title="Do it later"
        sub={later?.title}
        onClose={() => setLater(null)}
      >
        <div className={sheet.choices}>
          {snoozes.map((choice) => (
            <button
              key={choice.key}
              type="button"
              className={sheet.choice}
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
          onAdded={() => {
            setAdding((form) => ({ ...form, open: false }));
            reload();
          }}
        />
      ) : null}
      {changing ? (
        <EditTaskSheet
          key={changing.task_id}
          task={changing}
          onClose={() =>
            // It slides away first: a task opened meanwhile stays open.
            setChanging((open) =>
              open?.task_id === changing.task_id ? null : open,
            )
          }
          onChanged={reload}
          now={now}
        />
      ) : null}
    </section>
  );
}

function Row({
  task,
  ticked,
  whose,
  due,
  onDone,
  onLater,
  onChange,
  onOpen,
  onCall,
}: {
  task: ListedTask;
  ticked: boolean;
  /** "for Priya" when it isn't the viewer's own, "From Asha" when Asha gave it. */
  whose: string;
  due: string;
  onDone: () => void;
  onLater: () => void;
  onChange: () => void;
  onOpen: (leadId: string) => void;
  onCall?: (leadId: string) => void;
}) {
  const kind = kindOf(task.kind);
  const leadId = task.lead_id;
  return (
    <li
      className={styles.item}
      data-ticked={ticked ? "" : undefined}
      data-late={task.overdue ? "" : undefined}
    >
      <div>
        <button
          type="button"
          className={styles.tick}
          data-sx-feature="tasks_done"
          aria-label={`Done: ${task.title}`}
          disabled={ticked}
          onClick={onDone}
        >
          <span>
            <Check size={16} strokeWidth={3} aria-hidden="true" />
          </span>
        </button>
        <div className={styles.body}>
          <button
            type="button"
            className={styles.words}
            data-sx-feature="tasks_change"
            aria-label={`Change: ${task.title}`}
            onClick={onChange}
          >
            <strong>{task.title}</strong>
            {task.note ? <small>{task.note}</small> : null}
            {task.location ? (
              <small>
                <MapPin size={13} aria-hidden="true" />
                {task.location}
              </small>
            ) : null}
          </button>
          <div className={styles.facts}>
            <button
              type="button"
              className={styles.when}
              data-sx-feature="tasks_later"
              aria-label={`Later: ${task.title}`}
              onClick={onLater}
            >
              <Clock size={14} strokeWidth={2.4} aria-hidden="true" />
              <time dateTime={task.starts_at}>{due}</time>
            </button>
            {leadId && task.lead_name ? (
              <button
                type="button"
                className={styles.lead}
                data-lead-row=""
                data-sx-feature="tasks_open_lead"
                onClick={() => onOpen(leadId)}
              >
                <SlideText>{displayName(task.lead_name)}</SlideText>
                <ChevronRight size={14} strokeWidth={2.4} aria-hidden="true" />
              </button>
            ) : null}
            {whose ? <span className={styles.whose}>{whose}</span> : null}
          </div>
        </div>
        {leadId && task.kind === "call_back" && onCall ? (
          // The phone at a call's end calls, as on every other list.
          <button
            type="button"
            className={styles.kind}
            data-kind={task.kind}
            data-sx-feature="tasks_call"
            aria-label={`Call ${displayName(task.lead_name ?? "") || "this lead"}`}
            disabled={ticked}
            onClick={() => onCall(leadId)}
          >
            <span>
              <kind.icon size={18} strokeWidth={2} aria-hidden="true" />
            </span>
          </button>
        ) : (
          <span
            className={styles.kind}
            data-kind={task.kind}
            title={kind.label}
            role="img"
            aria-label={kind.label}
          >
            <kind.icon size={18} strokeWidth={2} aria-hidden="true" />
          </span>
        )}
      </div>
    </li>
  );
}
