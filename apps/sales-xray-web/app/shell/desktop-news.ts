/**
 * What the Mac and Windows app shows in its menu bar panel, and which chats
 * ring on the computer. Plain rules; desktop-watch.tsx hands them on.
 */

import { becauseLine, type MyDay } from "../dashboard/my-day-client";
import {
  chatHref,
  isUnread,
  needsPerson,
  previewLine,
  waitedFor,
  type ChatThread,
  type SeenMarks,
} from "../chats/chats-client";
import type { DesktopNotice, DesktopState } from "./desktop-app";

/* ---------- What the menu bar panel shows ---------- */

const PANEL_CHATS = 4;

/** Every chat of the number on Chats (countWaiting), the longest wait first. */
export const waitingChats = (threads: ChatThread[], marks: SeenMarks) =>
  threads.filter(
    (thread) =>
      needsPerson(thread) && (thread.turn?.state || isUnread(thread, marks)),
  );

const day = (at: Date) => at.toDateString();
/** "Due today, 4:30 pm", "Was due yesterday": as Home's cards say it. */
export function dueWords(at: Date, now: Date): string {
  const said = at < now ? "Was due" : "Due";
  if (day(at) === day(now))
    return `${said} today, ${at
      .toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })
      .replace(/\s/g, " ")
      .toLowerCase()}`;
  const beside = new Date(now);
  beside.setDate(now.getDate() + (at < now ? -1 : 1));
  if (day(at) === day(beside))
    return at < now ? "Was due yesterday" : "Due tomorrow";
  return `${said} ${at.toLocaleDateString("en-GB", { day: "numeric", month: "short" })}`;
}

/** The follow-up to make now, or the next one planned. */
export function nextFollowUp(
  myDay: MyDay | null,
  now: Date,
): NonNullable<DesktopState["next"]> | null {
  const due = myDay?.do_now.find((item) => item.task_id && item.due_at);
  const later = myDay?.fallback?.next_up[0];
  const [lead, when, what] = due
    ? [due, due.due_at, due.because[0] ? becauseLine([due.because[0]]) : ""]
    : later
      ? [later, later.at, later.what]
      : [];
  const at = new Date(when ?? NaN);
  if (!lead || Number.isNaN(at.getTime())) return null;
  return {
    name: lead.lead_name || "No name yet",
    what: what ?? "",
    due: dueWords(at, now),
    late: at < now,
    open: `/leads?lead=${encodeURIComponent(lead.lead_id)}`,
  };
}

export const panelState = (
  /** Null until the list is read. */
  threads: ChatThread[] | null,
  marks: SeenMarks,
  myDay: MyDay | null,
  dark: boolean,
  now = new Date(),
): DesktopState => {
  const waiting = waitingChats(threads ?? [], marks);
  return {
    signedIn: true,
    waiting: threads && waiting.length,
    chats: waiting
      .filter((thread) => thread.leadId)
      .slice(0, PANEL_CHATS)
      .map((thread) => ({
        name: thread.leadName || "No name yet",
        said: previewLine(thread),
        since: waitedFor(thread.waitingSince ?? thread.lastAt, now),
        open: chatHref(thread.channel, thread.leadId!, thread.accountId),
      })),
    next: nextFollowUp(myDay, now),
    dark,
  };
};

/* ---------- Which chats ring ---------- */

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const HOURS = /^(\d{1,2}):(\d\d) (am|pm)–(\d{1,2}):(\d\d) (am|pm), (.+)$/;
const minutes = (hour: string, minute: string, half: string) =>
  ((Number(hour) % 12) + (half === "pm" ? 12 : 0)) * 60 + Number(minute);

/**
 * Inside the team's hours, which the server says in India time as
 * "10:30 am–7:00 pm, Mon–Sat". No hours: always. Words this page can't read:
 * no, for a notice at night is worse than none.
 */
export function insideHours(words: string | null, now: Date): boolean {
  if (!words) return true;
  const said = HOURS.exec(words);
  if (!said) return false;
  const india = new Date(now.getTime() + 330 * 60_000);
  const at = india.getUTCHours() * 60 + india.getUTCMinutes();
  const today = (india.getUTCDay() + 6) % 7;
  const [first, last] = said[7].split("–").map((name) => DAYS.indexOf(name));
  const works =
    last === undefined
      ? said[7].split(", ").includes(DAYS[today])
      : first >= 0 && today >= first && today <= last;
  return (
    works &&
    at >= minutes(said[1], said[2], said[3]) &&
    at < minutes(said[4], said[5], said[6])
  );
}

export const TELL_WITHIN_MS = 10 * 60_000;
export const TELL_AGAIN_MS = 60_000;
/** More than this at once are one notice. */
const EACH = 2;

/** What this window told already; the first look at a list tells nothing. */
export type Told = {
  known: Set<string>;
  at: Map<string, number>;
  begun: boolean;
};
export const nothingTold = (): Told => ({
  known: new Set(),
  at: new Map(),
  begun: false,
});

/**
 * The notices this list asks for, by the rules the phones ring by
 * (chat_push.py): the lead's own seller hears it, a lead nobody has goes to the
 * managers, one who writes on is one notice a minute, nothing old rings.
 */
export function noticesOf(
  threads: ChatThread[],
  told: Told,
  who: { personId: string; manager: boolean; may: boolean },
  now = Date.now(),
): DesktopNotice[] {
  const fresh: { thread: ChatThread; key: string }[] = [];
  for (const thread of threads) {
    if (!needsPerson(thread) || !thread.leadId) continue;
    const key = `${thread.key}:${thread.lastId ?? thread.lastAt}`;
    if (told.known.has(key)) continue;
    const mine = thread.ownerId ? thread.ownerId === who.personId : who.manager;
    const old = now - new Date(thread.lastAt).getTime() > TELL_WITHIN_MS;
    // Told a moment ago: what they wrote since is told with the next look.
    if (told.begun && mine && !old && who.may) {
      if (now - (told.at.get(thread.key) ?? 0) < TELL_AGAIN_MS) continue;
      fresh.push({ thread, key });
      told.at.set(thread.key, now);
    }
    told.known.add(key);
  }
  told.begun = true;
  if (fresh.length > EACH)
    return [
      {
        key: fresh
          .map((each) => each.key)
          .join("|")
          .slice(0, 120),
        title: `${fresh.length} chats need you`,
        body: fresh
          .map((each) => each.thread.leadName || "New chat")
          .join(", "),
        open: "/chats",
      },
    ];
  return fresh.map(({ thread, key }) => ({
    key: key.slice(-120),
    title: thread.leadName || "New chat",
    body: previewLine(thread),
    open: chatHref(thread.channel, thread.leadId!, thread.accountId),
  }));
}
