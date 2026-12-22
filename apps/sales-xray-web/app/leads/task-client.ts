/** Changes a task: its words, kind, time or note, on the revision this device
 *  saw. What is left out stays as it is (PATCH /v1/lead-desk/tasks/{id}). */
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
