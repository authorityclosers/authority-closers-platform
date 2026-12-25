"use client";

/**
 * Calls opened from a number on Home or Team, in the rows Calls itself uses
 * (owner, 18 Dec 2026: "tapping Connected, 45, goes to that poor UI; it
 * doesn't follow the Calls one"): the lead's face and full name, the time and
 * the seller, how long they talked as a dial, then where the report is. A tap
 * opens the report, or the lead at that call.
 */
import { ChevronRight, FileText, MicOff, PhoneOff } from "lucide-react";
import Link from "next/link";
import { useRef, type MouseEvent } from "react";

import { storyHref } from "../acquisition-client";
import { displayName } from "../display-name";
import { handOverLead } from "../leads/lead-handoff";
import type { ActivityItem, LeadEvent } from "../leads/leads-client";
import {
  avatarTone,
  durationWords,
  firstName,
  initials,
  SlideText,
} from "../report-library/call-parts";
import list from "../report-library/report-library.module.css";
import { lengthWords } from "../report-library/call-words";
import desk from "../report-library/desk-calls.module.css";
import {
  clock,
  keepPlace,
  rowFromActivity,
  rowFromTheirs,
  useGo,
  useOpenedPlace,
  type CallRow,
} from "./call-rows";
import { VoiceMark } from "../voice-stage/voice-mark";
import styles from "./day-calls.module.css";
import { OPEN_FILL, readyChip, type CallReady } from "./ready-state";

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

type DayRowsProps = {
  items: readonly ActivityItem[];
  answers: ReadonlyMap<string, LeadEvent>;
  /** A seller's or the team's day: each row names who called. */
  theirs: boolean;
  label: string;
};

/** A call as both widths show it: its words, who made it and its report. */
function dayCall(
  item: ActivityItem,
  answers: DayRowsProps["answers"],
  theirs: boolean,
) {
  const answer = answers.get(item.event_id) ?? null;
  const row = theirs
    ? rowFromTheirs(item, answer)
    : rowFromActivity(item, answer);
  const seconds = item.event.duration_seconds ?? 0;
  return {
    row,
    answer,
    seconds,
    seller:
      theirs && item.event.actor_name
        ? displayName(item.event.actor_name)
        : null,
    report: row.ready?.state === "ready" ? row.ready.id : row.report,
    // How it ended, only when nobody talked: "no answer", "not
    // connected: did not pick", "outcome unknown".
    ending: seconds ? null : row.line.replace(/^.*? called · /, ""),
  };
}

/** A tap opens the call's report, else its lead at that call, and the row is
 *  where it was when they come back. */
function useOpenCall() {
  const go = useGo();
  return (row: CallRow, report: string | null, click: MouseEvent) => {
    const box = (click.currentTarget as HTMLElement).closest<HTMLElement>(
      "[data-call-key]",
    );
    if (box) keepPlace(row.key, box);
    if (report || !row.leadId) return;
    click.preventDefault();
    handOverLead(row.leadId, false, row.at, true);
    go("/leads");
  };
}

/** Where a computer's row says its call's report is; an open one in green. */
function ReportWord({ ready }: { ready: CallReady | null | undefined }) {
  const chip = readyChip(ready ?? null);
  if (!ready || !chip) return null;
  // The phone's small mark: most rows of a day can have it.
  if (ready.state === "no_recording") return <ReportMark ready={ready} />;
  const open = chip.tone === "open";
  return (
    <span
      className={`${desk.word} ${open ? "" : styles.quietWord}`}
      style={open ? OPEN_FILL : undefined}
      data-ready={ready.state}
    >
      {ready.state === "reading" ? (
        <VoiceMark className={desk.beingMade} />
      ) : open ? (
        <FileText size={14} aria-hidden="true" />
      ) : null}
      <span aria-hidden={chip.label !== chip.word ? true : undefined}>
        {chip.word}
      </span>
      {chip.label !== chip.word ? (
        <span className={desk.srOnly}>{chip.label}</span>
      ) : null}
    </span>
  );
}

/** What came of a call where they talked: they rang, or its seller's answer. */
function talkedWords(row: CallRow, answer: LeadEvent | null): string | null {
  if (row.kind === "incoming") return "They called";
  return answer?.connected ? answer.stage_label : null;
}

/**
 * The same calls on a computer, in the lines its Calls list has (owner, 18
 * Dec 2026: "it doesn't follow the Calls one"): the lead, how long and when,
 * what came of it, where its report is and who called.
 */
export function DeskDayRows({ items, answers, theirs, label }: DayRowsProps) {
  const open = useOpenCall();
  const rows = useRef<HTMLOListElement>(null);
  useOpenedPlace(rows, items.length);
  return (
    <ol
      ref={rows}
      className={`${list.rowsCard} ${list.list} ${desk.list}`}
      aria-label={label}
    >
      {items.map((item) => {
        const { row, answer, seconds, seller, report, ending } = dayCall(
          item,
          answers,
          theirs,
        );
        return (
          <li key={row.key}>
            <article
              className={desk.row}
              data-call-key={row.key}
              data-missed={row.kind === "missed" ? "" : undefined}
              data-ready={row.ready?.state}
              data-team={theirs ? "" : undefined}
            >
              <span
                className={desk.face}
                data-tone={avatarTone(row.name)}
                aria-hidden="true"
              >
                {initials(row.name)}
              </span>
              <span className={desk.who}>
                <h3>
                  <Link
                    className={desk.open}
                    href={report ? storyHref(report) : "/leads"}
                    data-sx-action={report ? "report_open" : "lead_open"}
                    onClick={(click) => open(row, report, click)}
                  >
                    {row.name}
                    <span className={desk.srOnly}>, {row.line}</span>
                  </Link>
                </h3>
                <span className={desk.meta}>
                  {seconds ? `${lengthWords(seconds)} · ` : null}
                  <time dateTime={row.at}>{clock(row.at)}</time>
                </span>
              </span>
              <span
                className={`${desk.what} ${ending ? styles.deskEnding : ""}`}
                aria-hidden={ending ? true : undefined}
              >
                {ending ?? talkedWords(row, answer)}
              </span>
              <span className={desk.end}>
                <ReportWord ready={row.ready} />
              </span>
              {theirs ? (
                <span className={desk.seller} aria-hidden="true">
                  {seller ? (
                    <>
                      <i
                        className={desk.sellerFace}
                        data-tone={avatarTone(seller)}
                      >
                        {initials(seller)}
                      </i>
                      {firstName(seller)}
                    </>
                  ) : null}
                </span>
              ) : null}
              <ChevronRight className={desk.go} size={18} aria-hidden="true" />
            </article>
          </li>
        );
      })}
    </ol>
  );
}

export function DayCallRows({ items, answers, theirs, label }: DayRowsProps) {
  const open = useOpenCall();
  const rows = useRef<HTMLOListElement>(null);
  useOpenedPlace(rows, items.length);
  return (
    <ol
      ref={rows}
      className={`${list.rowsCard} ${list.list}`}
      aria-label={label}
    >
      {items.map((item) => {
        const { row, seconds, seller, report, ending } = dayCall(
          item,
          answers,
          theirs,
        );
        return (
          <li key={row.key}>
            <Link
              className={`${list.row} ${styles.row}`}
              href={report ? storyHref(report) : "/leads"}
              data-sx-action={report ? "report_open" : "lead_open"}
              data-missed={row.kind === "missed" ? "" : undefined}
              data-call-key={row.key}
              data-ready={row.ready?.state}
              onClick={(click) => open(row, report, click)}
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
                <span className={list.rowLength} aria-hidden="true">
                  {durationWords(seconds)}
                </span>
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
