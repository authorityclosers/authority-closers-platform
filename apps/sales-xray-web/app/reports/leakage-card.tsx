"use client";

/**
 * Revenue leakage, first on Results for those who see the team: its one number
 * in the page's own words, so a tap opens what was just read. Without amounts
 * yet it counts the leads that need someone now, as the page does; while it is
 * read its line keeps its room, and one that did not come says the name only.
 */
import { useEffect, useRef } from "react";
import { ChevronRight } from "lucide-react";
import Link from "next/link";

import { money, NO_FILTERS, useLeakage } from "../leakage/leakage-client";
import type { LeakageReport } from "../leakage/leakage-types";
import { LEAKAGE_HREF, LeakyPipe } from "../leakage/leaky-pipe";
import { overWords } from "../leakage/reason-words";
import { whenWords } from "../ui/from-before";
import { Skeleton } from "../ui/kit";
import styles from "./reports.module.css";

const WHOLE = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });

/** The page's own number and words; null: there is nothing to count yet. */
export function leakageLine(
  report: Pick<LeakageReport, "headline" | "period">,
): { figure: string; words: string } | null {
  const { headline, period } = report;
  if (headline.state === "empty") return null;
  if (headline.state === "money" && headline.amount !== null)
    return { figure: money(headline.amount), words: overWords(period) };
  if (headline.need_now > 0)
    return {
      figure: WHOLE.format(headline.need_now),
      words:
        headline.need_now === 1
          ? "lead needs someone now"
          : "leads need someone now",
    };
  return null;
}

/** `line`: undefined while it is read, null without a figure. */
export function LeakageRow({
  line,
  before = null,
}: {
  line: ReturnType<typeof leakageLine> | undefined;
  /** From when the number is, once its new read failed. */
  before?: number | null;
}) {
  return (
    <div className={styles.rows}>
      <Link
        data-sx-feature="reports_hub_link_open"
        className={styles.row}
        href={LEAKAGE_HREF}
        data-tone="teal"
        data-first=""
      >
        <span className={styles.icon} aria-hidden="true">
          <LeakyPipe size={22} />
        </span>
        <strong>Revenue leakage</strong>
        {line === undefined ? (
          <span className={styles.figures}>
            <Skeleton width={150} height={16} />
          </span>
        ) : line ? (
          <span className={styles.figures}>
            <b>{line.figure}</b> {line.words}
            {before === null ? null : <small>From {whenWords(before)}</small>}
          </span>
        ) : null}
        <ChevronRight size={16} aria-hidden="true" />
      </Link>
    </div>
  );
}

export type LeakageBefore = { again: () => void; busy: boolean } | null;

export function LeakageCard({
  onBefore,
}: {
  /** The number stands from before: how the page reads it again. */
  onBefore?: (before: LeakageBefore) => void;
}) {
  const { report, failed, before, busy, again } = useLeakage(NO_FILTERS);
  const older = before !== null;
  const latest = useRef(again);
  useEffect(() => {
    latest.current = again;
  });
  useEffect(() => {
    if (!older || !onBefore) return;
    onBefore({ again: () => latest.current(), busy });
    return () => onBefore(null);
  }, [older, busy, onBefore]);
  return (
    <LeakageRow
      line={report ? leakageLine(report) : failed ? null : undefined}
      before={before}
    />
  );
}
