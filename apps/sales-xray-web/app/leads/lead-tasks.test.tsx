// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const notices = vi.hoisted(
  () =>
    [] as Array<{
      title: string;
      message?: string;
      action?: { label: string; run: () => void };
    }>,
);
vi.mock("../notice-center", () => ({
  notify: (notice: {
    title: string;
    message?: string;
    action?: { label: string; run: () => void };
  }) => notices.push(notice),
}));

import { resetBackCloseForTests } from "../ui/back-close";
import { LeadTasks } from "./lead-tasks";
import type { LeadDetail, TaskView } from "./leads-client";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// Competitor teardown 10 (2 Nov 2026): an open task on the lead has Snooze
// beside Done, with the Tasks list's choices. Made-up people only.
const LEAD = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-11-02T10:00:00+05:30");
const task: TaskView = {
  task_id: "33333333-3333-4333-8333-333333333333",
  lead_id: LEAD,
  lead_name: "Ravi Kulkarni",
  kind: "call_back",
  title: "Call Ravi back",
  note: null,
  starts_at: "2026-11-02T04:30:00Z",
  ends_at: null,
  location: null,
  status: "open",
  done_at: null,
  original_due_at: "2026-11-02T04:30:00Z",
  snoozes: 0,
  rollovers: 0,
  source: "manual",
  revision: 2,
  owner_person_id: null,
  overdue: false,
  bucket: "today",
};
const detail = { lead: { lead_id: LEAD }, can_edit: true, tasks: [task] };

let host: HTMLDivElement;
let root: Root;
let asked: Array<{ url: string; body: string }> = [];
/** What the server answers to a move and to Done: a move it made counts one. */
let moved: Partial<TaskView>;
let ended: Partial<TaskView>;
/** The lead can't be read again. */
let unread: boolean;
beforeEach(() => {
  notices.length = 0;
  asked = [];
  moved = { starts_at: "2026-11-02T05:30:00Z", snoozes: 1, revision: 3 };
  ended = { status: "done", revision: 3 };
  unread = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      asked.push({ url, body: String(init?.body ?? "") });
      if (url.endsWith("/snooze")) return Response.json({ ...task, ...moved });
      if (url.endsWith("/done")) return Response.json({ ...task, ...ended });
      if (url.endsWith("/undo")) return Response.json({ ...task, revision: 4 });
      if (unread) return new Response(null, { status: 500 });
      return Response.json({ ...detail, tasks: [] });
    }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  resetBackCloseForTests();
  vi.unstubAllGlobals();
});

// Redmi QA (10 Nov 2026): Add task "Send QA brochure" showed as "WhatsApp".
it("shows a task by the words its seller gave it", async () => {
  await act(async () =>
    root.render(
      <LeadTasks
        detail={
          {
            ...detail,
            tasks: [{ ...task, kind: "whatsapp", title: "Send QA brochure" }],
          } as unknown as LeadDetail
        }
        onChanged={() => undefined}
        now={() => NOW}
      />,
    ),
  );
  expect(host.querySelector("strong")?.textContent).toBe("Send QA brochure");
});

// Redmi QA (10 Nov 2026): Done made the row vanish 2-3 s later, with no tick
// and no Undo. It ticks at once, and its card's Undo puts the task back.
it("shows the next three of five open tasks, and all five after See more", async () => {
  const show = (count: number) =>
    act(async () =>
      root.render(
        <LeadTasks
          detail={
            {
              ...detail,
              tasks: Array.from({ length: count }, (_, index) => ({
                ...task,
                task_id: `task-${index}`,
                title: `Task ${index + 1}`,
              })),
            } as unknown as LeadDetail
          }
          onChanged={() => undefined}
          now={() => NOW}
        />,
      ),
    );
  const rows = () =>
    [...host.querySelectorAll("li strong")].map((row) => row.textContent);
  const more = () =>
    [...host.querySelectorAll("button")].find((button) =>
      /^See (more|less)$/.test(button.textContent ?? ""),
    );
  await show(5);
  expect(host.querySelector("h3")?.textContent).toBe("Open tasks (5)");
  expect(rows()).toEqual(["Task 1", "Task 2", "Task 3"]);
  await act(async () => more()!.click());
  expect(rows()).toHaveLength(5);
  expect(more()!.textContent).toBe("See less");
  await show(3);
  expect(rows()).toHaveLength(3);
  expect(more()).toBeUndefined();
});

