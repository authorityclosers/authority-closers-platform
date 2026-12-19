"use client";

/**
 * Calls by seller by day: for a date range, each seller's calls, connected
 * calls, talk time and missed calls, counted the way My day counts them. Up to
 * two weeks show a column per day; any range up to 92 days downloads as a CSV
 * with one row per seller per day.
 */

import { Download } from "lucide-react";
import { useEffect, useState } from "react";

import { csvRows } from "../csv-export";
import { dismissNotice, notify } from "../notice-center";
import {
  readReport,
  reportReadMessage,
  reportStatus,
} from "../reports/report-read";
import { Button, Field, Panel, Skeleton } from "../ui/kit";
import {
  LeadsError,
  minutesLabel,
  readCallReport,
  type CallReport,
} from "./leads-client";
import styles from "./leads.module.css";
import layout from "./calls-report.module.css";

const DAY_COLUMNS = 14;
const IDLE_NAMES = 6;

/** Sellers with any call in the range first; the rest are named on one line. */
export function splitIdle(report: CallReport): {
  active: CallReport["sellers"];
  idle: CallReport["sellers"];
} {
  const busy = (seller: CallReport["sellers"][number]) =>
    seller.calls > 0 ||
    seller.missed > 0 ||
    seller.talk_seconds > 0 ||
    (seller.mistakes ?? 0) > 0;
  return {
    active: report.sellers.filter(busy),
    idle: report.sellers.filter((seller) => !busy(seller)),
  };
}

/** "Mira A, Nikhil S and 40 more" */
export function idleLine(names: string[]): string {
  const shown = names.slice(0, IDLE_NAMES).join(", ");
  return names.length > IDLE_NAMES
    ? `${shown} and ${names.length - IDLE_NAMES} more`
    : shown;
}

/** YYYY-MM-DD in the viewer's own calendar. */
export function dayValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function dayLabel(day: string): string {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(year, month - 1, date).toLocaleDateString(undefined, {
    weekday: "short",
    day: "numeric",
  });
}

/** One row per seller per day, for a spreadsheet. */
export function callsCsv(report: CallReport): string {
  const rows: (string | number)[][] = [
    [
      "Seller",
      "Date",
      "Calls",
      "Connected",
      "Talk minutes",
      "Missed calls",
      "Called by mistake",
    ],
  ];
  for (const seller of report.sellers)
    for (const day of seller.days)
      rows.push([
        seller.name,
        day.day,
        day.calls,
        day.connected,
        Math.round(day.talk_seconds / 60),
        day.missed,
        day.mistakes ?? 0,
      ]);
  return `${csvRows(rows)}\n`;
}

