"use client";

/**
 * "When? Just now", on a call logged by hand: the seller may be writing down a
 * call from the afternoon. One line until Change is tapped; then the phone's
 * own date and time pickers, never ahead of now.
 */
import { useId, useState } from "react";

import { readLocal, reminderWords, splitLocal } from "./reminder-times";
import styles from "./call-when.module.css";

/** How far back a call may be written down. */
const DAYS_BACK = 30;
const DAY = 86_400_000;

/** "Today 4:10 pm", "Yesterday 4:10 pm" or "Mon 24 Nov, 4:10 pm". */
export function calledWords(at: Date, now: Date = new Date()): string {
  const yesterday = new Date(now.getTime() - DAY).toDateString();
  return at.toDateString() === yesterday
    ? reminderWords(at, at).replace("Today", "Yesterday")
    : reminderWords(at, now);
}

export function CallWhen({
  onWhen,
  now = () => new Date(),
}: {
  /** The moment of the call; null is just now, counted when it is saved. */
  onWhen: (at: number | null) => void;
  now?: () => Date;
}) {
  const id = useId();
  const [at, setAt] = useState<Date | null>(null);
  const [open, setOpen] = useState(false);
  const [ahead, setAhead] = useState(false);
  const today = now();
  const shown = splitLocal(at ?? today);
  const [typed, setTyped] = useState<{ date: string; time: string } | null>(
    null,
  );
  const fields = typed ?? shown;
  const choose = (date: string, time: string) => {
    setTyped({ date, time });
    const picked = readLocal(`${date}T${time}`);
    if (!picked) return;
    // A call still to come can't be written down: the time above stays.
    const future = picked.getTime() > now().getTime();
    setAhead(future);
    if (future) return;
    setAt(picked);
    onWhen(picked.getTime());
  };
  const justNow = () => {
    setAt(null);
    setTyped(null);
    setAhead(false);
    setOpen(false);
    onWhen(null);
  };
  return (
    <div className={styles.when}>
      <p className={styles.line}>
        <span>
          When? <strong>{at ? calledWords(at, today) : "Just now"}</strong>
        </span>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={`${id}-fields`}
          data-sx-feature="log_call_when"
          onClick={() => (open ? justNow() : setOpen(true))}
        >
          {!open ? "Change" : at ? "Just now" : "Close"}
        </button>
      </p>
      {open ? (
        <div className={styles.fields} id={`${id}-fields`}>
          <label>
            Date
            <input
              type="date"
              value={fields.date}
              min={splitLocal(new Date(today.getTime() - DAYS_BACK * DAY)).date}
              max={splitLocal(today).date}
              onChange={(event) => {
                if (event.target.value) choose(event.target.value, fields.time);
              }}
            />
          </label>
          <label>
            Time
            <input
              type="time"
              value={fields.time}
              onChange={(event) => {
                if (event.target.value) choose(fields.date, event.target.value);
              }}
            />
          </label>
        </div>
      ) : null}
      {ahead ? (
        <p className={styles.ahead} role="alert">
          That time is still to come. Pick an earlier one.
        </p>
      ) : null}
    </div>
  );
}
