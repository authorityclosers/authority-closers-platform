"use client";

/**
 * Your calls, first on Calls (owner, 27 Oct 2026: "There has to be a very
 * easy way to see all call logs, call recordings… it's hidden somewhere" and
 * "it's really hard for her to see who she called"). The calls you made or
 * took with your leads this week, newest first, missed and incoming ones too
 * (the phone app puts dialer calls on their lead by itself). A tap opens the
 * call's Report when it has one, otherwise the lead at that call. With them,
 * the recordings the phone holds for analysis and the work calls from numbers
 * that aren't leads yet. Saved calls follow on the page. It reuses My work's
 * read (GET /v1/lead-desk/activity) and Leads' phone cards; nothing new.
 * Each call says where its report is (Open report, Ready in ~2 min, Short
 * call, No recording; after-call spec, 11 Dec 2026).
 */

import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";

import { AddLeadDialog } from "../leads/capture-dialogs";
import { handOverLead } from "../leads/lead-handoff";
import { forgetUnknown } from "../leads/native-phone";
import { PhoneLogCard } from "../leads/phone-log-card";
import { RecordedCallsCard } from "../leads/recorded-calls";
import { UnknownCallsCard } from "../leads/unknown-calls-card";
import { OldCallsCard } from "./old-calls/old-calls-card";
import { Skeleton } from "../ui/kit";
import type { ActivityItem } from "../leads/leads-client";
import {
  CallRows,
  dayLabel,
  filterTitle,
  inFilter,
  rowFromActivity,
  rowFromTheirs,
  useGo,
  useWeekActivity,
  weekCalls,
  answersFor,
  type CallsFilter,
} from "./call-rows";
import { useDesk } from "../ui/desk";
import { DayCallRows, DayCallsHead } from "./day-calls";
import styles from "./phone-calls.module.css";

export { callLine, callsFilter, dayLabel, weekCalls } from "./call-rows";

/** Calls on the Calls page; the rest are in My work, with notes and moves. */
export const SHOWN_CALLS = 6;
const MY_WORK = "/leads?tab=work";

/** The calls under each day's name, newest day first. */
function byDay(items: readonly ActivityItem[], now: Date) {
  const days: { label: string; items: ActivityItem[] }[] = [];
  for (const item of items) {
    const label = dayLabel(item.event.at, now);
    const last = days.at(-1);
    if (last?.label === label) last.items.push(item);
    else days.push({ label, items: [item] });
  }
  return days;
}

/** Three rows in the list's final shape while the calls load. */
export function CallRowsSkeleton({
  label,
  rows = 3,
}: {
  label: string;
  rows?: number;
}) {
  return (
    <ol className={styles.list} aria-busy="true" aria-label={label}>
      {Array.from({ length: rows }, (_, index) => (
        <li key={index} className={styles.skeleton}>
          <Skeleton width={36} height={36} radius="circle" />
          <span>
            <Skeleton width="55%" height={14} />
            <Skeleton width="35%" height={12} />
          </span>
        </li>
      ))}
    </ol>
  );
}

