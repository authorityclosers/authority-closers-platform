"use client";

import { ArrowRight, Snowflake } from "lucide-react";
import type { CSSProperties } from "react";

import type { Effort, SideEffort } from "../performance/performance-client";
import { minutes } from "./metric-pager";
import styles from "./side-duel.module.css";

/** Inbound and Cold head to head (owner, live bench, 11 Dec 2026: "an empty
 *  box in the middle"): Inbound at the left end, Cold at the right, "vs"
 *  between; each measure is one row with its two numbers at the ends, the
 *  larger one bold in its side's colour, and a bar under it splitting the
 *  total between the two. */
export function SideDuel({ effort }: { effort: Effort | null }) {
  const number = (value: number | undefined) =>
    value?.toLocaleString("en-IN") ?? "–";
  const metrics = [
    {
      label: "Connected",
      raw: (day?: SideEffort) => day?.connected,
      value: (day?: SideEffort) => number(day?.connected),
    },
    {
      label: "Tried",
      raw: (day?: SideEffort) => day?.attempted,
      value: (day?: SideEffort) => number(day?.attempted),
    },
    {
      label: "Talk time",
      raw: (day?: SideEffort) => day?.talk_seconds,
      value: (day?: SideEffort) => (day ? minutes(day.talk_seconds) : "–"),
    },
    {
      // Calls whose outcome the phone never told us: their own count.
      label: "Unknown outcomes",
      raw: (day?: SideEffort) => (day ? (day.unknown ?? 0) : undefined),
      value: (day?: SideEffort) => number(day ? (day.unknown ?? 0) : undefined),
    },
  ];
  return (
    <div className={styles.splitDuel}>
      <div className={styles.duelHead} aria-hidden="true">
        <span data-side="inbound">
          <ArrowRight size={16} strokeWidth={2.4} />
          Inbound
        </span>
        <span className={styles.duelVs}>vs</span>
        <span data-side="cold">
          Cold
          <Snowflake size={16} strokeWidth={2.4} />
        </span>
      </div>
      <ul className={styles.duelRows}>
        {metrics.map(({ label, raw, value }) => {
          const left = raw(effort?.inbound);
          const right = raw(effort?.cold);
          const total = (left ?? 0) + (right ?? 0);
          const share =
            left !== undefined && right !== undefined && total > 0
              ? Math.round((left / total) * 100)
              : null;
          const ahead =
            share === null
              ? undefined
              : share > 50
                ? "inbound"
                : share < 50
                  ? "cold"
                  : undefined;
          return (
            <li
              key={label}
              aria-label={`${label}: Inbound ${value(effort?.inbound)}, Cold ${value(effort?.cold)}`}
            >
              <span className={styles.duelRow} aria-hidden="true">
                <strong
                  data-side="inbound"
                  data-ahead={ahead === "inbound" || undefined}
                >
                  {value(effort?.inbound)}
                </strong>
                <span>{label}</span>
                <strong
                  data-side="cold"
                  data-ahead={ahead === "cold" || undefined}
                >
                  {value(effort?.cold)}
                </strong>
              </span>
              <span
                className={styles.duelBar}
                aria-hidden="true"
                data-empty={share === null || undefined}
                style={{ "--share": `${share ?? 50}%` } as CSSProperties}
              >
                <i />
                <i />
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
