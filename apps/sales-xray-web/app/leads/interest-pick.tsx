"use client";

/**
 * "Interested in" after a call (SX-AFTERCALL, 19 Dec 2026): what the person
 * wants, one tap from the company's own most used values, or Other to type
 * it. Optional: Save never waits for it, and it goes with the same Save.
 * The pills are the Next call pills' family (reminder-time.module.css).
 */

import { PenLine } from "lucide-react";
import { useId } from "react";

import styles from "./interest-pick.module.css";

/** How many of the company's values show as pills. */
export const INTEREST_PILLS = 6;

/** Spellings that differ only in case, hyphens or spaces are one value, as
 *  the server matches them (allocation.key). */
export const interestKey = (value: string) =>
  value.toLowerCase().replace(/-/g, " ").split(/\s+/).filter(Boolean).join(" ");

/** The pills to offer: the lead's own value first when it is not among the
 *  company's top ones, then those, one per spelling. */
export function interestPills(
  values: readonly string[],
  current: string | null,
): string[] {
  const pills: string[] = [];
  const seen = new Set<string>();
  const add = (value: string | null) => {
    const key = value ? interestKey(value) : "";
    if (!key || seen.has(key)) return;
    seen.add(key);
    pills.push(value!.trim());
  };
  const top = values.slice(0, INTEREST_PILLS);
  if (
    current &&
    !top.some((value) => interestKey(value) === interestKey(current))
  )
    add(current);
  top.forEach(add);
  return pills;
}

export function InterestPick({
  values,
  current,
  value,
  other,
  onChange,
}: {
  /** The company's most used values, most used first; null while read. */
  values: readonly string[] | null;
  /** The lead's "Interested in" now. */
  current: string | null;
  /** The value picked here (null: none). */
  value: string | null;
  /** Other is open: the value is typed. */
  other: boolean;
  onChange: (value: string | null, other: boolean) => void;
}) {
  const id = useId();
  const pills = interestPills(values ?? [], current);
  const picked = (pill: string) =>
    !other && !!value && interestKey(value) === interestKey(pill);
  const waiting = values === null && pills.length === 0;
  const typing = !waiting && (other || pills.length === 0);
  return (
    <div className={styles.pick} data-sx-feature="after_call_interest">
      <span className={styles.label} id={`${id}-label`}>
        Interested in (optional)
      </span>
      {waiting ? (
        <div className={styles.pills} aria-hidden="true">
          {[88, 104, 72].map((width) => (
            <span key={width} className={styles.wait} style={{ width }} />
          ))}
        </div>
      ) : null}
      {pills.length ? (
        <div
          className={styles.pills}
          role="group"
          aria-labelledby={`${id}-label`}
        >
          {pills.map((pill) => (
            <button
              key={pill}
              type="button"
              className={styles.pill}
              aria-pressed={picked(pill)}
              onClick={() => onChange(picked(pill) ? null : pill, false)}
            >
              {pill}
            </button>
          ))}
          <button
            type="button"
            className={styles.pill}
            aria-pressed={other}
            onClick={() =>
              other ? onChange(null, false) : onChange(null, true)
            }
          >
            <PenLine size={16} aria-hidden="true" />
            Other
          </button>
        </div>
      ) : null}
      {typing ? (
        <input
          className={styles.input}
          aria-label="Interested in"
          placeholder="What do they want?"
          maxLength={200}
          value={value ?? ""}
          onChange={(event) => onChange(event.target.value || null, true)}
        />
      ) : null}
    </div>
  );
}
