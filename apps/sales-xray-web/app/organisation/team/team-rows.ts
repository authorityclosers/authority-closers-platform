/**
 * The Team page's rows: each seller's day as Home counts it (the Performance
 * engine's read of today), beside the targets set for them, and who needs
 * help first. Pure, so every state can be tested without a screen.
 */
import { sellerDay } from "../../dashboard/home-side";
import type { SellerTargets } from "../../leads/team-engine-client";
import type { Team, WorkHours } from "../../leads/leads-client";
import type { Effort } from "../../performance/performance-client";

/** This long without a call, inside work hours, and the row says so. */
export const QUIET_MINUTES = 60;

type Hours = Pick<WorkHours, "days" | "start" | "end" | "days_off">;

/** None set: the server's own (lead_desk/targets.py DEFAULT_HOURS). */
const DEFAULT_HOURS: Hours = {
  days: [0, 1, 2, 3, 4, 5],
  start: "10:00",
  end: "19:00",
};

export type TeamRow = {
  personId: string;
  name: string;
  photo: string | null;
  calls: number;
  talked: number;
  /** Follow-ups whose time has passed, Home's own count. */
  late: number;
  /** Today's calls target; null: none set. */
  target: number | null;
  /** Fewer calls than the day so far asks for. */
  behind: boolean;
  onLeave: boolean;
  status: string;
  /** Why they are among the first; empty: nothing to help with now. */
  needs: ("no_calls" | "behind" | "quiet" | "late")[];
};

const CLOCK = new Intl.DateTimeFormat("en-IN", {
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
  timeZone: "Asia/Kolkata",
});
export const clockOf = (at: string) => CLOCK.format(new Date(at));

const minuteOf = (time: string) => {
  const [hours, minutes] = time.split(":").map(Number);
  return (hours || 0) * 60 + (minutes || 0);
};

/** India's weekday (0 is Monday) and minute of the day. */
function indiaNow(now: number) {
  const local = new Date(now + 330 * 60_000);
  return {
    date: local.toISOString().slice(0, 10),
    day: (local.getUTCDay() + 6) % 7,
    minute: local.getUTCHours() * 60 + local.getUTCMinutes(),
  };
}

/** Today is no work day here: a weekly day off, or a holiday set. */
export function dayOff(hours: Hours | null | undefined, now: number): boolean {
  const set = hours ?? DEFAULT_HOURS;
  const { date, day } = indiaNow(now);
  return !set.days.includes(day) || set.days_off?.includes(date) === true;
}

/** Minutes of today's work gone by; null outside work hours. */
export function workMinutes(
  hours: Hours | null | undefined,
  now: number,
): number | null {
  const set = hours ?? DEFAULT_HOURS;
  if (dayOff(set, now)) return null;
  const { minute } = indiaNow(now);
  const start = minuteOf(set.start);
  return minute < start || minute >= minuteOf(set.end) ? null : minute - start;
}

export function teamRows({
  effort,
  team,
  targets,
  now,
}: {
  effort: Effort;
  team: Team | null;
  targets: readonly SellerTargets[];
  now: number;
}): TeamRow[] {
  const worked = workMinutes(team?.settings.work_hours, now);
  const off = dayOff(team?.settings.work_hours, now);
  const reps = new Map(team?.reps.map((rep) => [rep.person_id, rep]));
  const aims = new Map(targets.map((item) => [item.person_id, item]));
  return (
    effort.sellers
      // Somebody who left today still has calls on Home, but no page to open.
      .filter((seller) => !team || reps.has(seller.person_id))
      .map((seller) => {
        const day = sellerDay(seller, "all");
        const goal = aims
          .get(seller.person_id)
          ?.progress.find(
            (line) => line.metric === "calls" && line.period === "day",
          );
        const onLeave = reps.get(seller.person_id)?.on_leave === true;
        const last = seller.last_call_at;
        const since = last ? (now - Date.parse(last)) / 60_000 : null;
        const needs: TeamRow["needs"] = [];
        if (!onLeave) {
          if (worked !== null && worked >= QUIET_MINUTES && !day.attempted)
            needs.push("no_calls");
          else if (
            worked !== null &&
            since !== null &&
            since >= QUIET_MINUTES &&
            // A day whose target is done has earned its quiet.
            !(goal && day.attempted >= goal.target)
          )
            needs.push("quiet");
          if (
            goal &&
            day.attempted &&
            goal.behind &&
            day.attempted < goal.target
          )
            needs.push("behind");
          if (day.late) needs.push("late");
        }
        return {
          personId: seller.person_id,
          name: seller.name,
          photo: seller.photo_url ?? null,
          calls: day.attempted,
          talked: day.connected,
          late: day.late,
          target: goal?.target ?? null,
          behind: needs.includes("behind"),
          onLeave,
          status: onLeave
            ? "On leave"
            : !last
              ? off
                ? "Day off"
                : "No calls yet today"
              : needs.includes("quiet")
                ? `No call since ${clockOf(last)}`
                : `Last call ${clockOf(last)}`,
          needs,
        };
      })
      .sort(byNeed)
  );
}

const WEIGHT = { no_calls: 4, behind: 3, quiet: 2, late: 1 } as const;
const weight = (row: TeamRow) =>
  row.needs.reduce((sum, need) => sum + WEIGHT[need], 0);

/** Who needs help first; then the most late, the fewest calls; leave last. */
function byNeed(a: TeamRow, b: TeamRow) {
  return (
    Number(a.onLeave) - Number(b.onLeave) ||
    weight(b) - weight(a) ||
    b.late - a.late ||
    a.calls - b.calls ||
    a.name.localeCompare(b.name)
  );
}

export type TeamGroup = { key: string; title: string; rows: TeamRow[] };

/** The page's lists, those with nobody left out. */
export function teamGroups(rows: readonly TeamRow[]): TeamGroup[] {
  return [
    {
      key: "help",
      title: "Need your help",
      rows: rows.filter((row) => row.needs.length),
    },
    {
      key: "fine",
      title: "Doing fine",
      rows: rows.filter((row) => !row.needs.length && !row.onLeave),
    },
    {
      key: "leave",
      title: "On leave",
      rows: rows.filter((row) => row.onLeave),
    },
  ].filter((group) => group.rows.length);
}

/** The team's day in one line: calls, against the targets set for today. */
export function teamTotals(rows: readonly TeamRow[]) {
  const sum = (value: (row: TeamRow) => number) =>
    rows.reduce((total, row) => total + value(row), 0);
  const aimed = rows.filter((row) => row.target !== null && !row.onLeave);
  return {
    calls: sum((row) => row.calls),
    talked: sum((row) => row.talked),
    late: sum((row) => row.late),
    /** Calls of those who have a target, so the two numbers compare. */
    aimedCalls: aimed.reduce((total, row) => total + row.calls, 0),
    target: aimed.reduce((total, row) => total + (row.target ?? 0), 0),
  };
}

export const count = (value: number, one: string, many = `${one}s`) =>
  `${value.toLocaleString("en-IN")} ${value === 1 ? one : many}`;