it("ticks a task done at once, with Undo in its card", async () => {
  const changed = vi.fn();
  await act(async () =>
    root.render(
      <LeadTasks
        detail={detail as unknown as LeadDetail}
        onChanged={changed}
        now={() => NOW}
      />,
    ),
  );
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>(
        'button[aria-label="Done: Call Ravi back"]',
      )!
      .click(),
  );
  expect(host.querySelector("li[data-ticked]")).not.toBeNull();
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });
  const card = notices.at(-1);
  expect(card?.title).toBe("Done");
  expect(card?.action?.label).toBe("Undo");
  await act(async () => card?.action?.run());
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });
  const undone = asked.find((call) => call.url.endsWith("/undo"));
  expect(JSON.parse(undone?.body ?? "{}")).toMatchObject({
    expected_revision: 3,
  });
  // Back on the list, no longer struck through.
  expect(host.querySelector("li[data-ticked]")).toBeNull();
});

it("snoozes an open task from the lead, beside Done", async () => {
  const changed = vi.fn();
  await act(async () =>
    root.render(
      <LeadTasks
        detail={detail as unknown as LeadDetail}
        onChanged={changed}
        now={() => NOW}
      />,
    ),
  );
  const later = host.querySelector<HTMLButtonElement>(
    'button[aria-label="Later: Call Ravi back"]',
  )!;
  expect(
    host.querySelector('button[aria-label="Done: Call Ravi back"]'),
  ).not.toBeNull();
  await act(async () => later.click());
  const choices = [...document.querySelectorAll("button")].map(
    (item) => item.textContent,
  );
  expect(choices).toEqual(
    expect.arrayContaining([
      "15 minutes",
      "1 hour",
      "This evening",
      "Tomorrow",
    ]),
  );
  await act(async () =>
    [...document.querySelectorAll("button")]
      .find((item) => item.textContent === "1 hour")!
      .click(),
  );
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });
  const snoozed = asked.find((call) => call.url.endsWith("/snooze"))!;
  expect(snoozed.url).toContain(`/tasks/${task.task_id}/snooze`);
  expect(JSON.parse(snoozed.body)).toMatchObject({
    choice: "1h",
    expected_revision: 2,
  });
  expect(notices.at(-1)?.title).toMatch(/^Moved to /);
  expect(changed).toHaveBeenCalledTimes(1);
});

/** The lead with its one open task on screen, and a tap by its words. */
async function show() {
  const changed = vi.fn();
  await act(async () =>
    root.render(
      <LeadTasks
        detail={detail as unknown as LeadDetail}
        onChanged={changed}
        now={() => NOW}
      />,
    ),
  );
  return changed;
}
async function tap(find: (button: HTMLButtonElement) => boolean) {
  await act(async () =>
    [...document.querySelectorAll("button")].find(find)!.click(),
  );
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });
}
const named = (words: string) => (button: HTMLButtonElement) =>
  button.getAttribute("aria-label") === words || button.textContent === words;

it("says a task moved only when it moved: finished elsewhere, it stays finished", async () => {
  moved = { status: "done", snoozes: 0, revision: 5 };
  const changed = await show();
  await tap(named("Later: Call Ravi back"));
  await tap(named("1 hour"));
  expect(notices.at(-1)).toMatchObject({
    title: "Not moved",
    message: "This task was finished elsewhere.",
  });
  // The lead reads again, so the finished task leaves it.
  expect(changed).toHaveBeenCalledTimes(1);
});

it("says Done only when it is: removed elsewhere, it stays removed", async () => {
  ended = { status: "cancelled", revision: 5 };
  const changed = await show();
  await tap(named("Done: Call Ravi back"));
  expect(notices.at(-1)).toMatchObject({
    title: "Not marked done",
    message: "This task was removed elsewhere.",
  });
  expect(notices.at(-1)?.action).toBeUndefined();
  expect(host.querySelector("li[data-ticked]")).toBeNull();
  expect(changed).toHaveBeenCalledTimes(1);
});

it("keeps a move and a tick that were made when the lead can't be read again", async () => {
  unread = true;
  vi.useFakeTimers();
  try {
    await show();
    await tap(named("Later: Call Ravi back"));
    await tap(named("1 hour"));
    expect(notices.at(-1)?.title).toMatch(/^Moved to /);
    await tap(named("Done: Call Ravi back"));
    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    expect(notices.at(-1)?.title).toBe("Done");
    // Still struck through: it is done, whatever the old list says.
    expect(host.querySelector("li[data-ticked]")).not.toBeNull();
  } finally {
    vi.useRealTimers();
  }
});
