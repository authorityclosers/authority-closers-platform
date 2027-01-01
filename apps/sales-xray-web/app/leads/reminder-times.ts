/**
 * One set of reminder times for every follow-up and task (owner, 22 Nov
 * 2026: "custom times: any date and time, plus quick presets of 1 min,
 * 2 min, 5 min, 15 min, 30 min, 1 h, tomorrow morning, not just 1 hour").
 * Pure: a clock in, a moment out. The lead page's Follow-up, Add task, the
 * after-call's Next call and a lead's quick Book the next call all use it
 * (reminder-time.tsx), so a time means the same everywhere.
 */

import { wallClock } from "./zone-clock";

export type ReminderPreset =
  | "m1"
  | "m2"
  | "m5"
  | "m15"
  | "m30"
  | "hour"
  | "morning";

/** The team's hours as a lead carries them (``work_hours``); only the
 *  opening and its clock matter here. None: 10:00 am on the phone's clock. */
export type OpeningHours = {
  days?: number[];
  start: string;
  timezone?: string;
} | null;

export const REMINDER_PRESETS: readonly {
  key: ReminderPreset;
  label: string;
}[] = [
  { key: "m1", label: "In 1 min" },
  { key: "m2", label: "In 2 min" },
  { key: "m5", label: "In 5 min" },
  { key: "m15", label: "In 15 min" },
  { key: "m30", label: "In 30 min" },
  { key: "hour", label: "In 1 hour" },
  { key: "morning", label: "Tomorrow morning" },
];

/** After a talk, the days customers name most, beside the owner's list. */
export type LaterPreset = "evening" | "days2" | "week";

const LATER_PRESETS: readonly { key: LaterPreset; label: string }[] = [
  { key: "evening", label: "This evening" },
  { key: "days2", label: "In 2 days" },
  { key: "week", label: "Next week" },
];

const EVENING = 18;

export function isLaterPreset(value: unknown): value is LaterPreset {
  return LATER_PRESETS.some((item) => item.key === value);
}

/** Those still ahead: "This evening" only while 6 pm is an hour away. */
export function laterPresets(now: Date = new Date()) {
  return LATER_PRESETS.filter(
    (item) =>
      item.key !== "evening" ||
      laterTime("evening", now).getTime() - now.getTime() >= 60 * 60_000,
  );
}

/** The company app's few times, as customers say them (the seller's own list).
 *  The evening and Monday are moments, so the picker hands them on as a picked
 *  date and time. */
export type CompanyTime = { key: string; label: string; at: Date };

/** Only what is still ahead: this evening while 6 pm is an hour away, and
 *  Monday while it is not simply tomorrow. */
export function companyTimes(
  now: Date = new Date(),
  hours: OpeningHours = null,
): CompanyTime[] {
  const evening = (days: number) =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, EVENING);
  const toMonday = (8 - now.getDay()) % 7 || 7;
  return [
    { key: "m15", label: "15 min", at: presetTime("m15", now) },
    { key: "hour", label: "1 hour", at: presetTime("hour", now) },
    ...(evening(0).getTime() - now.getTime() >= 60 * 60_000
      ? [{ key: "evening", label: "This evening", at: evening(0) }]
      : []),
    {
      key: "morning",
      label: "Tomorrow morning",
      at: tomorrowMorning(now, hours),
    },
    { key: "next_evening", label: "Tomorrow evening", at: evening(1) },
    ...(toMonday > 1
      ? [
          {
            key: "monday",
            label: "Monday",
            at: morningIn(toMonday, now, hours),
          },
        ]
      : []),
  ];
}

const MINUTES: Record<Exclude<ReminderPreset, "morning">, number> = {
  m1: 1,
  m2: 2,
  m5: 5,
  m15: 15,
  m30: 30,
  hour: 60,
};

export function isReminderPreset(value: unknown): value is ReminderPreset {
  return REMINDER_PRESETS.some((item) => item.key === value);
}

/** The moment a wall clock shows a date and minutes, in a clock. */
function fromWall(
  year: number,
  month: number,
  day: number,
  minutes: number,
  timeZone?: string,
): Date {
  const wanted = Date.UTC(year, month - 1, day, 0, minutes);
  let at = wanted;
  for (let round = 0; round < 2; round += 1) {
    const seen = wallClock(new Date(at), timeZone);
    at +=
      wanted - Date.UTC(seen.year, seen.month - 1, seen.day, 0, seen.minutes);
  }
  return new Date(at);
}

