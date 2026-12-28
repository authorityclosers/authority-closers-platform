"use client";

/** An answer's last day, and who said yes to it: only where the owner switched
 *  the training on. */
import { useId } from "react";

import type { Fact } from "./founders-brain-client";
import { today } from "./practice/say";
import css from "./brain-yes.module.css";

/** "3 Jan 2027". */
export const longDay = (iso: string) =>
  new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });

/** Under an answer: who said yes and when, and its last day. */
export function Stamp({ fact }: { fact: Fact | undefined }) {
  if (!fact) return null;
  const lines = [
    fact.by && fact.at
      ? `Approved by ${fact.by}, ${longDay(today(Date.parse(fact.at)))}`
      : "Not approved yet",
    ...(fact.last_day
      ? [
          fact.ended
            ? `Ended on ${longDay(fact.last_day)}. Nobody gets it now.`
            : `Until ${longDay(fact.last_day)}`,
        ]
      : []),
    ...(fact.draft ? ["Newer words wait for a yes"] : []),
  ];
  return (
    <p className={css.stamp} data-ended={fact.ended || undefined}>
      {lines.map((line) => (
        <span key={line}>{line}</span>
      ))}
    </p>
  );
}

/** Where the training is off again: this answer had its last day. */
export const Over = ({ day }: { day: string | undefined }) =>
  day ? (
    <p className={css.stamp} data-ended="">
      <span>{`Ended on ${longDay(day)}. Nobody gets it now.`}</span>
      <span>Save it again to bring it back.</span>
    </p>
  ) : null;

/** The day after which nobody gets it: none, or one from today on. */
export function LastDay({
  day,
  disabled = false,
  onChange,
}: {
  day: string | null;
  disabled?: boolean;
  onChange: (day: string | null) => void;
}) {
  const id = useId();
  return (
    <div className={css.last}>
      <label htmlFor={id}>
        Last day
        <small>{day ? "Nobody gets it after" : "None"}</small>
      </label>
      <input
        id={id}
        type="date"
        min={today()}
        value={day ?? ""}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value || null)}
      />
      {day ? (
        <button
          data-sx-feature="brain_last_day_none"
          type="button"
          disabled={disabled}
          onClick={() => onChange(null)}
        >
          No last day
        </button>
      ) : null}
    </div>
  );
}
