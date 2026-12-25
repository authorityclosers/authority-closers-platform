// Classic computer Home, frozen as v1.122.0 shipped it (b651c72). Shown only at
// 900 px and wider on the Classic layout; phones and New use ../ (sx-uiux gate rule:
// existing desktop stays unchanged; new desktop work goes behind New). 12 Dec 2026.
"use client";

import {
  ChevronRight,
  Clock3,
  CreditCard,
  FileText,
  UsersRound,
} from "lucide-react";
import Link from "next/link";

import type { LibrarySubmission } from "../../../acquisition-client";
import { storyPath } from "../../../analysis-routes";
import { displayName } from "../../../display-name";
import { readAvailability } from "../../../leads/leave-client";
import { firstName } from "../../../leads/leads-client";
import { readReceiptActivity } from "../../../organisation/organisation-api";
import type { Effort } from "../../../performance/performance-client";
import {
  minutesLeft,
  readAllowance,
  readCallActivity,
  readCallSummary,
  readRecentCalls,
  type ActivityDay,
} from "../../dashboard-data";
import { noonOf } from "../../home-day";
import { useHomeRead } from "../home-load";
import styles from "./team-home.module.css";

const READY = "/analysis/calls?tab=ready";
const colours = ["mint", "amber", "blue", "mint"];
const shortDate = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  timeZone: "Asia/Kolkata",
});
const shortTime = new Intl.DateTimeFormat("en-IN", {
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
  timeZone: "Asia/Kolkata",
});
const reportName = (call: LibrarySubmission) =>
  call.label?.displayName ?? call.lead?.name ?? "Call report";

const duration = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

const reportUrl = (call: LibrarySubmission) => storyPath(call.id);

export function useReadyReports(team: boolean) {
  const scope = team ? "team" : "mine";
  const { value: summary } = useHomeRead(
    `calm-home:report-count:${scope}`,
    readCallSummary,
  );
  const { value: calls, failed } = useHomeRead(
    `calm-home:reports:${scope}`,
    // The server adds team owners only when the signed-in role can see them.
    (signal) => readRecentCalls(signal, 12, true),
  );
  return {
    calls,
    count: summary?.completed ?? null,
    failed,
  };
}

