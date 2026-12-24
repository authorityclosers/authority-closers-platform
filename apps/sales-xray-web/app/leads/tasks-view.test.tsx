// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({
  read: vi.fn(),
  action: vi.fn(),
  snooze: vi.fn(),
  notify: vi.fn(),
}));

vi.mock("../notice-center", () => ({
  notify: calls.notify,
  dismissNotice: vi.fn(),
}));
// Both forms load on demand; here stand-ins say which one opened and answer as
// the real ones do.
vi.mock("../ui/late", async () => {
  const { createElement, Fragment } = await import("react");
  return {
    late: (load: () => unknown) => {
      const edits = String(load).includes("edit-task-sheet");
      return function FormStandIn({
        open,
        task,
        onAdded,
        onChanged,
        onClose,
      }: {
        open?: boolean;
        task?: { title: string };
        onAdded?: (at: Date) => void;
        onChanged?: () => void;
        onClose?: () => void;
      }) {
        if (edits)
          return createElement(
            Fragment,
            null,
            createElement(
              "button",
              { type: "button", onClick: () => onChanged?.() },
              `Save the change to ${task?.title}`,
            ),
            // The real one slides away before it says it is closed.
            createElement(
              "button",
              {
                type: "button",
                onClick: () => setTimeout(() => onClose?.(), 320),
              },
              `Close ${task?.title}`,
            ),
          );
        return open
          ? createElement(
              "button",
              {
                type: "button",
                onClick: () => onAdded?.(new Date(2026, 9, 25, 10, 0)),
              },
              "Save the new task",
            )
          : null;
      };
    },
  };
});
const may = vi.hoisted(() => ({ work: true }));
vi.mock("../workspace-role", () => ({
  useCanHere: () => (capability: string) =>
    capability === "leads.work" ? may.work : true,
}));
vi.mock("./leads-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./leads-client")>()),
  readTasks: calls.read,
  taskAction: calls.action,
  snoozeTask: calls.snooze,
}));

import { LeadsError, type TaskList, type TaskView } from "./leads-client";
import { TASKS_CHANGED_EVENT } from "./tasks-changed";
import { TasksView } from "./tasks-view";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = new Date(2026, 9, 24, 11, 0);

const task = (id: string, extra: Partial<TaskView> = {}): TaskView => ({
  task_id: id,
  lead_id: `lead-${id}`,
  lead_name: "asha fictional",
  kind: "call_back",
  title: "Call back Asha Fictional",
  note: null,
  starts_at: new Date(2026, 9, 24, 17, 30).toISOString(),
  ends_at: null,
  location: null,
  status: "open",
  done_at: null,
  original_due_at: new Date(2026, 9, 24, 17, 30).toISOString(),
  snoozes: 0,
  rollovers: 0,
  source: "seller",
  revision: 1,
  owner_person_id: "me",
  overdue: false,
  bucket: "today",
  ...extra,
});

const LISTS: Record<string, TaskList> = {
  overdue: {
    tasks: [
      task("t0", {
        kind: "send_file",
        title: "Send the price list",
        lead_name: "meera sample",
        starts_at: new Date(2026, 9, 23, 16, 0).toISOString(),
        overdue: true,
        bucket: "overdue",
      }),
    ],
    counts: { overdue: 1, today: 2, upcoming: 0 },
  },
  today: {
    tasks: [
      task("t1", { note: "Asked for the 2 BHK brochure" }),
      task("t2", {
        kind: "meeting",
        title: "Meeting with Ravi Sample",
        lead_name: "ravi sample",
        location: "Baner office",
      }),
    ],
    counts: { overdue: 1, today: 2, upcoming: 0 },
  },
  upcoming: { tasks: [], counts: { overdue: 1, today: 2, upcoming: 0 } },
};
const answer = (lists: Record<string, TaskList>) =>
  calls.read.mockImplementation((view: string) =>
    Promise.resolve(lists[view] ?? { tasks: [], counts: {} }),
  );

