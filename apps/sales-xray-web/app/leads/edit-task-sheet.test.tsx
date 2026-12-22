// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({
  change: vi.fn(),
  action: vi.fn(),
  notify: vi.fn(),
}));

vi.mock("../notice-center", () => ({
  notify: calls.notify,
  dismissNotice: vi.fn(),
}));
vi.mock("./task-client", () => ({ changeTask: calls.change }));
vi.mock("./leads-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./leads-client")>()),
  taskAction: calls.action,
}));

import { EditTaskSheet, editOf } from "./edit-task-sheet";
import { LeadsError, type ListedTask } from "./leads-client";
import { localInput } from "./task-words";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = new Date(2026, 9, 24, 11, 0);
const DUE = new Date(2026, 9, 24, 17, 30);

const TASK: ListedTask = {
  task_id: "t1",
  lead_id: "lead-1",
  lead_name: "asha fictional",
  kind: "meeting",
  title: "Meeting with Asha",
  note: "Bring the floor plan",
  starts_at: DUE.toISOString(),
  ends_at: null,
  location: null,
  status: "open",
  done_at: null,
  original_due_at: DUE.toISOString(),
  snoozes: 0,
  rollovers: 0,
  source: "seller",
  revision: 4,
  owner_person_id: "me",
  overdue: false,
  bucket: "today",
};

let container: HTMLDivElement;
let root: Root;
const changed = vi.fn();

const field = (feature: string) =>
  document.querySelector<HTMLInputElement>(`[data-sx-feature="${feature}"]`)!;

/** Types as a person does: React hears the change. */
async function type(feature: string, value: string) {
  const input = field(feature);
  const set = Object.getOwnPropertyDescriptor(
    input instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype,
    "value",
  )!.set!;
  await act(async () => {
    set.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(async () => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      <EditTaskSheet
        task={TASK}
        onClose={() => {}}
        onChanged={changed}
        now={() => NOW}
      />,
    ),
  );
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

it("opens a task with its words, time and note filled in", () => {
  expect(field("tasks_edit_title").value).toBe("Meeting with Asha");
  expect(field("tasks_edit_when").value).toBe(localInput(DUE));
  expect(field("tasks_edit_note").value).toBe("Bring the floor plan");
  expect(
    document.querySelector('[aria-pressed="true"]')?.textContent,
  ).toContain("Meeting");
});

it("renames a task and sends only what changed", async () => {
  calls.change.mockResolvedValue({ ...TASK, title: "Site visit with Asha" });
  await type("tasks_edit_title", "  Site visit with Asha ");
  await act(async () => field("tasks_edit_save").click());
  expect(calls.change).toHaveBeenCalledWith(
    expect.objectContaining({ task_id: "t1", revision: 4 }),
    { title: "Site visit with Asha" },
  );
  expect(changed).toHaveBeenCalledTimes(1);
  expect(calls.notify.mock.calls.at(-1)?.[0].title).toBe("Task saved");
});

it("moves a task to another time and says when it is now", async () => {
  const at = new Date(2026, 9, 25, 10, 0);
  calls.change.mockResolvedValue({ ...TASK, starts_at: at.toISOString() });
  await type("tasks_edit_when", localInput(at));
  await act(async () => field("tasks_edit_save").click());
  expect(calls.change.mock.calls[0][1]).toEqual({
    starts_at: at.toISOString(),
  });
  expect(calls.notify.mock.calls.at(-1)?.[0].title).toMatch(
    /^Saved for Tomorrow, /,
  );
});

it("keeps the form open with its words when the save fails", async () => {
  calls.change.mockRejectedValue(new LeadsError("This task changed.", 409));
  await type("tasks_edit_title", "Site visit");
  await act(async () => field("tasks_edit_save").click());
  expect(field("tasks_edit_title").value).toBe("Site visit");
  expect(changed).not.toHaveBeenCalled();
  expect(calls.notify.mock.calls.at(-1)?.[0]).toMatchObject({
    tone: "error",
    title: "Not saved",
    message: "This task changed.",
  });
});

it("removes a task and brings it back with Undo", async () => {
  calls.action.mockResolvedValue({ ...TASK, status: "cancelled", revision: 5 });
  await act(async () => field("tasks_edit_remove").click());
  expect(calls.action).toHaveBeenCalledWith(TASK, "cancel");
  const notice = calls.notify.mock.calls.at(-1)?.[0];
  expect(notice.title).toBe("Removed: Meeting with Asha");
  await act(async () => notice.action.run());
  expect(calls.action).toHaveBeenLastCalledWith(
    expect.objectContaining({ revision: 5 }),
    "undo",
  );
  expect(changed).toHaveBeenCalledTimes(2);
});

it("counts nothing as changed until something is", () => {
  const form = {
    title: TASK.title,
    kind: TASK.kind,
    at: localInput(DUE),
    note: "Bring the floor plan",
  };
  expect(editOf(TASK, form)).toEqual({});
  expect(editOf(TASK, { ...form, title: "  " })).toEqual({});
  expect(editOf(TASK, { ...form, note: "" })).toEqual({ note: "" });
  expect(editOf(TASK, { ...form, kind: "other" })).toEqual({ kind: "other" });
});
