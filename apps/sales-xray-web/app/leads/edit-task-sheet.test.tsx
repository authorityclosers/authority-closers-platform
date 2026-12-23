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
import { TASKS_CHANGED_EVENT } from "./tasks-changed";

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
let closed = vi.fn<() => void>();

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
  // Its own for each test: the last sheet may still be sliding away.
  closed = vi.fn<() => void>();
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
        onClose={closed}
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

it("says it is saving while the save runs, and Save again when it fails", async () => {
  let fail = () => undefined as void;
  calls.change.mockReturnValue(
    new Promise((_, reject) => {
      fail = () => reject(new LeadsError("No internet.", 0));
    }),
  );
  await type("tasks_edit_title", "Site visit");
  await act(async () => field("tasks_edit_save").click());
  expect(field("tasks_edit_save").textContent).toBe("Saving…");
  expect(field("tasks_edit_remove").textContent).toBe("Remove");
  await act(async () => fail());
  expect(field("tasks_edit_save").textContent).toBe("Save");
});

it("counts the server's own way to write a time and an emptied note as saved", async () => {
  const at = new Date(2026, 9, 25, 10, 0);
  calls.change.mockResolvedValue({
    ...TASK,
    starts_at: at.toISOString().replace(".000Z", "+00:00"),
    note: null,
  });
  await type("tasks_edit_when", localInput(at));
  await type("tasks_edit_note", " ");
  await act(async () => field("tasks_edit_save").click());
  expect(calls.change.mock.calls[0][1]).toEqual({
    starts_at: at.toISOString(),
    note: "",
  });
  expect(calls.notify.mock.calls.at(-1)?.[0].title).toMatch(/^Saved for /);
});

/** The sheet has slid away. */
const gone = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 360));
  });

// Changed on the computer, finished or removed since this page was read: the
// server answers with the task as it stands, without this change.
it.each([
  ["changed", { title: "Call with Asha" }],
  ["finished", { status: "done" }],
  ["removed", { status: "cancelled" }],
] as const)(
  "says a task was %s elsewhere instead of saved",
  async (word, now) => {
    calls.change.mockResolvedValue({ ...TASK, revision: 5, ...now });
    await type("tasks_edit_title", "Site visit with Asha");
    await act(async () => field("tasks_edit_save").click());
    expect(calls.notify.mock.calls.map(([notice]) => notice)).toEqual([
      expect.objectContaining({
        title: "Not saved",
        message: `This task was ${word} elsewhere.`,
      }),
    ]);
    expect(changed).toHaveBeenCalledTimes(1);
    await gone();
    expect(closed).toHaveBeenCalledTimes(1);
  },
);

it("offers no Undo for a task finished elsewhere before Remove", async () => {
  calls.action.mockResolvedValue({ ...TASK, status: "done", revision: 5 });
  await act(async () => field("tasks_edit_remove").click());
  expect(calls.notify).toHaveBeenCalledTimes(1);
  const notice = calls.notify.mock.calls[0][0];
  expect([notice.title, notice.message]).toEqual([
    "Not removed",
    "This task was finished elsewhere.",
  ]);
  expect(notice.action).toBeUndefined();
  expect(changed).toHaveBeenCalledTimes(1);
  await gone();
  expect(closed).toHaveBeenCalledTimes(1);
});

it("removes a task and brings it back with Undo", async () => {
  const heard = vi.fn();
  window.addEventListener(TASKS_CHANGED_EVENT, heard);
  calls.action.mockResolvedValue({ ...TASK, status: "cancelled", revision: 5 });
  await act(async () => field("tasks_edit_remove").click());
  expect(calls.action).toHaveBeenCalledWith(TASK, "cancel");
  const notice = calls.notify.mock.calls.at(-1)?.[0];
  expect(notice.title).toBe("Removed: Meeting with Asha");
  expect(heard).not.toHaveBeenCalled();
  await act(async () => notice.action.run());
  expect(calls.action).toHaveBeenLastCalledWith(
    expect.objectContaining({ revision: 5 }),
    "undo",
  );
  expect(changed).toHaveBeenCalledTimes(2);
  // Home, or whichever page the person is on by then, hears it too.
  expect(heard).toHaveBeenCalledTimes(1);
  window.removeEventListener(TASKS_CHANGED_EVENT, heard);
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