let container: HTMLDivElement;
let root: Root;
const opened: string[] = [];

async function show() {
  await act(async () => {
    root.render(
      <TasksView onOpen={(leadId) => opened.push(leadId)} now={() => NOW} />,
    );
  });
}

const button = (label: string) =>
  [...container.querySelectorAll("button")].find(
    (item) =>
      item.getAttribute("aria-label") === label ||
      item.textContent?.trim() === label,
  );

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  opened.length = 0;
  answer(LISTS);
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

const group = (name: string) =>
  container.querySelector(`section[data-bucket="${name}"]`);

// Simplify pass, 2 Nov 2026: Tasks never stays on its loading boxes.
it("says a failed read in place of the loading boxes, and Try again reads again", async () => {
  calls.read.mockRejectedValueOnce(new LeadsError("Tasks are busy.", 503));
  await show();
  expect(container.querySelector('[aria-busy="true"]')).toBeNull();
  expect(container.textContent).toContain("Tasks are busy.");
  await act(async () => button("Try again")!.click());
  expect(calls.read).toHaveBeenCalledTimes(6);
  expect(container.textContent).toContain("Call back Asha Fictional");
});

it("shows the late, today's and coming tasks on one page, late ones first", async () => {
  await show();
  expect(calls.read.mock.calls.map(([view]) => view)).toEqual([
    "overdue",
    "today",
    "upcoming",
  ]);
  const heads = [...container.querySelectorAll("section h2")];
  expect(heads.map((head) => head.textContent)).toEqual([
    "Overdue 1",
    "Today 2",
  ]);
  expect(group("overdue")!.textContent).toContain("Send the price list");
  const today = group("today")!.textContent ?? "";
  expect(today).toContain("Call back Asha Fictional");
  expect(today).toContain("Asked for the 2 BHK brochure");
  expect(today).toContain("Meeting with Ravi Sample");
  expect(today).toContain("Baner office");
  expect(today).toContain("Ravi Sample");
});

it("calls a call task's lead from its phone; other tasks keep a plain mark", async () => {
  const called: string[] = [];
  await act(async () => {
    root.render(
      <TasksView
        onOpen={(leadId) => opened.push(leadId)}
        onCall={(leadId) => called.push(leadId)}
        now={() => NOW}
      />,
    );
  });
  const phones = container.querySelectorAll<HTMLButtonElement>(
    '[data-sx-feature="tasks_call"]',
  );
  expect([...phones].map((phone) => phone.getAttribute("aria-label"))).toEqual([
    "Call Asha Fictional",
  ]);
  await act(async () => phones[0].click());
  expect(called).toEqual(["lead-t1"]);
  expect(opened).toEqual([]);
  expect(container.querySelector('[role="img"][title="Meeting"]')).toBeTruthy();
});

it("shows no Call to someone who works no leads: it only opened the lead", async () => {
  may.work = false;
  try {
    await act(async () => {
      root.render(
        <TasksView
          onOpen={(leadId) => opened.push(leadId)}
          onCall={() => undefined}
          now={() => NOW}
        />,
      );
    });
    expect(
      container.querySelector('[data-sx-feature="tasks_call"]'),
    ).toBeNull();
    // What the task is stays, as on every other row; the lead still opens.
    expect(container.querySelector('[role="img"][title]')).toBeTruthy();
    expect(button("Asha Fictional")).toBeTruthy();
  } finally {
    may.work = true;
  }
});

it("shows the first few of a long list of coming tasks and all on a tap", async () => {
  answer({
    upcoming: {
      tasks: Array.from({ length: 11 }, (_, index) =>
        task(`u${index}`, { title: `Coming ${index + 1}`, bucket: "upcoming" }),
      ),
      counts: { upcoming: 11 },
    },
  });
  await show();
  expect(group("upcoming")!.querySelectorAll("li")).toHaveLength(8);
  expect(group("upcoming")!.querySelector("h2")!.textContent).toBe(
    "Upcoming 11",
  );
  await act(async () => button("Show all 11")!.click());
  expect(group("upcoming")!.querySelectorAll("li")).toHaveLength(11);
});

