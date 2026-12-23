"use client";

/**
 * Growth's months, each a glass tube filled by its calls, newest at the end:
 * tap one to see that whole month, back to the first lead or call.
 */
import { useEffect, useRef, type CSSProperties } from "react";

import { noonOf } from "../dashboard/home-day";
import { tick } from "../ui/haptics";
import styles from "./growth-days.module.css";
import { monthName, thisMonth, type MonthSeen } from "./growth-months";
import type { GrowthPeriod } from "./growth-visual";

const SHORT = new Intl.DateTimeFormat("en-GB", {
  month: "short",
  timeZone: "Asia/Kolkata",
});

const plural = (count: number, one: string) =>
  `${count.toLocaleString("en-IN")} ${one}${count === 1 ? "" : "s"}`;

export function MonthRail({
  months,
  period,
  onPeriod,
}: {
  months: readonly MonthSeen[];
  /** "month", or a past month's key. */
  period: GrowthPeriod;
  onPeriod: (period: GrowthPeriod) => void;
}) {
  const now = thisMonth();
  const chosen = period === "month" ? now : period;
  const most = Math.max(1, ...months.map((month) => month.calls));
  const rail = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = rail.current;
    const tube = box?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!box || !tube) return;
    box.scrollTo?.({
      left: tube.offsetLeft - (box.clientWidth - tube.offsetWidth) / 2,
      behavior: "instant",
    });
  }, [chosen]);
  return (
    <div
      className={styles.rail}
      data-months=""
      ref={rail}
      role="group"
      aria-label="Month"
    >
      {months.map(({ month, calls, leads }) => {
        const key = month.slice(0, 7);
        return (
          <button
            key={key}
            data-sx-feature="growth_months_month"
            type="button"
            className={styles.tube}
            data-lit={key === chosen ? "" : undefined}
            aria-pressed={key === chosen}
            aria-label={[
              monthName(key),
              ...(calls ? [plural(calls, "call")] : []),
              ...(leads ? [plural(leads, "lead")] : []),
            ].join(", ")}
            onClick={() => {
              tick();
              onPeriod(key === now ? "month" : (key as GrowthPeriod));
            }}
            style={
              {
                "--level": calls ? 0.1 + (calls / most) * 0.9 : 0,
              } as CSSProperties
            }
          >
            <span aria-hidden="true">{key.slice(0, 4)}</span>
            <b aria-hidden="true">{SHORT.format(noonOf(month)).slice(0, 3)}</b>
            <small aria-hidden="true">
              {calls ? calls.toLocaleString("en-IN") : ""}
            </small>
          </button>
        );
      })}
    </div>
  );
}
