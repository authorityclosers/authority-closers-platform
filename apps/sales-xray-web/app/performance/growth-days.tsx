"use client";

/**
 * Growth's period on a phone (owner, 18 Dec 2026, in place of Today | 7 days
 * | Month: "a calendar, something far better"). The month's days stand as
 * glass tubes, each filled by that day's calls: tap one to see that day. The
 * last 7 days and the month are a tap beside the name of what is shown, and
 * the name opens the calendar for any day back to 90.
 */
import { CalendarDays, ChevronDown } from "lucide-react";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";

import { DaySheet } from "../dashboard/day-sheet";
import { dayName, indiaToday, noonOf, shiftDay } from "../dashboard/home-day";
import { SlideText } from "../report-library/call-parts";
import { tick } from "../ui/haptics";
import styles from "./growth-days.module.css";
import { MonthRail } from "./growth-month-rail";
import { isPastMonth, monthName, type MonthSeen } from "./growth-months";
import { PartBefore, useKeptRead } from "./kept-read";
import { readDailyCalls, type GrowthPeriod, type Slot } from "./growth-visual";

const RAIL = 30;
const part = (options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-GB", { ...options, timeZone: "Asia/Kolkata" });
const WEEKDAY = part({ weekday: "short" });
const DATE = part({ day: "numeric" });
const MONTH = part({ month: "long" });
const FULL = part({ weekday: "long", day: "numeric", month: "long" });

/** Calls made each day, newest reads kept; empty until they arrive. */
function useDailyCalls(team: boolean | null, days: number) {
  // Without counts the days can still be picked.
  const read = useKeptRead<readonly Slot[]>(
    team === null ? null : `growth:days:${team}:${days}`,
    Array.isArray,
    (signal) => readDailyCalls(days, team === true, signal),
  );
  const slots = read.value;
  const calls = useMemo(
    () => new Map((slots ?? []).map((slot) => [slot.key, slot.calls])),
    [slots],
  );
  return { calls, read };
}

export function GrowthDays({
  period,
  day,
  team,
  months,
  onPeriod,
  onDay,
}: {
  period: GrowthPeriod;
  /** The chosen past day, or null for today. */
  day: string | null;
  /** Whether the numbers are the team's; null until that is known. */
  team: boolean | null;
  /** The months with anything in them, newest first. */
  months: readonly MonthSeen[];
  onPeriod: (period: GrowthPeriod) => void;
  onDay: (day: string | null) => void;
}) {
  const [picking, setPicking] = useState(false);
  const { calls, read } = useDailyCalls(team, picking ? 90 : RAIL);
  const today = indiaToday();
  const chosen = day ?? today;
  const days = useMemo(
    () => Array.from({ length: RAIL }, (_, index) => shiftDay(today, -index)),
    [today],
  );
  const most = Math.max(1, ...days.map((key) => calls.get(key) ?? 0));
  const lit = (key: string) =>
    period === "1"
      ? key === chosen
      : period === "7"
        ? key > shiftDay(today, -7)
        : key.slice(0, 7) === today.slice(0, 7);
  const past = isPastMonth(period);
  // By month there is a tube a month, once there is more than one.
  const byMonth = past || (period === "month" && months.length > 1);
  const name = past
    ? monthName(period)
    : period === "7"
      ? "Last 7 days"
      : period === "month"
        ? MONTH.format(noonOf(today))
        : day
          ? dayName(day)
          : "Today";

  // The strip runs from its right end, so today is where it rests, also when
  // the page comes back; a chosen day comes to the middle.
  const rail = useRef<HTMLDivElement>(null);
  const seen = useRef(false);
  useEffect(() => {
    const box = rail.current;
    const tube = box?.querySelector<HTMLElement>(`[data-day="${chosen}"]`);
    if (!box || !tube) return;
    box.scrollTo?.({
      left: tube.offsetLeft - (box.clientWidth - tube.offsetWidth) / 2,
      behavior:
        seen.current &&
        !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
          ? "smooth"
          : "instant",
    });
    seen.current = true;
  }, [chosen, byMonth]);

  const span = (key: "7" | "month", label: string) => (
    <button
      data-sx-feature={`growth_days_${key === "7" ? "week" : "month"}`}
      type="button"
      aria-pressed={key === "month" ? past || period === key : period === key}
      onClick={() => {
        tick();
        // A second tap goes back to the day.
        onPeriod(period === key || (past && key === "month") ? "1" : key);
      }}
    >
      {label}
    </button>
  );
  return (
    <div className={styles.days} role="group" aria-label="Growth for">
      <div className={styles.head}>
        <button
          data-sx-feature="growth_days_calendar"
          type="button"
          className={styles.name}
          aria-haspopup="dialog"
          aria-label={`${name}. Pick a day`}
          onClick={() => setPicking(true)}
        >
          <CalendarDays size={22} strokeWidth={2} aria-hidden="true" />
          <strong>
            <SlideText>{name}</SlideText>
          </strong>
          <ChevronDown size={18} strokeWidth={2.4} aria-hidden="true" />
        </button>
        <span className={styles.spans}>
          {span("7", "7 days")}
          {span("month", "Month")}
        </span>
      </div>
      {byMonth ? (
        <MonthRail months={months} period={period} onPeriod={onPeriod} />
      ) : null}
      <div className={styles.rail} ref={rail} hidden={byMonth}>
        {days.map((key) => {
          const made = calls.get(key) ?? 0;
          const at = noonOf(key);
          return (
            <button
              key={key}
              data-sx-feature="growth_days_day"
              type="button"
              className={styles.tube}
              data-day={key}
              data-lit={lit(key) ? "" : undefined}
              aria-pressed={period === "1" && key === chosen}
              aria-label={`${FULL.format(at)}${made ? `, ${made} ${made === 1 ? "call" : "calls"}` : ""}`}
              onClick={() => {
                tick();
                onDay(key === today ? null : key);
              }}
              style={
                {
                  "--level": made ? 0.1 + (made / most) * 0.9 : 0,
                } as CSSProperties
              }
            >
              <span aria-hidden="true">{WEEKDAY.format(at).slice(0, 1)}</span>
              <b aria-hidden="true">{DATE.format(at)}</b>
              <small aria-hidden="true">{made || ""}</small>
            </button>
          );
        })}
      </div>
      {byMonth ? null : <PartBefore read={read} />}
      <DaySheet
        open={picking}
        onClose={() => setPicking(false)}
        day={day}
        calls={calls}
        description="Darker days had more calls."
        onPick={onDay}
      />
    </div>
  );
}