/** Tomorrow at the team's opening, in the team's clock; else 10:00 am here. */
export function tomorrowMorning(
  now: Date = new Date(),
  hours: OpeningHours = null,
): Date {
  return morningIn(1, now, hours);
}

/** The team's opening so many days from today (tomorrowMorning's clock). */
export function morningIn(
  days: number,
  now: Date = new Date(),
  hours: OpeningHours = null,
): Date {
  const { minutes, zone } = openingClock(hours);
  const today = wallClock(now, zone);
  return fromWall(today.year, today.month, today.day + days, minutes, zone);
}

/** When the team opens, in its own clock; 10:00 am here with no hours set. */
function openingClock(hours: OpeningHours): { minutes: number; zone?: string } {
  const opening =
    hours &&
    (hours.days?.length ?? 1) > 0 &&
    /^\d{1,2}:\d{2}$/.test(hours.start)
      ? hours.start
      : null;
  const [hour, minute] = (opening ?? "10:00").split(":").map(Number);
  return {
    minutes: hour * 60 + minute,
    zone: opening ? hours?.timezone : undefined,
  };
}

/** A day named without a time ("2026-12-26"): the team's opening that day, the
 *  one clock for it everywhere. Null when it is no date. */
export function openingOn(
  day: string,
  hours: OpeningHours = null,
): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(day);
  if (!match) return null;
  const { minutes, zone } = openingClock(hours);
  const at = fromWall(
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
    minutes,
    zone,
  );
  return Number.isNaN(at.getTime()) ? null : at;
}

/** When a preset reminds, counted from ``now`` (to the second: "In 1 min"
 *  is a minute, not "the next whole minute"). */
export function presetTime(
  key: ReminderPreset,
  now: Date = new Date(),
  hours: OpeningHours = null,
): Date {
  if (key === "morning") return tomorrowMorning(now, hours);
  const at = new Date(now.getTime() + MINUTES[key] * 60_000);
  at.setMilliseconds(0);
  return at;
}

/** This evening at 6; In 2 days and Next week at the team's opening, the
 *  same clock as Tomorrow morning. */
export function laterTime(
  key: LaterPreset,
  now: Date = new Date(),
  hours: OpeningHours = null,
): Date {
  if (key !== "evening") return morningIn(key === "week" ? 7 : 2, now, hours);
  return new Date(now.getFullYear(), now.getMonth(), now.getDate(), EVENING);
}

const pad = (value: number) => String(value).padStart(2, "0");

/** A moment as the date and time inputs' values, on the phone's clock. */
export function splitLocal(at: Date): { date: string; time: string } {
  return {
    date: `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`,
    time: `${pad(at.getHours())}:${pad(at.getMinutes())}`,
  };
}

/** The last day the date field offers: a year from today. The desk takes a
 *  time up to 366 days ahead, so any time on that day is one it takes, also
 *  from a phone that sends it later. */
export function lastReminderDay(now: Date = new Date()): string {
  return splitLocal(
    new Date(now.getFullYear(), now.getMonth(), now.getDate() + 365),
  ).date;
}

/** "2026-11-22T20:42" (the phone's clock) as a moment; null when unreadable. */
export function readLocal(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) return null;
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? null : at;
}

const dayStart = (at: Date) =>
  new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime();

/** The exact time a reminder goes, in words: "Today 8:42 pm", "Tomorrow
 *  10:00 am", "Mon 24 Nov, 10:00 am". */
export function reminderWords(at: Date, now: Date = new Date()): string {
  const clock = at
    .toLocaleTimeString("en-IN", {
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    })
    .toLowerCase()
    .replace(/\s(am|pm)$/, " $1");
  const days = Math.round((dayStart(at) - dayStart(now)) / 86_400_000);
  if (days === 0) return `Today ${clock}`;
  if (days === 1) return `Tomorrow ${clock}`;
  const date = at.toLocaleDateString("en-IN", {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
  return `${date.replace(",", "")}, ${clock}`;
}
