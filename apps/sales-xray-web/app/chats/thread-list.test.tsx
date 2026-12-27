import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  clockTime,
  countWaiting,
  dayLabel,
  listTime,
  sortThreads,
  type ChatThread,
} from "./chats-client";
import { FIRST_ROWS, ThreadList } from "./thread-list";

vi.mock("next/link", () => ({
  default: ({
    href,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a {...props} href={href} />
  ),
}));

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const now = new Date(2026, 9, 24, 15, 30);
const thread = (index: number): ChatThread => ({
  key: `messenger:${String(index).padStart(8, "0")}-1111-4111-8111-111111111111`,
  channel: "messenger",
  leadId: `${String(index).padStart(8, "0")}-1111-4111-8111-111111111111`,
  leadName: `Fictional Lead ${index + 1}`,
  lastText: "Is the 2 BHK still free?",
  lastAt: new Date(now.getTime() - index * 3_600_000).toISOString(),
  waiting: false,
  windowOpen: true,
});

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("paints the first rows with the screen and more as the list nears its end", async () => {
  const watched: Array<(entries: { isIntersecting: boolean }[]) => void> = [];
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        watched.push(callback);
      }
      observe() {}
      disconnect() {}
    },
  );
  const threads = Array.from({ length: 150 }, (_, index) => thread(index));
  const list = (
    <ThreadList
      threads={threads}
      shown={threads}
      marks={{}}
      sla={null}
      activeKey={null}
      now={now}
      onOpen={() => undefined}
      onClear={() => undefined}
    />
  );
  await act(async () => root.render(list));
  const rows = () => host.querySelectorAll("li:not([aria-hidden])").length;
  expect(rows()).toBe(FIRST_ROWS);
  // Nothing more joins until the end comes near.
  await act(async () => await new Promise((done) => setTimeout(done, 50)));
  expect(rows()).toBe(FIRST_ROWS);
  for (let step = 0; step < 3; step++)
    await act(async () => watched.at(-1)?.([{ isIntersecting: true }]));
  expect(rows()).toBe(150);
  expect(host.querySelector("li[aria-hidden]")).toBeNull();
  expect(host.querySelector("li:last-child strong")?.textContent).toBe(
    "Fictional Lead 150",
  );
  vi.unstubAllGlobals();
});

it("has two lines, one word and a count a row, the same on a phone and a computer", async () => {
  const threads = [
    { ...thread(0), waiting: true, unread: 2 },
    { ...thread(1), waiting: true, unread: 0 },
    { ...thread(2), lastDirection: "out" as const, lastStatus: "read" },
  ];
  for (const phone of [true, false]) {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("max-width: 899.98px") && phone,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    await act(async () => root.render(null));
    await act(async () =>
      root.render(
        <ThreadList
          threads={threads}
          shown={threads}
          marks={{}}
          sla={{ on: true, minutes: 10 } as never}
          activeKey={null}
          now={now}
          onOpen={() => undefined}
          onClear={() => undefined}
        />,
      ),
    );
    const [unread, waiting, answered] = host.querySelectorAll(
      '[data-sx-feature="chats_thread_open"]',
    );
    // What waits, in a word; how many are unread; the time always.
    expect(unread.textContent).toContain("2 unread");
    expect(unread.textContent).toContain("Waiting for your answer, now");
    expect(waiting.textContent).toContain("Waiting for your answer, 1 h");
    expect(answered.textContent).not.toContain("Waiting");
    expect(answered.querySelector('[aria-label="Read"]')).not.toBeNull();
    expect(host.querySelectorAll("time")).toHaveLength(3);
  }
  vi.unstubAllGlobals();
});

