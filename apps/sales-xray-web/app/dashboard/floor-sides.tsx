"use client";

/**
 * All | Inbound | Cold on the team's Home (22 Dec 2026): both lead types
 * together first, for those who look after both. The same glossy pill as the
 * seller's Inbound | Cold; the arrow keys move along it, as in any radio group.
 */
import { LogIn, Snowflake } from "lucide-react";
import type { CSSProperties, KeyboardEvent } from "react";

import { trackControlChange } from "../telemetry-controls";
import { controlChoiceValue } from "../ui/kit";
import { SideCount } from "../ui/side-count";
import type { FloorSide } from "./home-side";
import styles from "./floor-sides.module.css";

const OPTIONS: readonly {
  key: FloorSide;
  label: string;
  Icon?: typeof LogIn;
}[] = [
  { key: "all", label: "All" },
  { key: "inbound", label: "Inbound", Icon: LogIn },
  { key: "cold", label: "Cold", Icon: Snowflake },
];

export function FloorSides({
  value,
  onChange,
  counts,
  "data-sx-feature": feature,
}: {
  value: FloorSide;
  /** The leads on each, under its word (Leads); null while they are read. */
  counts?: Readonly<Record<FloorSide, number>> | null;
  onChange: (side: FloorSide) => void;
  "data-sx-feature"?: string;
}) {
  const at = OPTIONS.findIndex((option) => option.key === value);
  const onKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    const step = ["ArrowRight", "ArrowDown"].includes(event.key)
      ? 1
      : ["ArrowLeft", "ArrowUp"].includes(event.key)
        ? -1
        : 0;
    if (!step) return;
    event.preventDefault();
    const next = OPTIONS[(at + step + OPTIONS.length) % OPTIONS.length].key;
    trackControlChange(
      feature,
      "change",
      controlChoiceValue(["all", "inbound", "cold"], next),
    );
    onChange(next);
    event.currentTarget.parentElement
      ?.querySelector<HTMLButtonElement>(`[data-side="${next}"]`)
      ?.focus();
  };
  return (
    <div className={styles.wrap}>
      <div
        role="radiogroup"
        aria-label="Lead type"
        className={styles.sides}
        data-value={value}
        data-counted={counts === undefined ? undefined : ""}
        style={{ "--at": at } as CSSProperties}
      >
        {OPTIONS.map(({ key, label, Icon }) => (
          <button
            key={key}
            type="button"
            role="radio"
            aria-checked={key === value}
            tabIndex={key === value ? 0 : -1}
            data-side={key}
            data-sx-feature={feature}
            data-sx-kind={feature ? "change" : undefined}
            data-sx-value={controlChoiceValue(["all", "inbound", "cold"], key)}
            className={styles.option}
            onClick={() => {
              if (key !== value) onChange(key);
            }}
            onKeyDown={onKey}
          >
            {Icon ? (
              <Icon size={14} strokeWidth={2.5} aria-hidden="true" />
            ) : null}
            {counts === undefined ? (
              label
            ) : (
              <span className={styles.counted}>
                {label}
                <SideCount value={counts?.[key]} />
              </span>
            )}
          </button>
        ))}
      </div>
    </div>
  );
}