export function PhoneCalls({
  onSettled,
  filter = null,
  query = "",
}: {
  /** Opened from a number on Home or Team (owner, 2 Nov 2026): that day's
   *  calls with that outcome, all of them, and nothing else. */
  filter?: CallsFilter | null;
  /** Words to find (header search's "Search calls for …", the page's box):
   *  this week's calls whose lead's name has them, all of them (Redmi QA
   *  batch 8, 13 Nov 2026: only the saved calls far below kept the words, so
   *  the search looked dropped). */
  query?: string;
  /** Told once the week's calls answered (or failed): the Calls page then
   *  shows what follows, so nothing below moves as the list fills in. */
  onSettled?: () => void;
} = {}) {
  const go = useGo();
  // Calls reads its calls again while a report on them is being made.
  const [week, retry, next] = useWeekActivity(filter, true);
  // A number's next calls, below the ones shown.
  const [reading, setReading] = useState<"idle" | "busy" | "failed">("idle");
  const readNext = () => {
    setReading("busy");
    next().then(
      () => setReading("idle"),
      () => setReading("failed"),
    );
  };
  const settled = week.status !== "loading";
  useEffect(() => {
    if (settled) onSettled?.();
  }, [settled, onSettled]);
  const [unknown, setUnknown] = useState<string | null>(null);
  const [now] = useState(() => new Date());
  const desk = useDesk();

  // A number's calls on a phone are in Calls' own rows (day-calls.tsx; owner,
  // 18 Dec 2026); a computer keeps the list it had.
  const day = desk ? null : filter;

  // Not theirs to see: the page still says where they are, and the way back.
  if (week.status === "off")
    return day ? (
      <section className={styles.calls} aria-labelledby="your-calls-title">
        <DayCallsHead filter={day} items={null} />
        <div className={styles.quiet}>
          <span>No calls here.</span>
        </div>
      </section>
    ) : null;
  const words = query.trim();
  const needle = words.toLocaleLowerCase();
  const calls =
    week.status === "ready"
      ? weekCalls(week.items).filter(
          (item) =>
            (!filter || inFilter(item, filter)) &&
            (!needle || item.lead_name.toLocaleLowerCase().includes(needle)),
        )
      : [];
  // Narrowed by a number or by words: every one, and only what's asked.
  const narrowed = Boolean(filter || needle);
  const items = narrowed ? calls : calls.slice(0, SHOWN_CALLS);
  // A call the phone couldn't tell the end of reads as its seller answered it.
  const answers: ReturnType<typeof answersFor> =
    week.status === "ready" ? answersFor(week.items) : new Map();
  const more =
    !narrowed &&
    week.status === "ready" &&
    (calls.length > SHOWN_CALLS || week.more);
  const theirs = Boolean(filter?.person || filter?.team);

  return (
    <section className={styles.calls} aria-labelledby="your-calls-title">
      {day ? (
        <DayCallsHead
          filter={day}
          items={week.status === "ready" ? items : null}
        />
      ) : (
        <div className={styles.head}>
          <h2 id="your-calls-title">
            {filter
              ? filterTitle(filter)
              : needle
                ? `Your calls with “${words}”`
                : "Your calls"}
          </h2>
          {narrowed ? (
            <Link className={styles.more} href="/analysis/calls">
              All calls
              <ChevronRight size={16} aria-hidden="true" />
            </Link>
          ) : week.status === "ready" && items.length ? (
            <Link className={styles.more} href={MY_WORK}>
              My work
              <ChevronRight size={16} aria-hidden="true" />
            </Link>
          ) : null}
        </div>
      )}
      {narrowed ? null : (
        <>
          <PhoneLogCard as="offer" />
          <RecordedCallsCard />
          <OldCallsCard />
        </>
      )}
      {week.status === "loading" ? (
        <CallRowsSkeleton label="Your calls" rows={day ? 6 : 3} />
      ) : week.status === "error" ? (
        <div className={styles.quiet} role="status">
          <span>Your calls didn&apos;t load.</span>
          <button type="button" className={styles.retry} onClick={retry}>
            Try again
          </button>
        </div>
      ) : items.length === 0 && narrowed ? (
        <div className={styles.quiet}>
          <span>
            {needle && !filter
              ? `No calls this week with “${words}”.`
              : "No calls here."}
          </span>
        </div>
      ) : items.length === 0 ? (
        <div className={styles.quiet}>
          <span>
            No calls this week yet. Calls with your leads show here, missed ones
            too.
          </span>
          <Link className={styles.retry} href="/leads">
            Call a lead
          </Link>
        </div>
      ) : day?.day === "week" ? (
        // Seven days of calls: a heading for each day, as Calls has.
        byDay(items, now).map(({ label, items: calls }) => (
          <section
            key={label}
            className={styles.dayGroup}
            aria-label={`Calls, ${label}`}
          >
            <h3>{label}</h3>
            <DayCallRows
              items={calls}
              answers={answers}
              theirs={theirs}
              label={`${label}, newest first`}
            />
          </section>
        ))
      ) : day ? (
        <DayCallRows
          items={items}
          answers={answers}
          theirs={theirs}
          label={`${filterTitle(day)}, newest first`}
        />
      ) : (
        <CallRows
          rows={items.map((item) =>
            theirs
              ? rowFromTheirs(item, answers.get(item.event_id) ?? null)
              : rowFromActivity(item, answers.get(item.event_id) ?? null),
          )}
          now={now}
          label="Your calls, newest first"
          states
        />
      )}
      {more ? (
        <Link className={styles.all} href={MY_WORK}>
          See all in My work
        </Link>
      ) : null}
      {filter && week.status === "ready" && week.more ? (
        <button
          data-sx-feature="calls_day_more"
          type="button"
          className={styles.all}
          disabled={reading === "busy"}
          onClick={readNext}
        >
          {reading === "busy"
            ? "Loading more…"
            : reading === "failed"
              ? "Didn't load. Try again"
              : "Show more calls"}
        </button>
      ) : null}
      {narrowed ? null : <UnknownCallsCard onSave={setUnknown} />}
      {unknown ? (
        <AddLeadDialog
          key={`unknown-${unknown}`}
          open
          canManage={false}
          initial={{ name: "", phone: unknown, email: "", note: "" }}
          initialNote="A work call on your phone. Add their name, then add the lead."
          onClose={() => setUnknown(null)}
          onAdded={(leadId) => {
            void forgetUnknown(unknown);
            setUnknown(null);
            handOverLead(leadId);
            go("/leads");
          }}
        />
      ) : null}
    </section>
  );
}
