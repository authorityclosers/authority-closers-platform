"use client";

/**
 * One salesperson in the revenue leakage report: up to five plain sentences,
 * each with its amount and the leads behind it. Only what happened while they
 * had the lead; a lead nobody had is nobody's.
 */
import { ChevronRight, CircleCheck } from "lucide-react";
import Link from "next/link";

import { displayName } from "../display-name";
import { SlideText } from "../report-library/call-parts";
import { tick } from "../ui/haptics";
import { Avatar, PageHeader, Skeleton } from "../ui/kit";
import { leakageHref, money, type LeakageFilterValues } from "./leakage-client";
import styles from "./leakage-person.module.css";
import { LeakIcon } from "./leakage-pipe-icons";
import type { LeakageReport } from "./leakage-types";
import {
  count,
  dateOf,
  leadsWord,
  overWords,
  personSentence,
  workDayMinutes,
} from "./reason-words";

const MOST = 5;

/** What the page is called in the bar. */
export function personTitle(person: string, report: LeakageReport | null) {
  const found = report?.filters.people.find(
    (item) => item.person_id === person,
  );
  return found ? displayName(found.name) : "Salesperson";
}

export function PersonPage({
  person,
  report,
  filters,
}: {
  /** Their person_id. */
  person: string;
  report: LeakageReport;
  filters: LeakageFilterValues;
}) {
  const who = report.filters.people.find((item) => item.person_id === person);
  const theirs = report.people.find((item) => item.person_id === person);
  const name = who ? displayName(who.name) : "Salesperson";
  const workDay = workDayMinutes(report.basis.hours);
  const lines = (theirs?.reasons ?? [])
    .map((line) => ({
      ...line,
      said: personSentence(
        line,
        report.reasons.find((reason) => reason.key === line.key)?.target ??
          null,
        workDay,
      ),
    }))
    .filter((line) => line.said && line.leads > 0)
    .slice(0, MOST);
  const amount = theirs?.amount ?? null;
  const had = theirs?.had ?? 0;
  const some = theirs?.leads ?? 0;
  return (
    <div className={styles.page} data-leak-person={person}>
      <div className={styles.name}>
        <PageHeader
          title={personTitle(person, report)}
          titleInBar
          back={{
            href: leakageHref({}, { ...filters, person: null }),
            label: "Revenue leakage",
          }}
          data-sx-feature="leakage_person_back"
        />
      </div>
      <section className={styles.head}>
        <Avatar name={name} photoUrl={who?.photo_url} size={64} />
        <h2>
          <SlideText>{name}</SlideText>
        </h2>
        <p className={styles.figure}>
          <strong>{amount ? money(amount) : count(some)}</strong>
          <span>
            {amount
              ? overWords(report.period)
              : some === 1
                ? "lead to look at"
                : "leads to look at"}
          </span>
        </p>
        <p className={styles.line}>
          {had
            ? `${count(some)} of the ${leadsWord(had)} they had could have gone better.`
            : "They had no leads in this time."}
        </p>
        <p className={styles.range}>
          Leads that came {dateOf(report.period.start)} to{" "}
          {dateOf(report.period.end)}
        </p>
      </section>
      {lines.length ? (
        <ul
          className={styles.lines}
          aria-label="What happened with their leads"
        >
          {lines.map((line) => (
            <li key={line.key}>
              <Link
                href={leakageHref({ reason: line.key }, { ...filters, person })}
                data-sx-feature="leakage_person_open_reason"
                onClick={tick}
              >
                <span className={styles.icon} aria-hidden="true">
                  <LeakIcon name={line.key} size={22} />
                </span>
                <span className={styles.said}>
                  <strong>{line.said}</strong>
                  {line.amount ? <b>{money(line.amount)}</b> : null}
                  {line.said.startsWith(`${count(line.leads)} `) ||
                  line.said.includes(leadsWord(line.leads)) ? null : (
                    <small>{leadsWord(line.leads)}</small>
                  )}
                </span>
                <ChevronRight size={16} aria-hidden="true" />
              </Link>
            </li>
          ))}
        </ul>
      ) : had ? (
        <p className={styles.good}>
          <CircleCheck size={22} aria-hidden="true" />
          Nothing here to fix.
        </p>
      ) : null}
    </div>
  );
}

/** The page's own shape while the report is read. */
export function PersonSkeleton() {
  return (
    <div className={styles.page} aria-busy="true" aria-label="Loading">
      <section className={styles.head}>
        <Skeleton width={64} height={64} radius="pill" />
        <Skeleton width={150} height={20} />
        <Skeleton width={196} height={34} radius={12} />
        <Skeleton width={230} height={14} />
        <Skeleton width={170} height={12} />
      </section>
      <ul className={styles.lines} aria-hidden="true">
        {[0, 1, 2, 3, 4].map((row) => (
          <li key={row}>
            <span className={styles.wait}>
              <Skeleton width={40} height={40} radius={14} />
              <span>
                <Skeleton width="86%" height={15} />
                <Skeleton width="48%" height={12} />
              </span>
              <Skeleton width={56} height={16} />
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