export function ReportRows({
  reports,
}: {
  reports: ReturnType<typeof useReadyReports>;
}) {
  if (!reports.calls)
    return (
      <p className={styles.reportEmpty}>
        {reports.failed
          ? "The call reports couldn’t load."
          : "Loading call reports…"}
      </p>
    );
  const ready = reports.calls.filter((call) => call.hasReport).slice(0, 6);
  if (ready.length === 0)
    return (
      <p className={styles.reportEmpty}>
        {reports.count
          ? "See all ready reports in Calls."
          : "No call reports are ready yet."}
      </p>
    );
  return (
    <ul className={styles.reportRows}>
      {ready.map((call) => {
        const description = call.summary?.fixFirst ?? call.summary?.assessment;
        return (
          <li key={call.id}>
            <Link
              data-sx-feature="home_team_details_link_open"
              href={reportUrl(call)}
            >
              <span className={styles.reportGlyph}>
                <FileText size={17} aria-hidden="true" />
              </span>
              <span className={styles.reportTitle}>
                <b>{displayName(reportName(call))}</b>
                <small>
                  {call.owner ? `${displayName(call.owner.name)} · ` : ""}
                  {duration(call.durationSeconds)} ·{" "}
                  {shortTime.format(new Date(call.createdAt)).toUpperCase()}
                </small>
              </span>
              {description && (
                <span className={styles.reportMoment} title={description}>
                  {description}
                </span>
              )}
              <ChevronRight size={16} aria-hidden="true" />
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

export function TeamToday({
  effort,
  now,
}: {
  effort: Effort | null;
  now: number;
}) {
  const { value: roles } = useHomeRead(
    "calm-home:availability",
    readAvailability,
  );
  if (!effort || !roles) return null;
  const leave = new Map(
    roles.people
      .filter((person) => person.state === "on_leave")
      .map((person) => [person.person_id, person]),
  );
  const working = effort.sellers.filter(
    (person) => person.first_call_at && !leave.has(person.person_id),
  );
  const latest = working
    .filter((person) => person.last_call_at)
    .sort(
      (a, b) =>
        Date.parse(b.last_call_at ?? "") - Date.parse(a.last_call_at ?? ""),
    )[0];
  const away = roles.people.find((person) => person.state === "on_leave");
  const summary = [
    latest?.last_call_at
      ? `${firstName(displayName(latest.name))} called`
      : null,
    away ? `${firstName(displayName(away.name))} on leave` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const seconds = effort.inbound.talk_seconds + effort.cold.talk_seconds;
  return (
    <details className={styles.teamToday}>
      <summary data-sx-feature="home_team_details_team_today">
        <span className={styles.todayLabel}>Team today</span>
        <span className={styles.roster}>
          {working.slice(0, 4).map((person, index) => (
            <span
              key={person.person_id}
              className={styles.avatar}
              data-tone={colours[index]}
              aria-hidden="true"
            >
              {displayName(person.name)
                .split(/\s+/)
                .slice(0, 2)
                .map((part) => part[0])
                .join("")
                .toUpperCase()}
            </span>
          ))}
          <b>{working.length ? `${working.length} started` : "No calls yet"}</b>
        </span>
        {summary && <small>{summary}</small>}
      </summary>
      <ul>
        {effort.sellers.map((person) => {
          const since = person.last_call_at
            ? Math.max(
                0,
                Math.floor((now - Date.parse(person.last_call_at)) / 60_000),
              )
            : null;
          return (
            <li key={person.person_id}>
              <span>{displayName(person.name)}</span>
              <small>
                {leave.has(person.person_id)
                  ? "On leave"
                  : since === null
                    ? "Not started"
                    : since === 0
                      ? "Called just now"
                      : `Called ${since} min ago`}
              </small>
            </li>
          );
        })}
        {Array.from(leave.values())
          .filter(
            (person) =>
              !effort.sellers.some(
                (seller) => seller.person_id === person.person_id,
              ),
          )
          .map((person) => (
            <li key={person.person_id}>
              <span>{displayName(person.name)}</span>
              <small>On leave</small>
            </li>
          ))}
      </ul>
      <Link data-sx-feature="home_team_details_time_on_calls" href="/growth">
        <UsersRound size={14} aria-hidden="true" /> Time on calls
        {seconds > 0 ? ` · ${Math.floor(seconds / 60)} min` : ""}
      </Link>
    </details>
  );
}

export function PlanMinutes() {
  const { value } = useHomeRead("calm-home:minutes", readAllowance);
  return (
    <Link
      data-sx-feature="home_team_details_plan_open"
      className={styles.planMinutes}
      href="/settings/plan"
    >
      <CreditCard size={15} aria-hidden="true" />
      <span>
        {value && (
          <>
            {minutesLeft(value).value}
            {!value.unlimited && " left"} ·{" "}
          </>
        )}
        Plan &amp; minutes
      </span>
      <ChevronRight size={14} aria-hidden="true" />
    </Link>
  );
}

export function RecentReports({
  calls,
}: {
  calls: readonly LibrarySubmission[] | null;
}) {
  if (!calls?.length) return null;
  const recent = calls.slice(0, 3);
  return (
    <details className={styles.recents}>
      <summary data-sx-feature="home_team_details_recents">
        <Clock3 size={15} aria-hidden="true" /> Recents{" "}
        <span>{recent.length}</span>
        <ChevronRight size={14} aria-hidden="true" />
      </summary>
      <ul aria-label="Recent call reports">
        {recent.map((call) => (
          <li key={call.id}>
            <Link
              data-sx-feature="home_team_details_link_open"
              href={reportUrl(call)}
            >
              {displayName(reportName(call))}
            </Link>
          </li>
        ))}
      </ul>
    </details>
  );
}

export function CallActivityCard({ team }: { team: boolean }) {
  const { value } = useHomeRead<{ days: readonly ActivityDay[] } | null>(
    team ? "calm-home:team-call-activity" : "calm-home:own-call-activity",
    team ? readReceiptActivity : readCallActivity,
  );
  const days = value?.days.slice(-14) ?? [];
  const count = days.reduce((total, day) => total + day.analysed, 0);
  const max = Math.max(1, ...days.map((day) => day.analysed));
  const points = days
    .map((day, index) => {
      const x = (index * 320) / Math.max(1, days.length - 1);
      return `${x},${99 - (88 * day.analysed) / max}`;
    })
    .join(" ");
  const last = days.at(-1);
  return (
    <section
      className={styles.trend}
      aria-label={team ? "Team call activity" : "Your call activity"}
    >
      <header>
        <h2>{team ? "Team call activity" : "Your call activity"}</h2>
        <Link
          data-sx-feature="home_team_details_team_call_trends"
          href={team ? "/growth" : READY}
          aria-label={team ? "Team call trends" : "Call reports"}
        >
          {team ? (
            <span>
              <span className={styles.trendLinkWide}>Team call trends</span>
              <span className={styles.trendLinkNarrow}>Call trends</span>
            </span>
          ) : (
            "Call reports"
          )}
          <ChevronRight size={14} aria-hidden="true" />
        </Link>
      </header>
      <div>
        <strong>{value ? count : "—"}</strong> <small>reports analysed</small>
      </div>
      {days.length > 1 && last ? (
        <>
          <svg
            viewBox="0 0 324 104"
            preserveAspectRatio="none"
            role="img"
            aria-label={`Daily report counts. Latest: ${last.analysed}.`}
          >
            <path d="M0 99h320M0 55h320" className={styles.trendGuide} />
            <polygon
              points={`0,99 ${points} 320,99`}
              className={styles.trendFill}
            />
            <polyline points={points} className={styles.trendLine} />
            <circle
              cx="320"
              cy={99 - (88 * last.analysed) / max}
              r="3"
              className={styles.trendPoint}
            />
          </svg>
          <footer>
            <span>{shortDate.format(noonOf(days[0].date))}</span>
            <span>Last 14 days</span>
            <span>{shortDate.format(noonOf(last.date))}</span>
          </footer>
        </>
      ) : (
        <p>Report activity appears here as calls are analysed.</p>
      )}
    </section>
  );
}
