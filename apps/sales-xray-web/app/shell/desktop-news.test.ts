import { expect, it } from "vitest";

import type { ChatThread } from "../chats/chats-client";
import type { MyDay } from "../dashboard/my-day-client";
import {
  dueWords,
  nextFollowUp,
  nothingTold,
  noticesOf,
  panelState,
} from "./desktop-news";

const NOW = new Date("2026-12-26T06:00:00Z"); // Saturday, 11:30 am in India
const ago = (minutes: number) =>
  new Date(NOW.getTime() - minutes * 60_000).toISOString();

const chat = (over: Partial<ChatThread> = {}): ChatThread =>
  ({
    key: "whatsapp:1",
    channel: "whatsapp",
    leadId: "lead-1",
    leadName: "Asha Rao",
    lastText: "What is the price?",
    lastAt: ago(1),
    lastId: "m1",
    waiting: true,
    waitingSince: ago(4),
    ownerId: "me",
    turn: { state: "waiting_for_person" },
    ...over,
  }) as ChatThread;

const day = (over: Partial<MyDay> = {}): MyDay => ({
  person_id: "me",
  do_now: [],
  today: {},
  progress: [],
  fallback: null,
  ...over,
});

it("tells the panel the same number as Chats, and the first four who wait", () => {
  const threads = [
    ...[1, 2, 3, 4, 5].map((n) =>
      chat({ key: `whatsapp:${n}`, leadId: `lead-${n}` }),
    ),
    chat({ key: "ai", turn: { state: "ai" } as ChatThread["turn"] }),
    chat({ key: "done", waiting: false }),
  ];
  const state = panelState(threads, {}, null, true, NOW);
  expect(state.waiting).toBe(5);
  expect(state.chats).toHaveLength(4);
  expect(state.chats?.[0]).toEqual({
    name: "Asha Rao",
    said: "What is the price?",
    since: "4 min",
    open: "/chats#chat=whatsapp:lead-1",
  });
  expect(state).toMatchObject({ signedIn: true, next: null, dark: true });
});

it("never shows our own words as theirs", () => {
  const ours = {
    lastText: "The team writes to you here.",
    lastDirection: "out",
  } as Partial<ChatThread>;
  const turn = { state: "waiting_for_person" } as ChatThread["turn"];
  const said = (over: Partial<ChatThread>) => {
    const thread = chat({ ...ours, turn, ...over });
    const told = { ...nothingTold(), begun: true };
    const who = { personId: "me", manager: false, may: true };
    const [notice] = noticesOf([thread], told, who, NOW.getTime());
    const panel = panelState([thread], {}, null, true, NOW).chats?.[0]?.said;
    expect(notice?.body).toBe(panel);
    return panel;
  };
  expect(said({})).toBe("A message");
  expect(said({ turn: { ...turn, kind: "text" } as ChatThread["turn"] })).toBe(
    "A message",
  );
  expect(
    said({ turn: { ...turn, said: "Is it free?" } as ChatThread["turn"] }),
  ).toBe("Is it free?");
});

it("doesn't say nobody waits before the list is read", () => {
  expect(panelState(null, {}, null, true, NOW)).toMatchObject({
    signedIn: true,
    waiting: null,
    chats: [],
  });
  expect(panelState([], {}, null, true, NOW).waiting).toBe(0);
});

it("shows the follow-up that is due, else the next one planned", () => {
  const item = {
    lead_id: "7",
    lead_name: "Sunil Jadhav",
    score: 1,
    because: ["promised a call back", "2 h overdue"],
  };
  expect(
    nextFollowUp(
      day({
        do_now: [
          { ...item, lead_id: "6" },
          { ...item, task_id: "t", due_at: ago(120) },
        ],
      }),
      NOW,
    ),
  ).toMatchObject({
    name: "Sunil Jadhav",
    what: "Promised a call back",
    late: true,
    open: "/leads?lead=7",
  });
  const later = day({
    fallback: {
      next_up: [
        { lead_id: "8", lead_name: "Ravi", at: ago(-60), what: "Call back" },
      ],
      week: {},
      last_week: {},
      recent: [],
    },
  });
  expect(nextFollowUp(later, NOW)).toMatchObject({
    name: "Ravi",
    what: "Call back",
    late: false,
  });
  expect(nextFollowUp(day(), NOW)).toBeNull();
  expect(nextFollowUp(null, NOW)).toBeNull();
});