it("says why a message didn't go, and sends it again from the list", async () => {
  const again = vi.fn();
  const open = vi.fn();
  const failed: ChatThread = {
    ...thread(1),
    lastDirection: "out",
    lastStatus: "failed",
    lastId: "m9",
    lastError: "WhatsApp refused the message. Try again.",
  };
  const threads = [
    failed,
    // The same to a number without WhatsApp can't arrive either.
    {
      ...failed,
      key: "none",
      leadId: "none",
      lastError: "This number can't get WhatsApp messages.",
    },
    { ...failed, ...{ key: "bin", leadId: "bin", binned: true } },
  ];
  await act(async () =>
    root.render(
      <ThreadList
        threads={threads}
        shown={threads}
        marks={{}}
        sla={null}
        activeKey={null}
        now={now}
        onOpen={open}
        onClear={() => undefined}
        onAgain={again}
      />,
    ),
  );
  const [first, row] = host.querySelectorAll(
    '[data-sx-feature="chats_thread_open"]',
  );
  expect(first.textContent).toContain("WhatsApp refused the message.");
  expect(row.textContent).toContain("Not on WhatsApp");
  expect(row.innerHTML).toContain(
    "Not sent: This number can't get WhatsApp messages.",
  );
  const buttons = host.querySelectorAll<HTMLButtonElement>(
    '[data-sx-feature="chats_list_send_again"]',
  );
  // A lead in the Bin gets nothing, nor does a number without WhatsApp.
  expect(buttons).toHaveLength(1);
  await act(async () => buttons[0].click());
  expect(again).toHaveBeenCalledWith(failed);
  expect(open).not.toHaveBeenCalled();
});

it("offers the chats before this month at the end of the list", async () => {
  const older = vi.fn();
  const list = (onOlder?: () => void) => (
    <ThreadList
      threads={[thread(1)]}
      shown={[thread(1)]}
      marks={{}}
      sla={null}
      activeKey={null}
      now={now}
      onOpen={() => undefined}
      onClear={() => undefined}
      onOlder={onOlder}
    />
  );
  await act(async () => root.render(list(older)));
  const more = host.querySelector<HTMLButtonElement>(
    '[data-sx-feature="chats_list_older"]',
  )!;
  await act(async () => more.click());
  expect(older).toHaveBeenCalledOnce();
  await act(async () => root.render(list()));
  expect(host.textContent).not.toContain("Older chats");
});

it("tells times the same way with its formats made once", () => {
  const today = new Date(2026, 9, 24, 9, 5).toISOString();
  // The app's one clock, whatever the device's own is.
  expect(listTime(today, now)).toBe("9:05\u00a0am");
  expect(clockTime(new Date(2026, 9, 24, 15, 0).toISOString())).toBe(
    "3:00\u00a0pm",
  );
  expect(listTime(new Date(2026, 9, 23, 22, 0).toISOString(), now)).toBe(
    "Yesterday",
  );
  const older = new Date(2026, 8, 2, 10, 0).toISOString();
  expect(listTime(older, now)).toBe(
    new Date(older).toLocaleDateString("en-IN", {
      day: "numeric",
      month: "short",
    }),
  );
  expect(dayLabel(new Date(2026, 9, 24, 1, 0).toISOString(), now)).toBe(
    "Today",
  );
  expect(dayLabel(new Date(2025, 0, 3, 10, 0).toISOString(), now)).toBe(
    new Date(2025, 0, 3).toLocaleDateString("en-IN", {
      day: "numeric",
      month: "long",
      year: "numeric",
    }),
  );
});

it("puts who needs a person first, then what AI has in hand, each with a word", async () => {
  const waits = { waiting: true, lastDirection: "in" as const, unread: 0 };
  const threads = sortThreads([
    { ...thread(0), lastDirection: "out" },
    { ...thread(1), ...waits, turn: { who: "ai", state: "ai" } },
    {
      ...thread(2),
      ...waits,
      turn: { who: "person", state: "waiting_for_person", why: "price" },
    },
    {
      ...thread(3),
      ...waits,
      turn: { who: "person", state: "person" },
      waitingSince: thread(5).lastAt,
    },
  ]);
  expect(threads.map((each) => each.leadName)).toEqual([
    // The longest wait first, whoever wrote last.
    "Fictional Lead 4",
    "Fictional Lead 3",
    "Fictional Lead 2",
    "Fictional Lead 1",
  ]);
  // The same number on Chats, the tab and Home: read or not, two people wait.
  expect(countWaiting(threads, {})).toBe(2);
  // A phone; a computer says it once over the rows (desk-chat.test.tsx).
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("max-width"),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  await act(async () =>
    root.render(
      <ThreadList
        threads={threads}
        shown={threads}
        marks={{}}
        sla={null}
        activeKey={null}
        now={now}
        onOpen={() => undefined}
        onClear={() => undefined}
      />,
    ),
  );
  const rows = [...host.querySelectorAll("li")].map((row) => row.textContent);
  expect(rows[0]).toContain("ReplyWaiting for your answer");
  expect(rows[1]).toContain("PriceWaiting for your answer");
  expect(rows[2]).toContain("AI is answering");
  expect(rows[3]).not.toMatch(/Waiting|AI/);
  vi.unstubAllGlobals();
});
