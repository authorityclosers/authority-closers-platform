"use client";

/**
 * A task, opened from Tasks: its words, kind, time and note, all to change in
 * one place. Save sends only what changed; Remove takes the task away, with an
 * Undo in the notice that says so. A task somebody changed, finished or removed
 * in the meantime stays as they left it, and the notice says that instead.
 */

import { Trash2 } from "lucide-react";
import { useState } from "react";

import { notify } from "../notice-center";
import { Button } from "../ui/kit";
import { Sheet } from "../ui/sheet";
import {
  LeadsError,
  taskAction,
  type ListedTask,
  type TaskKind,
} from "./leads-client";
import { changeTask, type TaskEdit } from "./task-client";
import { TASK_KINDS, dueWords, localInput, quickTimes } from "./task-words";
import { tasksChanged } from "./tasks-changed";
import styles from "./tasks-page.module.css";

/** What happened to a task in the meantime, by how it stands now. */
const MEANWHILE: Record<ListedTask["status"], string> = {
  open: "changed",
  done: "finished",
  cancelled: "removed",
};

/** What the form changed, and nothing else. */
export function editOf(
  task: Pick<ListedTask, "title" | "kind" | "starts_at" | "note">,
  form: { title: string; kind: TaskKind; at: string; note: string },
): TaskEdit {
  const title = form.title.trim();
  const at = new Date(form.at);
  const edit: TaskEdit = {};
  if (title && title !== task.title) edit.title = title;
  if (form.kind !== task.kind) edit.kind = form.kind;
  if (
    !Number.isNaN(at.getTime()) &&
    form.at !== localInput(new Date(task.starts_at))
  )
    edit.starts_at = at.toISOString();
  if (form.note.trim() !== (task.note ?? "")) edit.note = form.note.trim();
  return edit;
}

export function EditTaskSheet({
  task,
  onClose,
  onChanged,
  now = () => new Date(),
}: {
  /** The task to change; a new sheet for each. */
  task: ListedTask;
  onClose: () => void;
  /** Saved or removed: the lists read again. */
  onChanged: () => void;
  now?: () => Date;
}) {
  const [open, setOpen] = useState(true);
  const [title, setTitle] = useState(task.title);
  const [kind, setKind] = useState<TaskKind>(task.kind);
  const [at, setAt] = useState(() => localInput(new Date(task.starts_at)));
  const [note, setNote] = useState(task.note ?? "");
  const [busy, setBusy] = useState(false);
  const edit = editOf(task, { title, kind, at, note });
  const same = Object.keys(edit).length === 0;
  const shut = () => {
    setOpen(false);
    // The sheet slides away before it goes.
    window.setTimeout(onClose, 320);
  };
  const failed = (heading: string, reason: unknown) =>
    notify({
      id: `task-change-${task.task_id}`,
      tone: "error",
      title: heading,
      message: reason instanceof LeadsError ? reason.message : "Try again.",
    });

  /** The server left the task as it is: it is no longer the one shown here. */
  const elsewhere = (heading: string, after: Pick<ListedTask, "status">) =>
    notify({
      id: `task-change-${task.task_id}`,
      tone: "info",
      title: heading,
      message: `This task was ${MEANWHILE[after.status]} elsewhere.`,
    });

  const save = async () => {
    if (busy || !title.trim()) return;
    if (same) return shut();
    setBusy(true);
    try {
      const after = await changeTask(task, edit);
      // Saved when what was sent came back, on a task that is still open.
      const missing = editOf(after, { title, kind, at, note });
      if (
        after.status !== "open" ||
        Object.keys(edit).some((field) => field in missing)
      )
        elsewhere("Not saved", after);
      else
        notify({
          id: `task-change-${task.task_id}`,
          tone: "success",
          title: edit.starts_at
            ? `Saved for ${dueWords(after, now())}`
            : "Task saved",
          timeout: 3000,
        });
      onChanged();
      shut();
    } catch (reason) {
      setBusy(false);
      failed("Not saved", reason);
    }
  };

  const remove = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const after = await taskAction(task, "cancel");
      if (after.status !== "cancelled") elsewhere("Not removed", after);
      else
        notify({
          id: `task-removed-${task.task_id}`,
          tone: "success",
          title: `Removed: ${task.title}`,
          action: {
            label: "Undo",
            run: () =>
              void taskAction(after, "undo").then(
                () => {
                  onChanged();
                  // The person may be on another page by now: its list too.
                  tasksChanged();
                },
                (reason) => failed("Not brought back", reason),
              ),
          },
          timeout: 6000,
        });
      onChanged();
      shut();
    } catch (reason) {
      setBusy(false);
      failed("Not removed", reason);
    }
  };

  return (
    <Sheet
      data-sx-feature="tasks_edit_sheet"
      open={open}
      onClose={shut}
      title="Change task"
      wide="center"
      footer={
        <div className={styles.editFoot}>
          <button
            type="button"
            className={styles.remove}
            data-sx-feature="tasks_edit_remove"
            disabled={busy}
            onClick={() => void remove()}
          >
            <Trash2 size={18} aria-hidden="true" />
            Remove
          </button>
          <Button
            variant="primary"
            className={styles.saveTask}
            data-sx-feature="tasks_edit_save"
            disabled={busy || !title.trim()}
            onClick={() => void save()}
          >
            Save
          </Button>
        </div>
      }
    >
      <form
        className={styles.edit}
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <label className={styles.field}>
          <span>What to do</span>
          <input
            data-sx-feature="tasks_edit_title"
            value={title}
            maxLength={200}
            autoComplete="off"
            aria-invalid={!title.trim()}
            onChange={(event) => setTitle(event.target.value)}
          />
        </label>
        <div className={styles.kinds} role="group" aria-label="Kind">
          {TASK_KINDS.filter(
            (item) => item.key !== "call_back" || task.kind === "call_back",
          ).map(({ key, label, icon: Icon }) => (
            <button
              key={key}
              type="button"
              data-sx-feature="tasks_edit_kind"
              aria-pressed={kind === key}
              onClick={() => setKind(key)}
            >
              <Icon size={16} aria-hidden="true" />
              {label}
            </button>
          ))}
        </div>
        <label className={styles.field}>
          <span>When</span>
          <input
            data-sx-feature="tasks_edit_when"
            type="datetime-local"
            value={at}
            onChange={(event) => setAt(event.target.value)}
          />
        </label>
        <div className={styles.kinds} role="group" aria-label="Quick times">
          {quickTimes(now()).map((time) => (
            <button
              key={time.key}
              type="button"
              data-sx-feature="tasks_edit_quick_time"
              aria-pressed={at === localInput(time.at)}
              onClick={() => setAt(localInput(time.at))}
            >
              {time.label}
            </button>
          ))}
        </div>
        <label className={styles.field}>
          <span>Note</span>
          <textarea
            data-sx-feature="tasks_edit_note"
            rows={2}
            maxLength={1000}
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
        </label>
      </form>
    </Sheet>
  );
}