it("says when it is due as Home does", () => {
  const now = new Date(2026, 11, 26, 12, 0);
  const at = (date: number, hour = 16) => new Date(2026, 11, date, hour, 30);
  expect(dueWords(at(26), now)).toBe("Due today, 4:30 pm");
  expect(dueWords(at(26, 9), now)).toBe("Was due today, 9:30 am");
  expect(dueWords(at(25), now)).toBe("Was due yesterday");
  expect(dueWords(at(27), now)).toBe("Due tomorrow");
  expect(dueWords(at(24), now)).toBe("Was due 24 Dec");
  // The app cuts at 24 letters (core/src/page.rs).
  expect(dueWords(at(26, 11), now).length).toBeLessThanOrEqual(24);
});

const me = { personId: "me", manager: false, may: true };
const begun = () => {
  const told = nothingTold();
  noticesOf([], told, me, NOW.getTime());
  return told;
};

it("says nothing about what already waited when the app opened", () => {
  const told = nothingTold();
  expect(noticesOf([chat()], told, me, NOW.getTime())).toEqual([]);
  expect(noticesOf([chat()], told, me, NOW.getTime())).toEqual([]);
});

it("tells a new message once, with the chat it opens", () => {
  const told = begun();
  expect(noticesOf([chat()], told, me, NOW.getTime())).toEqual([
    {
      key: "whatsapp:1:m1",
      title: "Asha Rao",
      body: "What is the price?",
      open: "/chats#chat=whatsapp:lead-1",
    },
  ]);
  expect(noticesOf([chat()], told, me, NOW.getTime())).toEqual([]);
});

it("tells one who writes on after a minute, not with every line", () => {
  const told = begun();
  const at = NOW.getTime();
  noticesOf([chat()], told, me, at);
  const more = [chat({ lastId: "m2", lastText: "Hello?" })];
  expect(noticesOf(more, told, me, at + 30_000)).toEqual([]);
  expect(noticesOf(more, told, me, at + 61_000)).toMatchObject([
    { body: "Hello?" },
  ]);
});

it("tells the lead's own seller, and the managers when nobody has it", () => {
  const hears = (thread: ChatThread, who = me) =>
    noticesOf([thread], begun(), who, NOW.getTime()).length;
  expect(hears(chat({ ownerId: "someone" }))).toBe(0);
  expect(hears(chat({ ownerId: "someone" }), { ...me, manager: true })).toBe(0);
  expect(hears(chat({ ownerId: null }))).toBe(0);
  expect(hears(chat({ ownerId: null }), { ...me, manager: true })).toBe(1);
});

it("keeps quiet when switched off, for AI's chats and for old messages", () => {
  const hears = (thread: ChatThread, who = me) =>
    noticesOf([thread], begun(), who, NOW.getTime()).length;
  expect(hears(chat(), { ...me, may: false })).toBe(0);
  expect(hears(chat({ turn: { state: "ai" } as ChatThread["turn"] }))).toBe(0);
  expect(hears(chat({ lastAt: ago(11) }))).toBe(0);
});

it("makes one notice of many", () => {
  const threads = [1, 2, 3].map((n) =>
    chat({ key: `whatsapp:${n}`, leadId: `lead-${n}`, leadName: `Lead ${n}` }),
  );
  expect(noticesOf(threads, begun(), me, NOW.getTime())).toEqual([
    expect.objectContaining({
      title: "3 chats need you",
      body: "Lead 1, Lead 2, Lead 3",
      open: "/chats",
    }),
  ]);
});
