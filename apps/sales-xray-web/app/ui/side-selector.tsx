"use client";

/**
 * Inbound Leads | Cold Leads (Leads redesign, sections 1 and 6; Dipak's final
 * model, 30–31 Oct 2026): a two-option selector, not an on/off switch, so it
 * is always clear which group you are working in. One component for Leads and
 * Home. The chosen side is filled: Inbound with the brand accent, Cold with
 * slate blue. It keeps no state: Leads keeps the side in its address
 * (?side=cold) and opens on Inbound; Home keeps its own. Home's is calm
 * (Dipak, 3 Nov 2026: one accent colour): the chosen side raised in a
 * neutral surface, its words saying which.
 */

import { LogIn, Snowflake } from "lucide-react";
import type { KeyboardEvent } from "react";

import { trackControlChange } from "../telemetry-controls";
import { SideCount } from "./side-count";
import styles from "./side-selector.module.css";

export type Side = "inbound" | "cold";

export const SIDES: readonly { key: Side; label: string }[] = [
  { key: "inbound", label: "Inbound Leads" },
  { key: "cold", label: "Cold Leads" },
];

export function SideSelector({
  value,
  onChange,
  counts,
  notes,
  label = "Lead type",
  tone = "side",
  short = false,
  "data-sx-feature": feature,
}: {
  /** "Inbound" and "Cold" without "Leads", icons kept, so a phone's tool row
   *  fits (owner, live bench, 15 Dec 2026). */
  short?: boolean;
  value: Side;
  "data-sx-feature"?: string;
  onChange: (side: Side) => void;
  /** The leads on each, under its word (Leads); null while they are read. */
  counts?: Readonly<Record<Side, number>> | null;
  /** A short line under it for the chosen side ("Fresh enquiries"); optional. */
  notes?: Partial<Record<Side, string>>;
  label?: string;
  /** side: the chosen side in its colour; calm: in a neutral surface;
   *  home: the owner's chosen Home (01_Home.png, 14 Nov 2026), each side
   *  with its icon, the chosen one a gradient pill. */
  tone?: "side" | "calm" | "home";
}) {
  // A radio group: the arrow keys move between the two, as in any radio group.
  const onKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (
      !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)
    )
      return;
    event.preventDefault();
    const next: Side = value === "inbound" ? "cold" : "inbound";
    trackControlChange(feature, "change", next);
    onChange(next);
    event.currentTarget.parentElement
      ?.querySelector<HTMLButtonElement>(`[data-side="${next}"]`)
      ?.focus();
  };
  const note = notes?.[value];
  return (
    <div className={styles.wrap}>
      <div
        role="radiogroup"
        aria-label={label}
        className={styles.selector}
        data-tone={tone}
        data-value={value}
        data-counted={counts === undefined ? undefined : ""}
      >
        {SIDES.map((side) => {
          const chosen = side.key === value;
          const Icon = side.key === "inbound" ? LogIn : Snowflake;
          return (
            <button
              key={side.key}
              type="button"
              role="radio"
              aria-checked={chosen}
              tabIndex={chosen ? 0 : -1}
              data-side={side.key}
              data-sx-feature={feature}
              data-sx-kind={feature ? "change" : undefined}
              data-sx-value={side.key}
              className={styles.option}
              onClick={() => {
                if (!chosen) onChange(side.key);
              }}
              onKeyDown={onKey}
            >
              {tone === "home" ? (
                <span className={styles.icon} aria-hidden="true">
                  <Icon size={16} strokeWidth={2.5} />
                </span>
              ) : null}
              {counts !== undefined ? (
                <span className={styles.counted}>
                  {side.label.replace(/ Leads$/, "")}
                  <SideCount value={counts?.[side.key]} />
                </span>
              ) : short ? (
                side.label.replace(/ Leads$/, "")
              ) : (
                <span>
                  {side.label.replace(/ Leads$/, "")}
                  <span className={styles.leads}> Leads</span>
                </span>
              )}
            </button>
          );
        })}
      </div>
      {note ? <p className={styles.note}>{note}</p> : null}
    </div>
  );
}
