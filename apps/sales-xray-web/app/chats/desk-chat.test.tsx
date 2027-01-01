import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { Fact } from "../call-engine/call-data-client";
import type { LeadDetail } from "../leads/leads-client";
import { useDeskKeys } from "../ui/desk-keys";
import type { ChatThread } from "./chats-client";
import { DeskNext, waitsLongest } from "./desk-next";
import { moreFields, whoLines } from "./desk-who";
import { ThreadList } from "./thread-list";

const now = new Date(2026, 11, 26, 11, 0);
const minutesAgo = (minutes: number) =>
  new Date(now.getTime() - minutes * 60_000).toISOString();
const id = (index: number) =>
  `${String(index).padStart(8, "0")}-1111-4111-8111-111111111111`;
const thread = (index: number, more: Partial<ChatThread> = {}): ChatThread => ({
  key: `whatsapp:${id(index)}`,
  channel: "whatsapp",
  leadId: id(index),
  leadName: `Fictional Lead ${index}`,
  lastText: "Is it free on Sunday?",
  lastAt: minutesAgo(index),
  waiting: false,
  windowOpen: true,
  ...more,
});
const waits = (
  index: number,
  minutes: number,
  more: Partial<ChatThread> = {},
) =>
  thread(index, {
    waiting: true,
    waitingSince: minutesAgo(minutes),
    turn: { who: "person", state: "waiting_for_person" },
    ...more,
  });

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("min-width"),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const list = (threads: ChatThread[], activeKey: string | null = null) => (
  <ThreadList
    threads={threads}
    shown={threads}
    marks={{}}
    sla={null}
    activeKey={activeKey}
    now={now}
    onOpen={() => undefined}
    onClear={() => undefined}
  />
);

it("groups a computer's list by whose move it is, and says how long each waits", async () => {
  await act(async () =>
    root.render(
      list([
        waits(1, 134),
        waits(2, 12),
        thread(3, { waiting: true, turn: { who: "ai", state: "ai" } }),
        thread(4, { lastDirection: "out" }),
      ]),
    ),
  );
  expect([...host.querySelectorAll("h2")].map((h) => h.textContent)).toEqual([
    "Waits for you",
    "AI is answering",
    "All other chats",
  ]);
  const rows = [...host.querySelectorAll("[data-row-key]")];
  expect(rows[0].querySelector("time")?.textContent).toBe("2 h 14 min");
  expect(rows[1].querySelector("time")?.textContent).toBe("12 min");
  // The heading says it: no "Reply" and no "AI" in every row again.
  expect(
    rows.map((row) =>
      row.querySelector(
        '[title^="Waiting"] > [aria-hidden="true"], [title="AI is answering"] > [aria-hidden="true"]',
      ),
    ),
  ).toSatisfy((words: (Element | null)[]) =>
    words.every((word) => !word?.textContent),
  );
});

it("puts no heading over a list that is all of one kind", async () => {
  await act(async () => root.render(list([thread(1), thread(2)])));
  expect(host.querySelector("h2")).toBeNull();
});

it("shows who has waited longest, and one button opens that chat", async () => {
  const opened = vi.fn();
  const longest = waits(7, 90);
  const threads = [waits(1, 12), longest, thread(3)];
  expect(waitsLongest(threads)).toBe(longest);
  await act(async () =>
    root.render(<DeskNext threads={threads} now={now} onOpen={opened} />),
  );
  expect(host.querySelector("h2")?.textContent).toBe("Fictional Lead 7");
  expect(host.textContent).toContain("Is it free on Sunday?");
  expect(host.textContent).toContain("Waits for 1 h 30 min");
  const buttons = host.querySelectorAll("button");
  expect(buttons).toHaveLength(1);
  await act(async () => buttons[0].click());
  expect(opened).toHaveBeenCalledWith(longest);
});

it("shows their message that waits, not our newer one", async () => {
  const ours = "Our team will write to you here.";
  const show = async (turn: object) =>
    act(async () =>
      root.render(
        <DeskNext
          threads={[
            waits(1, 4, {
              lastDirection: "out",
              lastText: ours,
              turn: { who: "ai", state: "waiting_for_person", ...turn },
            }),
          ]}
          now={now}
          onOpen={() => undefined}
        />,
      ),
    );
  await show({ said: "Is there parking?", kind: "text" });
  expect(host.textContent).toContain("Is there parking?");
  expect(host.textContent).not.toContain(ours);
  await show({ kind: "image" });
  expect(host.textContent).toContain("Photo");
  await show({});
  expect(host.textContent).toContain("Waits for 4 min");
  expect(host.textContent).not.toContain(ours);
});

