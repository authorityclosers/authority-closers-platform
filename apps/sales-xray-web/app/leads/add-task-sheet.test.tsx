// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({
  search: vi.fn(),
  add: vi.fn(),
  own: vi.fn(),
  notify: vi.fn(),
}));

vi.mock("../notice-center", () => ({ notify: calls.notify }));
vi.mock("./leads-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./leads-client")>()),
  searchDesk: calls.search,
  addTask: calls.add,
  addOwnTask: calls.own,
  readTasks: async () => ({ tasks: [], counts: {} }),
}));

import { resetBackCloseForTests } from "../ui/back-close";
import { WorkspaceAccessProvider } from "../workspace-access";
import { AddTaskSheet, EARLY_MINUTES } from "./add-task-sheet";
import { LeadsError } from "./leads-client";
import { bucketFor } from "./task-words";
import { TASKS_CHANGED_EVENT, useTasksChanged } from "./tasks-changed";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// Owner order, 30 Oct 2026 (fix 4): the + sheet's Add task opened nothing.
const NOW = new Date(2026, 9, 30, 11, 0);
const TOMORROW_10 = new Date(2026, 9, 31, 10, 0);

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  calls.search.mockResolvedValue({
    leads: [
      {
        lead_id: "lead-1",
        name: "asha fictional",
        stage_label: "New",
        phone_last4: "4321",
      },
    ],
    notes: [],
    tasks: [],
  });
  calls.add.mockResolvedValue({});
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  resetBackCloseForTests();
  vi.clearAllMocks();
  localStorage.clear();
});

async function open(me: string | null = null) {
  const onAdded = vi.fn();
  const sheet = (
    <AddTaskSheet
      open
      onClose={() => {}}
      onAdded={onAdded}
      now={() => NOW}
      guided={false}
    />
  );
  await act(async () =>
    root.render(
      me ? (
        <WorkspaceAccessProvider
          value={{
            status: "ready",
            authenticated: true,
            context: { personId: me, sessionId: "s", tenantId: "t" },
            retry: () => {},
          }}
        >
          {sheet}
        </WorkspaceAccessProvider>
      ) : (
        sheet
      ),
    ),
  );
  // Taps right after opening are the opening tap's echo; wait them out.
  await new Promise((resolve) => setTimeout(resolve, 400));
  return onAdded;
}

const button = (text: string) =>
  [...host.querySelectorAll("button")].find(
    (item) =>
      item.textContent?.trim() === text ||
      item.getAttribute("aria-label") === text,
  );