it("titles the screen Tasks as its one h1", async () => {
  // The QA robot, 9 Nov 2026 (62d680b6): the title was an h2 on a page with
  // no h1, so it read as a heading-sized label over the lists' switch.
  await show();
  const titles = container.querySelectorAll("h1");
  expect(titles).toHaveLength(1);
  expect(titles[0].textContent).toBe("Tasks");
  expect(titles[0].id).toBe("tasks-heading");
});

it("adds a task and reads the page's lists again", async () => {
  await show();
  await act(async () => button("Add task")?.click());
  await act(async () => button("Save the new task")?.click());
  expect(calls.read).toHaveBeenCalledTimes(6);
  expect(button("Save the new task")).toBeUndefined();
});

it("opens a task to change on a tap on its words, and shows it changed", async () => {
  await show();
  await act(async () => button("Change: Call back Asha Fictional")!.click());
  expect(opened).toEqual([]);
  await act(async () =>
    button("Save the change to Call back Asha Fictional")!.click(),
  );
  expect(calls.read).toHaveBeenCalledTimes(6);
});

it("keeps a task open that was opened while the last one slid away", async () => {
  await show();
  await act(async () => button("Change: Call back Asha Fictional")!.click());
  await act(async () => button("Close Call back Asha Fictional")!.click());
  await act(async () => button("Change: Meeting with Ravi Sample")!.click());
  await leaves();
  expect(button("Close Meeting with Ravi Sample")).toBeDefined();
  await act(async () => button("Close Meeting with Ravi Sample")!.click());
  await leaves();
  expect(button("Close Meeting with Ravi Sample")).toBeUndefined();
});

/** A clock of the test's own, and a phone that is put away and taken out. */
function clockAt(at: Date) {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: at });
  const seen = vi.spyOn(document, "visibilityState", "get");
  seen.mockReturnValue("visible");
  return {
    pass: (ms: number) => act(async () => void vi.advanceTimersByTime(ms)),
    turn: (state: DocumentVisibilityState) =>
      act(async () => {
        seen.mockReturnValue(state);
        document.dispatchEvent(new Event("visibilitychange"));
      }),
  };
}

it("reads again on coming back after more than a minute, its rows still there", async () => {
  const { pass, turn } = clockAt(NOW);
  await show();
  await turn("hidden");
  await pass(50_000);
  await turn("visible");
  expect(calls.read).toHaveBeenCalledTimes(3);
  await turn("hidden");
  await pass(61_000);
  // The answer is still on its way.
  calls.read.mockReturnValue(new Promise(() => {}));
  await turn("visible");
  expect(calls.read).toHaveBeenCalledTimes(6);
  expect(container.querySelector('[aria-busy="true"]')).toBeNull();
  expect(container.textContent).toContain("Call back Asha Fictional");
});

it("keeps its rows on coming back offline and reads again once online", async () => {
  const { pass, turn } = clockAt(NOW);
  await show();
  calls.read.mockRejectedValue(new LeadsError("Try again.", 0));
  await turn("hidden");
  await pass(61_000);
  await turn("visible");
  expect(container.textContent).toContain("Call back Asha Fictional");
  answer({
    today: {
      tasks: [task("t7", { title: "Call back Dev Sample" })],
      counts: { today: 1 },
    },
  });
  await act(async () => void window.dispatchEvent(new Event("online")));
  expect(container.textContent).toContain("Call back Dev Sample");
  expect(container.textContent).not.toContain("Call back Asha Fictional");
});