it("puts one that can still be answered before an older one that cannot", () => {
  const closed = { ...waits(8, 9000), windowOpen: false };
  const open = waits(1, 12);
  expect(waitsLongest([open, closed])).toBe(open);
  expect(waitsLongest([closed])).toBe(closed);
});

it("keeps the lead's own fields, each fact once", () => {
  const fields = [
    { label: "Phone", value: "+91 90000 00000" },
    { label: "City", value: "Pune" },
    { label: "Interest", value: "8 kW rooftop" },
  ];
  const lines = whoLines(lead(), [], now);
  expect(moreFields({ fields }, lines)).toEqual([fields[1]]);
});

it("says so when nobody waits, and nothing at all before the first chat", async () => {
  await act(async () =>
    root.render(
      <DeskNext threads={[thread(1)]} now={now} onOpen={() => undefined} />,
    ),
  );
  expect(host.textContent).toBe("Nobody waits for you");
  await act(async () =>
    root.render(<DeskNext threads={[]} now={now} onOpen={() => undefined} />),
  );
  expect(host.textContent).toBe("");
});

const lead = (more: Record<string, unknown> = {}): LeadDetail =>
  ({
    lead: {
      lead_id: id(1),
      name: "Kavita Fictional",
      interest: "8 kW rooftop",
      stage: "follow_up",
      next_action_at: null,
      ...more,
    },
    source_fields: [{ label: "When", value: "Before Diwali" }],
    price: null,
    next_action_note: null,
    events: [],
  }) as unknown as LeadDetail;
const fact = (type: string, display: string, status = "auto_filled") =>
  ({ type, display, status }) as Fact;

it("says who this is only from what the lead and its calls say", () => {
  expect(whoLines(lead(), [], now)).toEqual([
    { label: "Wants", value: "8 kW rooftop", more: "Before Diwali" },
  ]);
  const lines = whoLines(
    lead({ next_action_at: minutesAgo(60) }),
    [
      fact("friction.blocker", "Leaks in the rain"),
      fact("friction.objection", "Too dear"),
      fact("decision.maker", "She and her husband"),
      // Somebody said this is wrong.
      fact("decision.timeline", "Next year", "rejected"),
    ],
    now,
  );
  expect(lines.map((line) => line.label)).toEqual([
    "Wants",
    "What stops them",
    "Who decides",
    "Next call",
  ]);
  expect(lines.at(-1)?.tone).toBe("late");
});

it("the products a lead wants go before what its form said", () => {
  const want = { name: "Fictional Lamp", version: null, pieces: 1200 };
  const detail = {
    ...lead(),
    sales: { wants: [want, want], total: 24_000 },
  } as unknown as LeadDetail;
  expect(whoLines(detail, [], now)[0]).toEqual({
    label: "Wants",
    value: "1,200 × Fictional Lamp",
    more: "and 1 more · ₹24,000",
  });
});

function Keys({ onClose }: { onClose: () => void }) {
  useDeskKeys(onClose, {
    search: '[data-sx-feature="chats_filter_search"]',
    write: 'section[aria-label^="Chat"] textarea',
  });
  return (
    <>
      <input data-sx-feature="chats_filter_search" />
      <button data-row-key="a" aria-current="true" />
      <section aria-label="Chat with Kavita">
        <textarea />
      </section>
    </>
  );
}

it("moves with /, R and Esc, one step at a time", async () => {
  const close = vi.fn();
  await act(async () => root.render(<Keys onClose={close} />));
  const press = (key: string) =>
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );
  press("/");
  expect(document.activeElement).toBe(host.querySelector("input"));
  // In a field the letters are the words.
  press("r");
  expect(document.activeElement).toBe(host.querySelector("input"));
  press("Escape");
  expect(document.activeElement).toBe(host.querySelector("[data-row-key]"));
  expect(close).not.toHaveBeenCalled();
  press("r");
  expect(document.activeElement).toBe(host.querySelector("textarea"));
  press("Escape");
  press("Escape");
  expect(close).toHaveBeenCalledTimes(1);
});
