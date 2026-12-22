"use client";

/**
 * A company's holidays: whole days nobody works, so no wait counts on them. A
 * date is added or taken away one at a time; the next ones stand first and the
 * ones gone by after them, since the leakage report looks back over those too.
 */
import { Plus, X } from "lucide-react";
import { useState } from "react";

import { indiaToday, noonOf, shiftDay } from "../../dashboard/home-day";
import styles from "./days-off.module.css";

/** As many as the server keeps. */
export const MOST_DAYS_OFF = 60;
/** A holiday lies within a year of today, back or ahead (a bit more ahead). */
const BACK = 366;
const AHEAD = 550;

const WORDS = new Intl.DateTimeFormat("en-IN", {
  weekday: "short",
  day: "numeric",
  month: "short",
  timeZone: "Asia/Kolkata",
});

/** "Fri, 25 Dec", with the year when it isn't this one. */
export function dayOffWords(day: string, today = indiaToday()): string {
  const part = Object.fromEntries(
    WORDS.formatToParts(noonOf(day)).map((piece) => [piece.type, piece.value]),
  );
  const year =
    day.slice(0, 4) === today.slice(0, 4) ? "" : ` ${day.slice(0, 4)}`;
  return `${part.weekday}, ${part.day} ${part.month}${year}`;
}

/** The next ones first, soonest on top; then the ones gone by, newest first. */
export function daysOffInOrder(days: readonly string[], today: string) {
  const sorted = [...new Set(days)].sort();
  return {
    next: sorted.filter((day) => day >= today),
    past: sorted.filter((day) => day < today).reverse(),
  };
}

/** Whether this date can be added: a real one, near enough to today. */
export function canBeOff(day: string, today: string): boolean {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(day) &&
    day >= shiftDay(today, -BACK) &&
    day <= shiftDay(today, AHEAD)
  );
}

export function DaysOff({
  days,
  onChange,
  disabled = false,
}: {
  days: readonly string[];
  onChange: (days: string[]) => void;
  disabled?: boolean;
}) {
  const [picked, setPicked] = useState("");
  const [back, setBack] = useState(false);
  const today = indiaToday();
  const { next, past } = daysOffInOrder(days, today);
  const full = days.length >= MOST_DAYS_OFF;
  const ready = !full && canBeOff(picked, today);
  const add = () => {
    if (!ready || disabled) return;
    onChange([...new Set([...days, picked])].sort());
    setPicked("");
    if (picked < today) setBack(true);
  };
  const chip = (day: string) => {
    const words = dayOffWords(day, today);
    return (
      <li key={day} className={styles.day} data-past={day < today || undefined}>
        <span>{words}</span>
        <button
          type="button"
          data-sx-feature="org_work_hours_holiday_remove"
          aria-label={`Remove ${words}`}
          disabled={disabled}
          onClick={() => onChange(days.filter((item) => item !== day))}
        >
          <X size={16} strokeWidth={2.4} aria-hidden="true" />
        </button>
      </li>
    );
  };
  return (
    <div className={styles.off} role="group" aria-label="Holidays">
      <div className={styles.add}>
        <input
          type="date"
          data-sx-feature="org_work_hours_holiday_date"
          aria-label="A holiday's date"
          value={picked}
          min={shiftDay(today, -BACK)}
          max={shiftDay(today, AHEAD)}
          disabled={disabled || full}
          onChange={(event) => setPicked(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            add();
          }}
        />
        <button
          type="button"
          data-sx-feature="org_work_hours_holiday_add"
          disabled={disabled || !ready}
          onClick={add}
        >
          <Plus size={18} strokeWidth={2.2} aria-hidden="true" />
          Add
        </button>
      </div>
      {next.length || (back && past.length) ? (
        <ul className={styles.days}>
          {next.map(chip)}
          {back ? past.map(chip) : null}
        </ul>
      ) : null}
      {past.length && !back ? (
        <button
          type="button"
          className={styles.earlier}
          data-sx-feature="org_work_hours_holiday_earlier"
          onClick={() => setBack(true)}
        >
          {past.length === 1 ? "1 earlier one" : `${past.length} earlier ones`}
        </button>
      ) : null}
    </div>
  );
}