it("reads again when a new day starts, once a night", async () => {
  const { pass, turn } = clockAt(new Date(2026, 9, 24, 23, 58));
  await show();
  await pass(60_000);
  expect(calls.read).toHaveBeenCalledTimes(3);
  await pass(2 * 60_000);
  expect(calls.read).toHaveBeenCalledTimes(6);
  // The next night the phone is put away for a moment over midnight: nothing
  // is read behind the person's back, and the new day is there on return.
  await pass(24 * 3_600_000 - 70_000);
  await turn("hidden");
  await pass(30_000);
  expect(calls.read).toHaveBeenCalledTimes(6);
  await turn("visible");
  expect(calls.read).toHaveBeenCalledTimes(9);
  act(() => root.unmount());
  expect(vi.getTimerCount()).toBe(0);
});

it("opens the lead on a tap on its name", async () => {
  await show();
  await act(async () => {
    group("today")!
      .querySelector<HTMLButtonElement>("[data-lead-row]")
      ?.click();
  });
  expect(opened).toEqual(["lead-t1"]);
});

/** The tick fills and the row closes up before it is off the page. */
const leaves = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 460));
  });

it("takes a task off on Done and offers Undo", async () => {
  calls.action.mockResolvedValue(task("t1", { status: "done", revision: 2 }));
  await show();
  await act(async () => {
    button("Done: Call back Asha Fictional")?.click();
  });
  expect(calls.action).toHaveBeenCalledWith(
    expect.objectContaining({ task_id: "t1", revision: 1 }),
    "done",
  );
  expect(container.querySelector("li[data-ticked]")).not.toBeNull();
  await leaves();
  expect(container.textContent).not.toContain("Asked for the 2 BHK brochure");
  const notice = calls.notify.mock.calls.at(-1)?.[0];
  expect(notice.title).toBe("Done: Call back Asha Fictional");
  expect(notice.action.label).toBe("Undo");
  calls.action.mockResolvedValue(task("t1", { revision: 3 }));
  await act(async () => notice.action.run());
  expect(calls.action).toHaveBeenLastCalledWith(
    expect.objectContaining({ task_id: "t1", revision: 2 }),
    "undo",
  );
  expect(calls.read).toHaveBeenCalledTimes(9);
  expect(container.textContent).toContain("Asked for the 2 BHK brochure");
});

it("tells the page the person is on by then when Undo brings a task back", async () => {
  const heard = vi.fn();
  window.addEventListener(TASKS_CHANGED_EVENT, heard);
  calls.action.mockResolvedValue(task("t1", { status: "done", revision: 2 }));
  await show();
  await act(async () => button("Done: Call back Asha Fictional")!.click());
  const notice = calls.notify.mock.calls.at(-1)?.[0];
  // On to Home; the notice is still there.
  act(() => root.unmount());
  calls.action.mockRejectedValueOnce(new LeadsError("Try again.", 503));
  await act(async () => notice.action.run());
  expect(heard).not.toHaveBeenCalled();
  await act(async () => notice.action.run());
  expect(heard).toHaveBeenCalledTimes(1);
  window.removeEventListener(TASKS_CHANGED_EVENT, heard);
});

it("counts a Done the phone kept as done", async () => {
  calls.action.mockRejectedValue(
    new LeadsError("Kept on this phone.", 0, true),
  );
  await show();
  await act(async () => {
    button("Done: Call back Asha Fictional")?.click();
  });
  await leaves();
  expect(container.textContent).not.toContain("Asked for the 2 BHK brochure");
  expect(calls.notify.mock.calls.at(-1)?.[0].tone).toBe("info");
});

it("puts a task back and says why when Done fails", async () => {
  calls.action.mockRejectedValue(new LeadsError("This task changed.", 409));
  await show();
  await act(async () => {
    button("Done: Call back Asha Fictional")?.click();
  });
  await leaves();
  expect(container.textContent).toContain("Asked for the 2 BHK brochure");
  const notice = calls.notify.mock.calls.at(-1)?.[0];
  expect([notice.tone, notice.message]).toEqual([
    "error",
    "This task changed.",
  ]);
});

