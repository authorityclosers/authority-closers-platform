"use client";

/**
 * What belongs to a call that didn't connect, and nothing else: why, if the
 * seller knows (three common reasons and Other reason), and when the app tries again,
 * planned by itself in the team's hours, with a small Change. No date to pick,
 * no next step.
 */
import { useState } from "react";

import { when } from "./leads-client";
import styles from "./not-connected.module.css";
import { ReminderTime, reminderAt } from "./reminder-time";
import type { OpeningHours } from "./reminder-times";

type Reason = { key: string; label: string };

/** The reasons in reach; the rest are behind Other reason. */
const COMMON: readonly Reason[] = [
  { key: "busy", label: "Busy" },
  { key: "switched_off", label: "Switched off" },
  { key: "invalid_number", label: "Wrong number" },
];

export function MissReasons({
  all,
  open,
  chosen,
  saving = null,
  disabled = false,
  onPick,
  onMore,
}: {
  /** Every reason the desk knows, for Other reason. */
  all: readonly Reason[];
  /** All of them shown. */
  open: boolean;
  chosen: string | null;
  /** The reason on its way (saved in one tap). */
  saving?: string | null;
  disabled?: boolean;
  onPick: (key: string) => void;
  onMore: () => void;
}) {
  // A reason the phone gave that isn't one of the three stands beside them.
  // "No answer" is what Not connected says already.
  const other = all.find(
    (item) =>
      item.key === chosen &&
      item.key !== "did_not_pick" &&
      !COMMON.some((common) => common.key === item.key),
  );
  const shown = open ? all : other ? [other, ...COMMON] : COMMON;
  return (
    <div className={styles.reasons}>
      <span className={styles.label}>
        {open ? "What happened?" : "Why, if you know"}
      </span>
      <div
        className={styles.chips}
        role="group"
        aria-label={open ? "What happened" : "Why it didn't connect"}
      >
        {shown.map((item) => (
          <button
            key={item.key}
            type="button"
            className={styles.chip}
            aria-pressed={chosen === item.key}
            aria-busy={saving === item.key || undefined}
            data-sx-feature={`wrap_up_${item.key}`}
            disabled={disabled}
            onClick={() => onPick(item.key)}
          >
            {item.label}
          </button>
        ))}
        {open ? null : (
          <button
            type="button"
            className={styles.chip}
            data-more=""
            data-sx-feature="wrap_up_other"
            disabled={disabled}
            onClick={onMore}
          >
            Other reason
          </button>
        )}
      </div>
    </div>
  );
}

/** "Next try today 6:10 pm", and Change. */
export function NextTry({
  at,
  fallback,
  onChange,
}: {
  at: Date | null;
  /** Said when there is no time: the desk picks it, or there is none. */
  fallback: string | null;
  onChange?: () => void;
}) {
  if (!at && !fallback) return null;
  return (
    <p className={styles.next}>
      <span>{at ? `Next try ${when(at.toISOString())}` : fallback}</span>
      {onChange ? (
        <button
          type="button"
          className={styles.change}
          data-sx-feature="wrap_up_pickernext_try"
          onClick={onChange}
        >
          Change
        </button>
      ) : null}
    </p>
  );
}

/** On the Saved screen: another time for the next try, saved on its own. */
export function ChangeNextTry({
  hours,
  onSet,
}: {
  hours: OpeningHours;
  /** Saves it; its message when it didn't. */
  onSet: (at: Date) => Promise<string | null>;
}) {
  const [pick, setPick] = useState<string>("morning");
  const [custom, setCustom] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    const at = reminderAt(pick, custom, new Date(), hours);
    if (!at || saving) return;
    setSaving(true);
    setError(null);
    const said = await onSet(at);
    setSaving(false);
    setError(said);
  };
  return (
    <div className={styles.picker}>
      <ReminderTime
        label="Next try"
        pick={pick}
        custom={custom}
        hours={hours}
        onPick={setPick}
        onCustom={setCustom}
      />
      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}
      <button
        type="button"
        className={styles.set}
        data-sx-feature="wrap_up_set_next_try"
        disabled={saving}
        onClick={() => void save()}
      >
        {saving ? "Saving…" : "Set next try"}
      </button>
    </div>
  );
}