function download(report: CallReport) {
  const blob = new Blob([callsCsv(report)], { type: "text/csv" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `calls-by-seller-${report.start}-to-${report.end}.csv`;
  link.click();
  URL.revokeObjectURL(link.href);
}

export function CallsReport({
  read = readCallReport,
}: { read?: typeof readCallReport } = {}) {
  const [end, setEnd] = useState(() => dayValue(new Date()));
  const [start, setStart] = useState(() => {
    const week = new Date();
    week.setDate(week.getDate() - 6);
    return dayValue(week);
  });
  const [loaded, setLoaded] = useState<{
    start: string;
    end: string;
    version: number;
    report?: CallReport;
    error?: string;
  } | null>(null);
  const [version, setVersion] = useState(0);
  const [loadingRows, setLoadingRows] = useState(1);
  // Bind the answer to the inputs before effects run: old rows and CSV never
  // appear under a newly selected date range, even for a single render.
  const current =
    loaded?.start === start && loaded.end === end && loaded.version === version
      ? loaded
      : null;
  const report = current?.report;
  const error = current?.error;

  useEffect(() => {
    const controller = new AbortController();
    dismissNotice("calls-report-read");
    readReport((signal) => read(start, end, signal), controller.signal)
      .then((next) => {
        if (controller.signal.aborted) return;
        const sellers = Array.isArray(next?.sellers) ? next.sellers : [];
        setLoadingRows(
          Math.max(1, splitIdle({ ...next, sellers }).active.length),
        );
        setLoaded({
          start,
          end,
          version,
          report: {
            ...next,
            sellers: Array.isArray(next?.sellers)
              ? next.sellers.map((seller) => ({
                  ...seller,
                  days: Array.isArray(seller.days) ? seller.days : [],
                }))
              : [],
          },
        });
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        const message =
          reportStatus(reason) === 401 || reportStatus(reason) === 403
            ? reportReadMessage(reason)
            : reason instanceof LeadsError && reason.status === 422
              ? reason.message
              : reportReadMessage(reason);
        setLoaded({ start, end, version, error: message });
        notify({
          id: "calls-report-read",
          tone: "error",
          title: "Calls report didn't load",
          pillAction: true,
          message,
          action:
            reportStatus(reason) === 401
              ? {
                  label: "Sign in",
                  href: `/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`,
                  run: () => undefined,
                  icon: "open",
                }
              : {
                  label: "Try again",
                  run: () => setVersion((value) => value + 1),
                },
        });
      });
    return () => {
      controller.abort();
      dismissNotice("calls-report-read");
    };
  }, [start, end, version, read]);

  const days = report?.sellers[0]?.days.map((day) => day.day) ?? [];
  const perDay = days.length <= DAY_COLUMNS;
  const { active, idle } = report
    ? splitIdle(report)
    : { active: [], idle: [] };

  return (
    <Panel
      title="Calls by seller"
      sub="by day"
      tools={
        <Button
          variant="ghost"
          disabled={!report}
          onClick={() => report && download(report)}
        >
          <Download size={14} aria-hidden="true" />
          CSV
        </Button>
      }
    >
      <div className={`${styles.form} ${styles.reportForm}`}>
        <div className={layout.range}>
          <Field label="From">
            <input
              type="date"
              value={start}
              max={end}
              onChange={(event) => {
                setStart(event.target.value);
                setVersion((value) => value + 1);
              }}
            />
          </Field>
          <Field label="To">
            <input
              type="date"
              value={end}
              min={start}
              onChange={(event) => {
                setEnd(event.target.value);
                setVersion((value) => value + 1);
              }}
            />
          </Field>
        </div>
        <div className={layout.results} aria-busy={!report && !error}>
          {error ? (
            <p className={styles.hint} role="status">
              {error}
            </p>
          ) : !report ? (
            <>
              <ul
                className={layout.sellers}
                aria-label="Loading calls by seller"
              >
                {Array.from({ length: loadingRows }, (_, index) => (
                  <li key={index} className={layout.seller} aria-hidden="true">
                    <strong>
                      <Skeleton width="45%" height={14} />
                    </strong>
                    <span>
                      <Skeleton width="90%" height={12} />
                    </span>
                  </li>
                ))}
              </ul>
              <div className={layout.desktop}>
                <Skeleton height={140} />
              </div>
            </>
          ) : !active.length ? (
            <p className={styles.hint}>No calls in these days.</p>
          ) : (
            <>
              <ul
                className={layout.sellers}
                aria-label="Calls by seller totals"
              >
                {active.map((seller) => (
                  <li key={seller.person_id} className={layout.seller}>
                    <strong>{seller.name}</strong>
                    <span>
                      {seller.calls} calls · {seller.connected} connected ·{" "}
                      {minutesLabel(seller.talk_seconds)} · {seller.missed}{" "}
                      missed
                      {seller.mistakes
                        ? ` · ${seller.mistakes} by mistake`
                        : null}
                    </span>
                  </li>
                ))}
              </ul>
              <div className={`${styles.tableWrap} ${layout.desktop}`}>
                <table className={styles.table} aria-label="Calls by seller">
                  <thead>
                    <tr>
                      <th>Seller</th>
                      {perDay
                        ? days.map((day) => (
                            <th key={day} data-num>
                              {dayLabel(day)}
                            </th>
                          ))
                        : null}
                      <th data-num>Calls</th>
                      <th data-num>Connected</th>
                      <th data-num>Talk</th>
                      <th data-num>Missed</th>
                      <th data-num>By mistake</th>
                    </tr>
                  </thead>
                  <tbody>
                    {active.map((seller) => (
                      <tr key={seller.person_id}>
                        <th scope="row">{seller.name}</th>
                        {perDay
                          ? seller.days.map((day) => (
                              <td
                                key={day.day}
                                data-num
                                title={`${day.connected} connected`}
                              >
                                {day.calls || "–"}
                              </td>
                            ))
                          : null}
                        <td data-num>{seller.calls}</td>
                        <td data-num>{seller.connected}</td>
                        <td data-num>
                          {seller.talk_seconds
                            ? minutesLabel(seller.talk_seconds)
                            : "–"}
                        </td>
                        <td data-num>{seller.missed || "–"}</td>
                        <td data-num>{seller.mistakes || "–"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
          {report && idle.length ? (
            <p className={styles.hint}>
              No calls: {idleLine(idle.map((seller) => seller.name))}.
            </p>
          ) : null}
          {report && active.length && !perDay ? (
            <p className={styles.hint}>
              Over two weeks, the CSV has each day; the table shows the totals.
            </p>
          ) : null}
        </div>
      </div>
    </Panel>
  );
}
