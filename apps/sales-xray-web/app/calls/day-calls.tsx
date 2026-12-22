"use client";

/**
 * Calls opened from a number on Home or Team, in the rows Calls itself uses
 * (owner, 18 Dec 2026: "tapping Connected, 45, goes to that poor UI; it
 * doesn't follow the Calls one"): the lead's face and full name, the time and
 * the seller, how long they talked as a dial, then where the report is. A tap
 * opens the report, or the lead at that call.
 */
import { ChevronLeft, FileText, MicOff, PhoneOff } from "lucide-react";
import Link from "next/link";
import { useRef, type MouseEvent } from "react";

import { callHref } from "../acquisition-client";
import { CALLS_PATH } from "../analysis-routes";
import { displayName } from "../display-name";
import { handOverLead } from "../leads/lead-handoff";
import type { ActivityItem, LeadEvent } from "../leads/leads-client";
import {
  avatarTone,
  CallLengthDial,
  DayStrip,
  firstName,
  initials,
  SlideText,
} from "../report-library/call-parts";
import list from "../report-library/report-library.module.css";
import { useAppRouter } from "../shell/app-router";
import {
  clock,
  filterTitle,
  keepPlace,
  rowFromActivity,
  rowFromTheirs,
  useGo,
  useOpenedPlace,
  type CallsFilter,
} from "./call-rows";
import { VoiceMark } from "../voice-stage/voice-mark";
import styles from "./day-calls.module.css";
import { readyChip, type CallReady } from "./ready-state";

/** Back, the day's calls in a word or two, and the day's bars. */
export function DayCallsHead({
  filter,
  items,
}: {
  filter: CallsFilter;
  items: readonly ActivityItem[] | null;
}) {
  const router = useAppRouter();
  const back = (click: MouseEvent) => {
    // Where they came from (Home, Team); Calls itself when opened by a link.
    if (!router || window.history.length < 2) return;
    click.preventDefault();
    router.back();
  };
  return (
    <header className={styles.head}>
      <Link
        className={styles.back}
        href={CALLS_PATH}
        aria-label="Back"
        onClick={back}
      >
        <ChevronLeft size={24} strokeWidth={2.2} aria-hidden="true" />
      </Link>
      <h2 id="your-calls-title">{filterTitle(filter)}</h2>
      <span className={styles.strip}>
        {items?.length ? (
          <DayStrip
            rows={items.map((item) => ({
              id: item.event_id,
              durationSeconds: item.event.duration_seconds ?? 0,
            }))}
          />
        ) : null}
      </span>
    </header>
  );
}

/** Where a call's report is, as one small mark after the dial. */
function ReportMark({ ready }: { ready: CallReady | null | undefined }) {
  const chip = readyChip(ready ?? null);
  if (!ready || !chip) return <span className={styles.mark} />;
  const Icon =
    ready.state === "ready"
      ? FileText
      : ready.state === "no_recording"
        ? MicOff
        : null;
  return (
    <span className={styles.mark} data-state={ready.state} title={chip.label}>
      {ready.state === "reading" ? <VoiceMark /> : null}
      {Icon ? <Icon size={18} strokeWidth={2} aria-hidden="true" /> : null}
      <span className={list.srOnly}>{chip.label}</span>
    </span>
  );
}

export function DayCallRows({
  items,
  answers,
  theirs,
  label,
}: {
  items: readonly ActivityItem[];
  answers: ReadonlyMap<string, LeadEvent>;
  /** A seller's or the team's day: each row names who called. */
  theirs: boolean;
  label: string;
}) {
  const go = useGo();
  const rows = useRef<HTMLOListElement>(null);
  useOpenedPlace(rows);
  return (
    <ol
      ref={rows}
      className={`${list.rowsCard} ${list.list}`}
      aria-label={label}
    >
      {items.map((item) => {
        const answer = answers.get(item.event_id) ?? null;
        const row = theirs
          ? rowFromTheirs(item, answer)
          : rowFromActivity(item, answer);
        const seller =
          theirs && item.event.actor_name
            ? displayName(item.event.actor_name)
            : null;
        const seconds = item.event.duration_seconds ?? 0;
        const report = row.ready?.state === "ready" ? row.ready.id : row.report;
        const leadId = row.leadId;
        // How it ended, only when nobody talked: "no answer", "not
        // connected: did not pick", "outcome unknown".
        const ending = seconds ? null : row.line.replace(/^.*? called · /, "");
        return (
          <li key={row.key}>
            <Link
              className={`${list.row} ${styles.row}`}
              href={report ? callHref(report) : "/leads"}
              data-sx-action={report ? "report_open" : "lead_open"}
              data-missed={row.kind === "missed" ? "" : undefined}
              data-call-key={row.key}
              data-ready={row.ready?.state}
              onClick={(click) => {
                keepPlace(row.key, click.currentTarget);
                if (report || !leadId) return;
                click.preventDefault();
                handOverLead(leadId, false, row.at, true);
                go("/leads");
              }}
            >
              <span
                className={list.avatar}
                data-tone={avatarTone(row.name)}
                aria-hidden="true"
              >
                {initials(row.name)}
              </span>
              <strong className={styles.name}>
                <SlideText>{row.name}</SlideText>
              </strong>
              <span className={styles.meta}>
                <time dateTime={row.at}>{clock(row.at)}</time>
                {seller ? (
                  <span className={styles.seller} aria-hidden="true">
                    <i className={list.ownerFace}>{initials(seller)}</i>
                    {firstName(seller)}
                  </span>
                ) : null}
              </span>
              {ending ? (
                <span className={styles.ending} aria-hidden="true">
                  {ending}
                </span>
              ) : null}
              <span className={list.srOnly}>{row.line}</span>
              {seconds ? (
                <CallLengthDial seconds={seconds} />
              ) : (
                <span className={styles.noTalk} aria-hidden="true">
                  <PhoneOff size={18} strokeWidth={2} />
                </span>
              )}
              <ReportMark ready={row.ready} />
            </Link>
          </li>
        );
      })}
    </ol>
  );
}
