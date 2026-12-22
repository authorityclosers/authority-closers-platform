"use client";

import { useEffect, useState } from "react";

import { FigureCard, share, type More } from "../dashboard/metric-pager";
import { OutcomeTiles, TILE_SETS } from "../dashboard/outcome-tiles";
import { SideDuel } from "../dashboard/side-duel";
import {
  readPerformance,
  type Performance,
  type Period as TilesPeriod,
} from "../leads/leads-client";
import type { Effort } from "./performance-client";
import styles from "./growth-more.module.css";

/**
 * What moved from Home to Growth (owner, live bench, 11 Dec 2026: Home is
 * what to do now; Growth is how it's going): how far the calls reached,
 * Inbound against Cold, and how sales are going over the period.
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
  const when = label === "Today" ? "today" : `in ${label.toLowerCase()}`;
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

/** Inbound and Cold head to head, for the period shown. */
export function GrowthSides({
  effort,
  label,
}: {
  effort: Effort;
  label: string;
}) {
  return (
    <section className={styles.block} aria-labelledby="sides-title">
      <h2 id="sides-title">Inbound and Cold</h2>
      <p className={styles.note}>{label} · Both lead types</p>
      <SideDuel effort={effort} />
    </section>
  );
}

/** How sales are going, for Growth's period; its own switch stays hidden. */
export function GrowthOutcomes({
  days,
  waves = false,
}: {
  days: TilesPeriod;
  /** The phone's look. */
  waves?: boolean;
}) {
  const [read, setRead] = useState<{
    days: TilesPeriod;
    value: Performance | null;
    failed: boolean;
  } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    readPerformance(days, controller.signal).then(
      (value) => setRead({ days, value, failed: false }),
      (reason: unknown) => {
        if (reason instanceof DOMException && reason.name === "AbortError")
          return;
        // Numbers already shown stay when reading them again fails.
        setRead((now) =>
          now?.days === days && now.value
            ? now
            : { days, value: null, failed: true },
        );
      },
    );
    return () => controller.abort();
  }, [days]);
  // One day has no shape of its own: its tiles stand on the last 7 days.
  const [week, setWeek] = useState<Performance | null>(null);
  const oneDay = waves && days === 1;
  useEffect(() => {
    if (!oneDay) return;
    const controller = new AbortController();
    readPerformance(7, controller.signal).then(setWeek, () => undefined);
    return () => controller.abort();
  }, [oneDay]);
  const current = read?.days === days ? read : null;
  return (
    <section className={styles.block} aria-labelledby="outcomes-title">
      <h2 id="outcomes-title">How sales are going</h2>
      <OutcomeTiles
        period={days}
        performance={current?.value ?? null}
        failed={current?.failed ?? false}
        tiles={TILE_SETS.outcomes}
        layout={waves ? "waves" : "grid"}
        shape={oneDay ? (week?.daily ?? []) : undefined}
      />
    </section>
  );
}
