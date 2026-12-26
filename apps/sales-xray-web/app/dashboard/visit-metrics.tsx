"use client";

import { useState } from "react";
import { deskRequest } from "../leads/leads-client";
import { retryHome, useHomeRead, useHomeReading } from "./home-load";
import styles from "./visit-metrics.module.css";

export type VisitMetrics = {
  period: string;
  new_leads: number;
  visits_done: number;
  bookings: number;
};
export function VisitNumbers({ value }: { value: VisitMetrics | null }) {
  return (
    <dl className={styles.numbers} aria-busy={!value || undefined}>
      {(
        [
          ["New leads", value?.new_leads],
          ["Site visits done", value?.visits_done],
          ["Bookings", value?.bookings],
        ] as const
      ).map(([label, count]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>
            {count === undefined ? (
              <span className={styles.skeleton} aria-label="Loading" />
            ) : (
              count
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}
export function VisitMetricsCard({ scope }: { scope: "mine" | "team" }) {
  const [period, setPeriod] = useState("this_month");
  const { value, failed } = useHomeRead<VisitMetrics>(
    `visits:${scope}:${period}`,
    (signal) =>
      deskRequest(`/reports/visits?period=${period}&scope=${scope}`, {
        signal,
      }),
  );
  const reading = useHomeReading(`visits:${scope}`);
  return (
    <section className={styles.card} aria-label="Visits and bookings">
      <div className={styles.head}>
        <h2>Visits and bookings</h2>
        <select
          data-sx-feature="home_visit_metrics_visit_reporting_period"
          aria-label="Visit reporting period"
          value={period}
          onChange={(event) => setPeriod(event.target.value)}
        >
          <option value="this_month" data-sx-value="this_month">
            This month
          </option>
          <option value="last_month" data-sx-value="last_month">
            Last month
          </option>
          <option value="7" data-sx-value="days_7">
            7 days
          </option>
          <option value="30" data-sx-value="days_30">
            30 days
          </option>
        </select>
      </div>
      {failed && !value ? (
        <p className={styles.unread} role="alert">
          These numbers didn&apos;t load.{" "}
          <button
            data-sx-feature="ui_didnt_load_try_again"
            type="button"
            disabled={reading}
            onClick={retryHome}
          >
            {reading ? "Trying…" : "Try again"}
          </button>
        </p>
      ) : (
        <VisitNumbers value={value} />
      )}
      <p>
        Bookings count leads marked Won. Site visits count completed in-person
        meetings.
      </p>
    </section>
  );
}
