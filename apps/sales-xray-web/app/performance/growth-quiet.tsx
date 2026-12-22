"use client";

/**
 * Growth before the first call. A row of noughts says nothing, so the page says
 * it in one line with the one thing to do about it, and shows what yesterday came
 * to, in grey, as the day to beat. A past day, a week or a month without a call
 * has only the line.
 */

import { Phone } from "lucide-react";
import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";

import { indiaToday, shiftDay } from "../dashboard/home-day";
import { leadsHref } from "../dashboard/seller-home";
import { tick } from "../ui/haptics";
import styles from "./growth-quiet.module.css";
import { both, type GrowthPeriod } from "./growth-visual";
import { readEffort, type Effort } from "./performance-client";

const WORDS: Record<GrowthPeriod, string> = {
  "1": "No calls yet today",
  "7": "No calls in the last 7 days",
  month: "No calls yet this month",
};

export function GrowthQuiet({
  period,
  day = null,
  children,
}: {
  period: GrowthPeriod;
  /** The chosen past day, or null for today. */
  day?: string | null;
  /** The page's own picture of a day, drawn here for yesterday. */
  children: (yesterday: Effort, day: string) => ReactNode;
}) {
  const today = period === "1" && !day;
  const last = shiftDay(indiaToday(), -1);
  const [before, setBefore] = useState<Effort | null | "wait">("wait");
  useEffect(() => {
    if (!today) return;
    const controller = new AbortController();
    readEffort(1, controller.signal, false, last).then(setBefore, () => {
      // The line stands without yesterday.
      if (!controller.signal.aborted) setBefore(null);
    });
    return () => controller.abort();
  }, [today, last]);
  return (
    <section className={styles.quiet} aria-label="From calls to meetings">
      <div className={styles.line}>
        <span className={styles.icon} aria-hidden="true">
          <Phone size={20} strokeWidth={2.2} />
        </span>
        <b>{day ? "No calls that day" : WORDS[period]}</b>
        {day ? null : (
          <Link
            data-sx-feature="growth_quiet_who_to_call"
            href={leadsHref("inbound", { view: "to_call" })}
            onClick={() => tick()}
          >
            Who to call
          </Link>
        )}
      </div>
      {!today || before === null ? null : before === "wait" ? (
        <div className={styles.room} aria-hidden="true" />
      ) : both(before, "attempted") > 0 ? (
        <div className={styles.before}>
          <h3>Yesterday</h3>
          {children(before, last)}
        </div>
      ) : null}
    </section>
  );
}
