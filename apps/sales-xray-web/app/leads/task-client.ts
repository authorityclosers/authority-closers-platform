/** Changes a task: its words, kind, time or note, on the revision this device
 *  saw (PATCH /v1/lead-desk/tasks/{id}). What is left out stays as it is; a
 *  meeting's end goes with its start. The answer is the task as it stands now:
 *  one changed elsewhere first comes back without this change. */
import {
  commandId,
  deskJson,
  deskRequest,
  type ListedTask,
  type TaskKind,
} from "./leads-client";

export type TaskEdit = {
  title?: string;
  kind?: TaskKind;
  starts_at?: string;
  note?: string;
};

export function changeTask(
  task: Pick<ListedTask, "task_id" | "revision">,
  edit: TaskEdit,
  command = commandId(),
) {
  return deskRequest<ListedTask>(
    `/tasks/${encodeURIComponent(task.task_id)}`,
    deskJson("PATCH", {
      command_id: command,
      expected_revision: task.revision,
      client_at: new Date().toISOString(),
      ...edit,
    }),
  );
}
