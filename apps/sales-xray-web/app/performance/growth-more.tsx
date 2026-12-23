"use client";

import { useEffect, useState } from "react";

import { shiftDay } from "../dashboard/home-day";
import { FigureCard, share, type More } from "../dashboard/metric-pager";
import { OutcomeTiles, TILE_SETS } from "../dashboard/outcome-tiles";
import { leadsHref } from "../dashboard/seller-home";
import {
  readPerformance,
  type Performance,
  type Period as TilesPeriod,
} from "../leads/leads-client";
import { isPastMonth, monthName, movedHref } from "./growth-months";
import type { Effort } from "./performance-client";
import styles from "./growth-more.module.css";

/**
 * What moved from Home to Growth (owner, live bench, 11 Dec 2026: Home is
 * what to do now; Growth is how it's going): how far the calls reached and how
 * sales are going over the period.
 */

const count = (value: number) => value.toLocaleString("en-IN");

/** How far the calls reached, both lead types together. */
export function GrowthReach({
  effort,
  label,
}: {
  effort: Effort;
  /** The period shown: "Today", "7 days", "Month". */
  label: string;
}) {
  const when =
    label === "Today"
      ? "today"
      : `in ${/^(7 days|Month)$/.test(label) ? label.toLowerCase() : label}`;
  const meanings = {
    interested: `Of the leads called ${when}`,
    reached: `Unique leads spoken to ${when}`,
    meetings: `Meetings given ${when}`,
    coverage: "Cold leads called at least once",
  };
  const { inbound, cold } = effort;
  const attempted = inbound.leads_attempted + cold.leads_attempted;
  const figures: More[] = [
    {
      key: "interested",
      label: "Open → Interested",
      value: share(
        inbound.worked_interested + cold.worked_interested,
        attempted,
      ),
      help: "Of the leads called, the share moved to Interested or Won",
    },
    {
      key: "reached",
      label: "Leads reached",
      value: count(inbound.reached + cold.reached),
      help: "Different leads spoken to",
    },
    {
      key: "meetings",
      label: "Meetings",
      value: count(inbound.meetings + cold.meetings),
      help: "Leads given a meeting",
    },
    {
      key: "coverage",
      label: "Cold coverage",
      value: share(cold.leads_attempted, cold.eligible),
      help: "Of the Cold leads open or called, the share called at least once",
    },
  ];
  return (
    <section className={styles.block} aria-labelledby="reach-title">
      <h2 id="reach-title">Reach</h2>
      <FigureCard figures={figures} meanings={meanings} />
    </section>
  );
}

/** "October" beside "September"; this month beside as many days of the last. */
function monthWords(month: string) {
  const before = monthName(shiftDay(`${month}-01`, -1).slice(0, 7));
  return isPastMonth(month)
    ? { window: monthName(month), before }
    : {
        window: `${monthName(month)} so far`,
        before: `the same days of ${before}`,
      };
}

/** How sales are going, for Growth's period; its own switch stays hidden. */
export function GrowthOutcomes({
  days,
  of = null,
  waves = false,
}: {
  days: TilesPeriod;
  /** One month, this one so far ("2026-10"): beside as many days of the month
   *  before. */
  of?: string | null;
  /** The phone's look. */
  waves?: boolean;
}) {
  const [read, setRead] = useState<{
    key: string;
    value: Performance | null;
    failed: boolean;
  } | null>(null);
  const key = of ?? String(days);
  useEffect(() => {
    const controller = new AbortController();
    readPerformance(days, controller.signal, of).then(
      (value) => setRead({ key, value, failed: false }),
      (reason: unknown) => {
        if (reason instanceof DOMException && reason.name === "AbortError")
          return;
        // Numbers already shown stay when reading them again fails.
        setRead((now) =>
          now?.key === key && now.value
            ? now
            : { key, value: null, failed: true },
        );
      },
    );
    return () => controller.abort();
  }, [days, of, key]);
  // One day has no shape of its own: its tiles stand on the last 7 days.
  const [week, setWeek] = useState<Performance | null>(null);
  const oneDay = waves && days === 1;
  useEffect(() => {
    if (!oneDay) return;
    const controller = new AbortController();
    readPerformance(7, controller.signal).then(setWeek, () => undefined);
    return () => controller.abort();
  }, [oneDay]);
  const current = read?.key === key ? read : null;
  const value = current?.value;
  const span = value?.start ? { from: value.start, to: value.end } : null;
  return (
    <section className={styles.block} aria-labelledby="outcomes-title">
      <h2 id="outcomes-title">How sales are going</h2>
      <OutcomeTiles
        period={days}
        performance={current?.value ?? null}
        failed={current?.failed ?? false}
        tiles={TILE_SETS.outcomes}
        layout={waves ? "waves" : "grid"}
        words={of ? monthWords(of) : undefined}
        links={
          span
            ? {
                won: movedHref(span, "won"),
                interested: movedHref(span, "interested"),
                new_leads: leadsHref("inbound", {
                  tab: "all",
                  view: "all",
                  since: span.from,
                  until: span.to,
                }),
              }
            : undefined
        }
        shape={oneDay ? (week?.daily ?? []) : undefined}
      />
    </section>
  );
}
