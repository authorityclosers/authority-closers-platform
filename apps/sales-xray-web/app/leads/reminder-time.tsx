"use client";

/**
 * The reminder time picker (owner, 22 Nov 2026: "custom times: any date and
 * time, plus quick presets"). One picker for the lead page's Follow-up, Add
 * task, the after-call's Next call and Try again, and a lead's Book the next
 * call: In 1, 2, 5, 15 or 30 min, In 1 hour, Tomorrow morning (the team's
 * opening), or Pick date & time with the phone's own date and time pickers.
 * Under them, the exact time it reminds ("Today 8:42 pm"), kept fresh while
 * the sheet is open. The parent keeps the choice; the moment is counted when
 * it saves (``presetTime``).
 */

import { BellRing, CalendarClock } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { useCompanyApp } from "../company-app";
import {
  REMINDER_PRESETS,
  companyTimes,
  isReminderPreset,
  laterPresets,
  lastReminderDay,
  presetTime,
  readLocal,
  reminderWords,
  splitLocal,
  type LaterPreset,
  type OpeningHours,
  type ReminderPreset,
} from "./reminder-times";
import styles from "./reminder-time.module.css";

export type ReminderPick = ReminderPreset | "custom";

/** What the picker shows as chosen: a preset, a picked date and time, or
 *  another time the parent set (an older chip such as "This evening"). */
export function reminderAt(
  pick: string | null,
  custom: string,
  now: Date = new Date(),
  hours: OpeningHours = null,
): Date | null {
  if (isReminderPreset(pick)) return presetTime(pick, now, hours);
  if (pick === "custom") return readLocal(custom);
  return null;
}

export function ReminderTime({
  label,
  pick,
  custom,
  onPick,
  onCustom,
  onLater,
  hours = null,
  other = null,
  now = () => new Date(),
}: {
  /** The picker's heading ("When", "Next call"); none when the sheet says it. */
  label?: string;
  /** The chosen preset, "custom" for a picked date and time, or anything
   *  else the parent set (then ``other`` says when). */
  pick: string | null;
  /** The picked date and time, "2026-11-22T20:42" on the phone's clock. */
  custom: string;
  onPick: (pick: ReminderPick) => void;
  onCustom: (value: string) => void;
  /** After a talk: This evening, In 2 days and Next week too (then ``other``
   *  says when the chosen one is). */
  onLater?: (pick: LaterPreset) => void;
  /** The team's hours: Tomorrow morning is their opening. */
  hours?: OpeningHours;
  /** When the parent's own choice reminds (a pick that is not a preset). */
  other?: Date | null;
  now?: () => Date;
}) {
  const id = useId();
  // The words follow the clock while the sheet is open ("In 5 min" is five
  // minutes from now, not from when the sheet opened).
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setTick((tick) => tick + 1), 15_000);
    return () => window.clearInterval(timer);
  }, []);
  const current = now();
  const at = reminderAt(pick, custom, current, hours) ?? other;
  const past = !!at && at.getTime() < current.getTime() - 30_000;
  // A typed date can pass the field's own end, and not every phone keeps to it.
  const last = lastReminderDay(current);
  const far = !!at && at > new Date(`${last}T23:59:59`);
  const picked = splitLocal(readLocal(custom) ?? presetTime("hour", current));
  const today = splitLocal(current).date;

  const choose = (date: string, time: string) => {
    onCustom(`${date}T${time}`);
    onPick("custom");
  };

  // The company app's times: the evening and Monday travel as a picked moment,
  // and light their own button while it is that moment.
  const companyApp = useCompanyApp();
  const company = companyApp ? companyTimes(current, hours) : [];
  const [picking, setPicking] = useState(false);
  const named =
    pick === "custom"
      ? company.find((item) => {
          const moment = splitLocal(item.at);
          return (
            !isReminderPreset(item.key) &&
            custom.startsWith(`${moment.date}T${moment.time}`)
          );
        })
      : undefined;
  const showFields = pick === "custom" && (picking || !named);
  // Its boxes opened under Save, out of sight: they come into view.
  const fields = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (picking)
      fields.current?.scrollIntoView?.({ block: "center", behavior: "smooth" });
  }, [picking]);

  return (
    <div className={styles.picker}>
      {label ? (
        <span className={styles.label} id={`${id}-label`}>
          {label}
        </span>
      ) : null}
      <div
        className={styles.grid}
        role="group"
        aria-label={label ? undefined : "When"}
        aria-labelledby={label ? `${id}-label` : undefined}
      >
        {companyApp
          ? company.map((item) => (
              <button
                key={item.key}
                type="button"
                className={styles.chip}
                data-company=""
                aria-pressed={
                  isReminderPreset(item.key)
                    ? pick === item.key
                    : !picking && named?.key === item.key
                }
                onClick={() => {
                  setPicking(false);
                  if (isReminderPreset(item.key)) return onPick(item.key);
                  const moment = splitLocal(item.at);
                  choose(moment.date, moment.time);
                }}
              >
                {item.label}
              </button>
            ))
          : null}
        {companyApp
          ? null
          : REMINDER_PRESETS.map((item) => (
              <button
                key={item.key}
                type="button"
                className={styles.chip}
                data-wide={item.key === "morning" || undefined}
                aria-pressed={pick === item.key}
                onClick={() => onPick(item.key)}
              >
                {item.label}
              </button>
            ))}
        {onLater && !companyApp
          ? laterPresets(current).map((item) => (
              <button
                key={item.key}
                type="button"
                className={styles.chip}
                data-later=""
                aria-pressed={pick === item.key}
                onClick={() => onLater(item.key)}
              >
                {item.label}
              </button>
            ))
          : null}
        <button
          type="button"
          className={styles.chip}
          data-full=""
          aria-pressed={showFields}
          onClick={() => {
            setPicking(true);
            // Opens on the time now shown, so a small change is one tap.
            const start = splitLocal(
              at && !past && !far ? at : presetTime("hour", current),
            );
            choose(start.date, start.time);
          }}
        >
          <CalendarClock size={16} aria-hidden="true" />
          Pick date &amp; time
        </button>
      </div>
      {showFields ? (
        <div className={styles.inputs} ref={fields}>
          <label className={styles.field}>
            <span>Date</span>
            <input
              type="date"
              value={picked.date}
              min={today}
              max={last}
              onChange={(event) => {
                if (event.target.value) choose(event.target.value, picked.time);
              }}
            />
          </label>
          <label className={styles.field}>
            <span>Time</span>
            <input
              type="time"
              value={picked.time}
              onChange={(event) => {
                if (event.target.value) choose(picked.date, event.target.value);
              }}
            />
          </label>
        </div>
      ) : null}
      {at ? (
        <p
          className={styles.result}
          data-past={past || far || undefined}
          role="status"
          aria-live="polite"
        >
          <span className={styles.resultIcon} aria-hidden="true">
            <BellRing size={16} />
          </span>
          {past ? (
            <span>That time has passed. Pick a later one.</span>
          ) : far ? (
            <span>That’s more than a year ahead. Pick an earlier one.</span>
          ) : (
            <span>
              Reminds you <strong>{reminderWords(at, current)}</strong>
            </span>
          )}
        </p>
      ) : null}
    </div>
  );
}
