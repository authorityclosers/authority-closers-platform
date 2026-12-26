/**
 * Tasks in a seller's words (work-memory engine, docs/product/lead-desk/
 * work-memory-engine.md): what each kind is called, when one is due, and the
 * quick times Remind offers. Times are the phone's own (India for our sellers).
 */

import {
  CalendarClock,
  CircleDot,
  Mail,
  MessageCircle,
  Paperclip,
  Phone,
  type LucideIcon,
} from "lucide-react";

import { indiaToday } from "../dashboard/home-day";
import { displayName } from "../display-name";
import type { TaskBucket, TaskKind, TaskView } from "./leads-client";

export const TASK_KINDS: { key: TaskKind; label: string; icon: LucideIcon }[] =
  [
    { key: "call_back", label: "Call back", icon: Phone },
    { key: "whatsapp", label: "WhatsApp", icon: MessageCircle },
    { key: "email", label: "Email", icon: Mail },
    { key: "send_file", label: "Send file", icon: Paperclip },
    { key: "meeting", label: "Meeting", icon: CalendarClock },
    { key: "other", label: "Other", icon: CircleDot },
  ];

export function kindOf(kind: TaskKind) {
  return TASK_KINDS.find((item) => item.key === kind) ?? TASK_KINDS[5];
}

/** What Tasks keeps its lists under: an India day's own, so yesterday's are
 *  never drawn as today's. */
export const keptTasks = (now = new Date()) => `tasks:${indiaToday(now)}`;

export const BUCKETS: { key: TaskBucket; label: string }[] = [
  { key: "overdue", label: "Overdue" },
  { key: "today", label: "Today" },
  { key: "upcoming", label: "Upcoming" },
];

/** "3:00 pm" on every phone, as `when` says it (22 Dec 2026: a task read
 *  "15:00" on the page whose follow-up read "3:00 pm"). */
const clock = (at: Date) =>
  at
    .toLocaleTimeString("en-IN", {
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    })
    .replace(/\s(am|pm)$/i, "\u00a0$1");

/** "Fri 25 Dec": no comma, as the day before the time has its own. */
const date = (at: Date) =>
  at
    .toLocaleDateString("en-IN", {
      weekday: "short",
      day: "numeric",
      month: "short",
    })
    .replace(",", "");

const dayStart = (at: Date) =>
  new Date(at.getFullYear(), at.getMonth(), at.getDate());

/** Whole days from `now`'s day to `at`'s day (0 today, 1 tomorrow, -1 yesterday). */
export function daysFrom(at: Date, now: Date): number {
  return Math.round(
    (dayStart(at).getTime() - dayStart(now).getTime()) / 86_400_000,
  );
}

/** The list a task due `at` lands in, as the server sorts them (overdue a minute past). */
export function bucketFor(at: Date, now: Date = new Date()): TaskBucket {
  if (at.getTime() < now.getTime() - 60_000) return "overdue";
  return daysFrom(at, now) === 0 ? "today" : "upcoming";
}

/** When a task is due, the way the list says it: "5:30 pm", "Tomorrow, 10:00 am". */
export function dueWords(
  task: Pick<TaskView, "starts_at">,
  now: Date = new Date(),
): string {
  const at = new Date(task.starts_at);
  const days = daysFrom(at, now);
  if (days === 0) return clock(at);
  if (days === 1) return `Tomorrow, ${clock(at)}`;
  if (days === -1) return `Yesterday, ${clock(at)}`;
  return `${date(at)}, ${clock(at)}`;
}

/**
 * A task's words on its own lead's page, where the name is in the bar already:
 * "Call back Asha Rao" is "Call back" there, "Send the quote to Asha Rao" is
 * "Send the quote". For showing only; what is saved keeps the name.
 */
export function onLeadPage(title: string, name?: string | null): string {
  const words = title.trim();
  const who = name?.trim();
  if (!who || !words.toLowerCase().endsWith(who.toLowerCase())) return title;
  const rest = words.slice(0, words.length - who.length);
  // The name must stand on its own: "Call Joanna" is not about "Anna".
  if (!/[\s:·,-]$/.test(rest)) return title;
  const short = rest
    .replace(/[\s:·,-]+$/, "")
    .replace(/\s+(?:to|with|for)$/i, "")
    .trim();
  return short || title;
}

/** Whose a task is when it isn't the viewer's own: "for Priya" (orchestrator, owner
 *  bugs 218-219, 15 Nov 2026: a task added on a seller's lead stays the seller's). */
export function forWhom(
  task: { owner_person_id: string | null; owner_name?: string | null },
  me: string | null | undefined,
): string {
  if (!me || !task.owner_person_id || task.owner_person_id === me) return "";
  const first = task.owner_name?.trim().split(/\s+/)[0];
  return first ? `for ${first}` : "";
}

/** Who gave the viewer this task: "From Asha". Nothing on their own tasks, and
 *  nothing on a teammate's (that row says whose it is). */
export function fromWhom(
  task: {
    owner_person_id: string | null;
    created_by_person_id?: string | null;
    created_by_name?: string | null;
  },
  me: string | null | undefined,
): string {
  if (!me || task.owner_person_id !== me || task.created_by_person_id === me)
    return "";
  const first = task.created_by_name?.trim().split(/\s+/)[0];
  return first ? `From ${displayName(first)}` : "";
}

/** The list's heading counts: "Overdue 3". */
export function bucketLabel(
  bucket: { key: TaskBucket; label: string },
  counts: Partial<Record<TaskBucket, number>> | null,
): string {
  const count = counts?.[bucket.key] ?? 0;
  return count > 0 ? `${bucket.label} ${count}` : bucket.label;
}

export type QuickTime = { key: string; label: string; at: Date };

/** Remind's quick times: in an hour, this evening (before 5 PM), tomorrow
    morning and tomorrow afternoon (persona QA 8417b4d1, 31 Oct 2026). */
export function quickTimes(now: Date = new Date()): QuickTime[] {
  const hour = new Date(now.getTime() + 60 * 60_000);
  hour.setSeconds(0, 0);
  hour.setMinutes(Math.ceil(hour.getMinutes() / 5) * 5);
  const evening = dayStart(now);
  evening.setHours(18);
  const tomorrow = dayStart(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(10);
  const afternoon = new Date(tomorrow);
  afternoon.setHours(16);
  return [
    { key: "hour", label: "In 1 hour", at: hour },
    ...(now.getHours() < 17
      ? [{ key: "evening", label: "This evening", at: evening }]
      : []),
    { key: "tomorrow", label: "Tomorrow 10 AM", at: tomorrow },
    { key: "afternoon", label: "Tomorrow 4 PM", at: afternoon },
  ];
}

/** A Date as a datetime-local input's value, in the phone's own time. */
export function localInput(at: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(
    at.getHours(),
  )}:${pad(at.getMinutes())}`;
}

export const SNOOZES: {
  key: "15m" | "1h" | "evening" | "tomorrow";
  label: string;
}[] = [
  { key: "15m", label: "15 minutes" },
  { key: "1h", label: "1 hour" },
  { key: "evening", label: "This evening" },
  { key: "tomorrow", label: "Tomorrow" },
];
