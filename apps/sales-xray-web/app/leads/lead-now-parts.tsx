"use client";

/** The pieces at the top of a lead's page (23 Dec 2026): what they want, and
 *  the stage as one compact control. What they say comes from lead-now.ts. */

import styles from "./lead-now.module.css";

/** What they asked for, the first words of the page a seller needs. */
export function LeadWants({
  wants,
}: {
  wants: { main: string; more: string | null } | null;
}) {
  if (!wants) return null;
  return (
    <div className={styles.wants} data-lead-wants="">
      <span className={styles.readerOnly}>They want: </span>
      <strong>{wants.main}</strong>
      {wants.more ? <span>{wants.more}</span> : null}
    </div>
  );
}

/**
 * How far along the path the lead is, as one slim line of steps in the
 * stage's own colour. A tap opens the whole path under it, each step with its
 * name, on a phone; wider screens always show the path itself.
 */
export function StageTrack({
  steps,
  current,
  open,
  onToggle,
}: {
  steps: readonly { key: string; label: string }[];
  current: string;
  open: boolean;
  onToggle: () => void;
}) {
  const at = steps.findIndex((step) => step.key === current);
  if (at < 0) return null;
  return (
    <button
      type="button"
      className={styles.track}
      aria-expanded={open}
      aria-label={`Step ${at + 1} of ${steps.length}: ${open ? "hide" : "show"} the path`}
      data-sx-feature="lead_stage_path"
      onClick={onToggle}
    >
      {steps.map((step, index) => (
        <span
          key={step.key}
          data-state={index < at ? "done" : index === at ? "now" : "ahead"}
        />
      ))}
    </button>
  );
}