/** Sets a controlled input's value the way typing does. */
function type(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function pickLead() {
  await act(async () => {
    type(host.querySelector<HTMLInputElement>('input[type="search"]')!, "asha");
    await new Promise((resolve) => setTimeout(resolve, 300));
    for (let i = 0; i < 6; i++) await Promise.resolve();
  });
  expect(calls.search).toHaveBeenCalledWith("asha", expect.anything());
  const row = [...host.querySelectorAll("button")].find((item) =>
    item.textContent?.includes("Asha Fictional"),
  );
  await act(async () => row!.click());
}

it("adds a task for the picked lead at the picked time, reminding early", async () => {
  const onAdded = await open();
  // The lead is optional: Add is ready from the start.
  expect(button("Add task")?.disabled).toBe(false);
  await act(async () =>
    type(
      host.querySelector<HTMLInputElement>('input[type="text"]')!,
      "Call about the site visit",
    ),
  );
  await pickLead();
  expect(host.textContent).toContain("Asha Fictional");
  await act(async () => button("Tomorrow morning")!.click());
  await act(async () => button("Add task")!.click());
  expect(calls.add).toHaveBeenCalledWith(
    "lead-1",
    {
      kind: "whatsapp",
      starts_at: TOMORROW_10.toISOString(),
      title: "Call about the site visit",
      remind_before_minutes: EARLY_MINUTES,
    },
    expect.any(String),
  );
  expect(onAdded).toHaveBeenCalledWith(TOMORROW_10);
  expect(calls.notify.mock.calls.at(-1)?.[0].tone).toBe("success");
});

it("reminds at its time with early off, and a task kept on the phone counts as added", async () => {
  calls.add.mockRejectedValue(new LeadsError("Kept on this phone.", 0, true));
  const onAdded = await open();
  await pickLead();
  await act(async () => button("Meeting")!.click());
  await act(async () => {
    host.querySelector<HTMLInputElement>('input[role="switch"]')!.click();
  });
  await act(async () => button("Add task")!.click());
  expect(calls.add.mock.calls[0][1]).toMatchObject({
    kind: "meeting",
    remind_before_minutes: 0,
    title: null,
  });
  expect(onAdded).toHaveBeenCalledTimes(1);
  expect(calls.notify.mock.calls.at(-1)?.[0].tone).toBe("info");
});

it("offers no early reminder for a task closer than that, and reminds at its time", async () => {
  calls.own.mockResolvedValue({});
  await open();
  const early = () => host.querySelector('input[role="switch"]');
  expect(early()).not.toBeNull();
  await act(async () => button("In 15 min")!.click());
  expect(early()).toBeNull();
  await act(async () => button("Add task")!.click());
  expect(calls.own.mock.calls[0][0]).toMatchObject({
    remind_before_minutes: 0,
  });
});

it("keeps the form open with a corner card when the task isn't added", async () => {
  calls.add.mockRejectedValue(new LeadsError("No lead here.", 404));
  const onAdded = await open();
  await pickLead();
  await act(async () => button("Add task")!.click());
  expect(onAdded).not.toHaveBeenCalled();
  expect(calls.notify.mock.calls.at(-1)?.[0]).toMatchObject({
    tone: "error",
    title: "The task wasn't added",
    message: "No lead here.",
  });
});

it("sorts a new task into Overdue, Today or Upcoming as the server does", () => {
  expect(bucketFor(new Date(2026, 9, 30, 9, 0), NOW)).toBe("overdue");
  expect(bucketFor(new Date(2026, 9, 30, 18, 0), NOW)).toBe("today");
  expect(bucketFor(TOMORROW_10, NOW)).toBe("upcoming");
});

// A task is on the lead owner's list (lead_desk/tasks.py): on a teammate's
// lead the form and the saved card say whose it is, so an owner doesn't look
// for it in their own Tasks.
it("says a task on a teammate's lead goes on their list", async () => {
  calls.search.mockResolvedValue({
    leads: [
      {
        lead_id: "lead-2",
        name: "asha fictional",
        stage_label: "New",
        phone_last4: "4321",
        owner_person_id: "seller-2",
        owner_name: "ravi sample",
      },
    ],
    notes: [],
    tasks: [],
  });
  await open("me");
  await pickLead();
  expect(host.textContent).toContain(
    "Ravi Sample's lead: the task goes on their list and reminds them.",
  );
  await act(async () => button("Add task")!.click());
  expect(calls.notify.mock.calls.at(-1)?.[0].message).toBe(
    "Asha Fictional · on Ravi Sample's list",
  );
});

// The owner's spec (30 Oct 2026): "optional linked lead". With none, the task
// is your own and goes on your list (migration 0147).
it("adds a task of your own when no lead is picked", async () => {
  calls.own.mockResolvedValue({});
  const onAdded = await open();
  await act(async () =>
    type(
      host.querySelector<HTMLInputElement>('input[type="text"]')!,
      "Renew the brochure print order",
    ),
  );
  await act(async () => button("Other")!.click());
  await act(async () => button("Add task")!.click());
  expect(calls.add).not.toHaveBeenCalled();
  expect(calls.own).toHaveBeenCalledWith(
    {
      kind: "other",
      starts_at: new Date(2026, 9, 30, 12, 0).toISOString(),
      title: "Renew the brochure print order",
      remind_before_minutes: EARLY_MINUTES,
    },
    expect.any(String),
  );
  expect(onAdded).toHaveBeenCalledTimes(1);
  expect(calls.notify.mock.calls.at(-1)?.[0]).toMatchObject({
    tone: "success",
    message: "On your list",
  });
});

// Owner, bug reports 218 and 219 (15 Nov 2026): a task added from the
// header's + showed on Home and Tasks only after a refresh. The sheet says a
// task was added, and the lists on screen read again.
it("tells the task lists on screen to read again once a task is added", async () => {
  calls.own.mockResolvedValue({});
  const heard = vi.fn();
  window.addEventListener(TASKS_CHANGED_EVENT, heard);
  try {
    await open();
    await act(async () => button("Other")!.click());
    await act(async () => button("Add task")!.click());
    expect(heard).toHaveBeenCalledTimes(1);
    calls.own.mockRejectedValue(new LeadsError("No lead here.", 404));
    await act(async () => button("Add task")!.click());
    expect(heard).toHaveBeenCalledTimes(1);
  } finally {
    window.removeEventListener(TASKS_CHANGED_EVENT, heard);
  }
});

it("a task list listening reads again when a task is added anywhere", async () => {
  const reread = vi.fn();
  function List() {
    useTasksChanged(reread);
    return null;
  }
  await act(async () => root.render(<List />));
  await act(async () => {
    window.dispatchEvent(new Event(TASKS_CHANGED_EVENT));
  });
  expect(reread).toHaveBeenCalledTimes(1);
  await act(async () => root.render(<></>));
  window.dispatchEvent(new Event(TASKS_CHANGED_EVENT));
  expect(reread).toHaveBeenCalledTimes(1);
});

// Persona QA 8417b4d1 (31 Oct 2026): tasks are the non-calling work, the
// time reads day first, tomorrow afternoon is one tap, and no helper lines.
it("offers non-calling kinds, any date and time, and the time day first", async () => {
  calls.own.mockResolvedValue({});
  await open();
  expect(button("Call back")).toBeUndefined();
  expect(button("WhatsApp")?.getAttribute("aria-pressed")).toBe("true");
  expect(host.textContent).not.toContain("A reminder on");
  // Owner, 22 Nov 2026: 1 to 30 minutes, an hour, tomorrow morning, or any time.
  for (const label of [
    "In 1 min",
    "In 2 min",
    "In 5 min",
    "In 15 min",
    "In 30 min",
    "In 1 hour",
    "Tomorrow morning",
  ])
    expect(button(label)).toBeDefined();
  await act(async () => button("Pick date & time")!.click());
  await act(async () =>
    type(
      host.querySelector<HTMLInputElement>('input[type="date"]')!,
      "2026-11-03",
    ),
  );
  await act(async () =>
    type(host.querySelector<HTMLInputElement>('input[type="time"]')!, "16:00"),
  );
  expect(host.textContent).toContain("3 Nov");
  expect(host.textContent).not.toContain("Nov 3");
  await act(async () => button("Add task")!.click());
  expect(calls.own.mock.calls[0][0]).toMatchObject({
    kind: "whatsapp",
    starts_at: new Date(2026, 10, 3, 16, 0).toISOString(),
  });
});

// The test robot, 1 Nov 2026 (2e72e8fa, 11ef4f38, 0f5c0fb1): Back, Forward or a
// refresh lost a half-typed task. Its title is kept as a draft until saved.
it("keeps a half-typed task title until it is saved", async () => {
  calls.own.mockResolvedValue({});
  await open();
  const title = () =>
    host.querySelector<HTMLInputElement>(
      'input[placeholder="Send the brochure"]',
    )!;
  await act(async () => type(title(), "Send the fee sheet"));
  await act(async () => root.unmount());
  root = createRoot(host);
  const onAdded = await open();
  expect(title().value).toBe("Send the fee sheet");
  await act(async () => button("Add task")!.click());
  for (let i = 0; i < 6; i++) await act(async () => Promise.resolve());
  expect(onAdded).toHaveBeenCalled();
  // The draft is gone; only the words kept for next time's suggestions stay.
  expect(Object.keys(localStorage)).toEqual(["sx:task-titles"]);
});

it("asks one thing at a time, offers words used before, and checks before adding", async () => {
  localStorage.setItem(
    "sx:task-titles",
    JSON.stringify(["Send the fee sheet"]),
  );
  calls.own.mockResolvedValue({});
  const onAdded = vi.fn();
  await act(async () =>
    root.render(
      <AddTaskSheet
        open
        onClose={() => {}}
        onAdded={onAdded}
        now={() => NOW}
      />,
    ),
  );
  await new Promise((resolve) => setTimeout(resolve, 400));
  expect(host.textContent).toContain("What to do?");
  // A word used before fills the field and moves on.
  await act(async () => button("Send the fee sheet")!.click());
  expect(host.textContent).toContain("For which lead?");
  await act(async () => button("Skip · my own task")!.click());
  expect(host.textContent).toContain("When?");
  await act(async () => button("Next")!.click());
  expect(host.textContent).toContain("Send the fee sheet");
  expect(host.textContent).toContain("Your own task");
  expect(button("Edit all")).toBeTruthy();
  await act(async () => button("Add task")!.click());
  for (let i = 0; i < 6; i++) await act(async () => Promise.resolve());
  expect(calls.own).toHaveBeenCalled();
  expect(onAdded).toHaveBeenCalled();
});

// W8 (AC tester, 4 Nov 2026): a second meeting task was refused as the first,
// already done one. The sheet stays open on the lead and kept one command id,
// which the server (rightly) answered with the first task. Each task now has
// its own id; a retry after a failure keeps it, so it never adds twice.
it("gives each task its own command, and a retry the same one", async () => {
  await open();
  await pickLead();
  await act(async () => button("Meeting")!.click());
  calls.add.mockRejectedValueOnce(new LeadsError("No network.", 0));
  await act(async () => button("Add task")!.click());
  await act(async () => button("Add task")!.click());
  await act(async () => button("Add task")!.click());
  const ids = calls.add.mock.calls.map((call) => call[2]);
  expect(ids).toHaveLength(3);
  // The failed save and its retry: one command. The next task: a new one.
  expect(ids[0]).toBe(ids[1]);
  expect(ids[2]).not.toBe(ids[1]);
  expect(calls.add.mock.calls[2][1]).toMatchObject({ kind: "meeting" });
});