it("moves a task later from the sheet", async () => {
  calls.snooze.mockResolvedValue(
    task("t1", {
      starts_at: new Date(2026, 9, 24, 18, 0).toISOString(),
      snoozes: 1,
      revision: 2,
    }),
  );
  await show();
  await act(async () => {
    button("Later: Call back Asha Fictional")?.click();
  });
  await act(async () => {
    button("1 hour")?.click();
  });
  expect(calls.snooze).toHaveBeenCalledWith(
    expect.objectContaining({ task_id: "t1" }),
    "1h",
  );
  expect(calls.notify.mock.calls.at(-1)?.[0].title).toMatch(/^Moved to /);
});

// Changed on the computer since this page was read: the server answers with the
// task as it stands, not done and not moved.
it("says a task was changed elsewhere instead of done, and has its row back", async () => {
  const renamed = task("t1", { title: "Call Asha at noon", revision: 2 });
  calls.action.mockResolvedValue(renamed);
  await show();
  answer({ today: { tasks: [renamed], counts: { today: 1 } } });
  await act(async () => button("Done: Call back Asha Fictional")!.click());
  await leaves();
  expect(calls.notify).toHaveBeenCalledTimes(1);
  const notice = calls.notify.mock.calls[0][0];
  expect([notice.title, notice.message]).toEqual([
    "Not marked done",
    "This task was changed elsewhere.",
  ]);
  expect(notice.action).toBeUndefined();
  expect(calls.read).toHaveBeenCalledTimes(6);
  expect(button("Done: Call Asha at noon")!.disabled).toBe(false);
});

it.each([
  ["changed", { starts_at: new Date(2026, 9, 25, 10, 0).toISOString() }],
  ["finished", { status: "done" }],
] as const)(
  "says a task was %s elsewhere instead of moved",
  async (word, now) => {
    const after = task("t1", { ...now, revision: 2 });
    calls.snooze.mockResolvedValue(after);
    await show();
    answer({
      upcoming: { tasks: word === "changed" ? [after] : [], counts: {} },
    });
    await act(async () => button("Later: Call back Asha Fictional")!.click());
    await act(async () => button("1 hour")!.click());
    expect(calls.notify).toHaveBeenCalledTimes(1);
    const notice = calls.notify.mock.calls[0][0];
    expect([notice.title, notice.message]).toEqual([
      "Not moved",
      `This task was ${word} elsewhere.`,
    ]);
    expect(calls.read).toHaveBeenCalledTimes(6);
    // Still open, its row is there at its new time; finished, it is not.
    expect(!!button("Done: Call back Asha Fictional")).toBe(word === "changed");
  },
);

it("says so when there is no task at all", async () => {
  answer({});
  await show();
  expect(container.textContent).toContain("No tasks");
  expect(button("Add task")).toBeDefined();
});

// A task of your own (migration 0147) has no lead: its row opens none, while
// its words, Later and Done still work.
it("shows a task of your own without a lead to open", async () => {
  answer({
    today: {
      tasks: [
        {
          ...task("t9", {
            kind: "other",
            title: "Renew the brochure print order",
          }),
          lead_id: null,
          lead_name: null,
        },
      ] as TaskList["tasks"],
      counts: { today: 1 },
    },
  });
  await show();
  expect(container.querySelector("[data-lead-row]")).toBeNull();
  expect(button("Change: Renew the brochure print order")).toBeDefined();
  expect(button("Done: Renew the brochure print order")).toBeDefined();
});

it("says who gave a task that somebody else put on the list", async () => {
  answer({
    today: {
      tasks: [
        task("t1", {
          lead_id: null,
          lead_name: null,
          title: "Practise the opening",
          created_by_person_id: "boss",
          created_by_name: "Asha Menon",
        } as unknown as Partial<TaskView>),
        task("t2", { title: "My own", created_by_person_id: "me" }),
      ],
      counts: { overdue: 0, today: 2, upcoming: 0 },
    },
  });
  await act(async () => {
    root.render(<TasksView onOpen={vi.fn()} me="me" now={() => NOW} />);
  });
  const rows = [...container.querySelectorAll("li")];
  expect(rows[0].textContent).toContain("From Asha");
  expect(rows[1].textContent).not.toContain("From");
});
