"use client";

/**
 * The leads that came in during one month and the stage each is at now, the
 * ones nearest a sale first: what became of October's leads. It holds imported
 * leads too, whose own stage dates nobody knows. Every row opens its leads.
 */
import Link from "next/link";
import { useEffect, useState, type CSSProperties } from "react";

import { indiaToday } from "../dashboard/home-day";
import { leadsHref } from "../dashboard/seller-home";
import { readJourney, type StageView } from "../leads/journey/journey-client";
import { deskRequest, type LeadPage } from "../leads/leads-client";
import { aheadFirst } from "../leads/stages-first";
import { SlideText } from "../report-library/call-parts";
import { tick } from "../ui/haptics";
import { look } from "../ui/one/one";
import styles from "./growth-month-leads.module.css";
import { isPastMonth, lastDay, monthName } from "./growth-months";

type Read = {
  key: string;
  total: number;
  counts: Record<string, number>;
  stages: StageView[];
  old: number;
};

async function readMonth(
  key: string,
  asked: string,
  signal: AbortSignal,
): Promise<Read> {
  const read = (more: string) =>
    deskRequest<LeadPage>(`/leads?${asked}${more}`, { signal });
  const [page, old, journey] = await Promise.all([
    read("&view=all"),
    // Old leads brought in as history are in no other list.
    read("&created=history"),
    readJourney(),
  ]);
  return {
    key,
    total: page.total,
    counts: page.step_counts ?? {},
    stages: journey.stages,
    old: old.total,
  };
}

export function MonthLeads({
  month,
  team,
}: {
  /** "2026-10". */
  month: string;
  team: boolean;
}) {
  const [last, setRead] = useState<Read | "failed" | null>(null);
  const from = `${month}-01`;
  const until = isPastMonth(month) ? lastDay(month) : indiaToday();
  const asked = `scope=${team ? "team" : "mine"}&since=${from}&until=${until}`;
  useEffect(() => {
    const controller = new AbortController();
    readMonth(asked, asked, controller.signal).then(setRead, () => {
      if (!controller.signal.aborted) setRead("failed");
    });
    return () => controller.abort();
  }, [asked]);
  if (last === "failed") return null;
  const read = last?.key === asked ? last : null;
  if (read && !read.total && !read.old) return null;
  const range = { since: from, until };
  const rows = read
    ? [
        ...aheadFirst(read.stages)
          .filter((stage) => read.counts[stage.key])
          .map((stage) => ({
            key: stage.key,
            label: stage.label,
            count: read.counts[stage.key]!,
            href: leadsHref("all", {
              tab: "all",
              view: "all",
              step: stage.key,
              ...range,
            }),
          })),
        ...(read.old
          ? [
              {
                key: "old",
                label: "Old leads",
                count: read.old,
                href: leadsHref("all", {
                  tab: "all",
                  view: "all",
                  created: "history",
                  ...range,
                }),
              },
            ]
          : []),
      ]
    : [];
  const most = Math.max(1, ...rows.map((row) => row.count));
  return (
    <section
      className={`${styles.came} ${look.plate}`}
      aria-labelledby="growth-came"
      aria-busy={read ? undefined : true}
    >
      <h2 id="growth-came">Leads from {monthName(month)}</h2>
      <p>Where they stand today</p>
      {read ? (
        <ul>
          {rows.map((row, index) => (
            <li key={row.key} style={{ "--in": index } as CSSProperties}>
              <Link
                data-sx-feature="growth_month_leads_stage"
                href={row.href}
                onClick={() => tick()}
                style={{ "--part": row.count / most } as CSSProperties}
              >
                <span>
                  <SlideText>{row.label}</SlideText>
                </span>
                <b>{row.count.toLocaleString("en-IN")}</b>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <div className={styles.room} aria-hidden="true" />
      )}
    </section>
  );
}
