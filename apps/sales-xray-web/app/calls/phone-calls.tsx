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

import { handOverLead } from "../leads/lead-handoff";
import { forgetUnknown } from "../leads/native-phone";
import { PhoneLogCard } from "../leads/phone-log-card";
import { RecordedCallsCard } from "../leads/recorded-calls";
import { UnknownCallsCard } from "../leads/unknown-calls-card";
import { OldCallsCard } from "./old-calls/old-calls-card";
import { CALLS_PATH } from "../analysis-routes";
import type { ActivityItem } from "../leads/leads-client";
import { DayStrip } from "../report-library/call-parts";
import list from "../report-library/report-library.module.css";
import { GhostRows } from "../report-library/reports-skeleton";
import { useAppRouter } from "../shell/app-router";
import { usePhoneHead } from "../shell/phone-head";
import { stepBack } from "../shell/step-back";
import { late } from "../ui/late";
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
import { CallRowsSkeleton } from "./call-rows-skeleton";
import { DayCallRows, DeskDayRows } from "./day-calls";
import styles from "./phone-calls.module.css";

export { callLine, callsFilter, dayLabel, weekCalls } from "./call-rows";

// What Save opens on a call from a new number: its code comes once there is
// one, never with the page (23 Dec 2026).
const AddLeadDialog = late(() =>
  import("../leads/capture-dialogs").then((module) => module.AddLeadDialog),
);
const SAVE_OPENS = [AddLeadDialog];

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
  const coming = week.status === "ready" && week.reading === true;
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

  // A number's calls are in Calls' own rows at every width (day-calls.tsx;
  // owner, 18 Dec 2026), under each day's own line. The bar has their name
  // and Back to where they were opened from (Home, Team), or to Calls.
  const listed = Boolean(filter) || desk;
  const Rows = desk ? DeskDayRows : DayCallRows;
  const router = useAppRouter();
  const words = query.trim();
  const title = filter
    ? filterTitle(filter)
    : words
      ? `Your calls with “${words}”`
      : desk
        ? "Your phone calls"
        : "Your calls";
  usePhoneHead(
    listed
      ? {
          title,
          up: CALLS_PATH,
          // Inside a tab, a phone's bar is for a view with a Back of its own.
          onBack: desk ? undefined : () => stepBack(CALLS_PATH, router),
        }
      : null,
  );
  const heardTitle = (
    <h2 id="your-calls-title" className={list.srOnly}>
      {title}
    </h2>
  );

  // Not theirs to see: the page still says where they are, and the way back.
  if (week.status === "off")
    return filter ? (
      <section className={styles.calls} aria-labelledby="your-calls-title">
        {heardTitle}
        <div className={styles.quiet}>
          <span>No calls here.</span>
        </div>
      </section>
    ) : null;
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
  const items = narrowed || listed ? calls : calls.slice(0, SHOWN_CALLS);
  // A call the phone couldn't tell the end of reads as its seller answered it.
  const answers: ReturnType<typeof answersFor> =
    week.status === "ready" ? answersFor(week.items) : new Map();
  const more =
    !narrowed &&
    week.status === "ready" &&
    (calls.length > items.length || week.more);
  const theirs = Boolean(filter?.person || filter?.team);
  const days = byDay(items, now);

  return (
    <section className={styles.calls} aria-labelledby="your-calls-title">
      {listed ? (
        heardTitle
      ) : (
        <div className={styles.head}>
          <h2 id="your-calls-title">{title}</h2>
          {narrowed ? (
            <Link className={styles.more} href={CALLS_PATH}>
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
        listed ? (
          <GhostRows rows={8} />
        ) : (
          <CallRowsSkeleton label="Your calls" />
        )
      ) : week.status === "error" ? (
        <div className={styles.quiet} role="status">
          <span>Your calls didn&apos;t load.</span>
          <button type="button" className={styles.retry} onClick={retry}>
            Try again
          </button>
        </div>
      ) : items.length === 0 && filter && week.more ? (
        // None among the ones read so far: more are on their way, or one tap
        // away under this.
        coming ? (
          <GhostRows rows={8} />
        ) : null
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
      ) : listed ? (
        // Each day's own line and bars, as Calls has them. The last day may
        // go on past what was read: it is counted once it is whole.
        <div className={list.groups}>
          {days.map(({ label, items: calls }, index) => (
            <section
              key={label}
              className={list.group}
              aria-label={`Calls, ${label}`}
            >
              <div className={list.dayHeadRow}>
                <h3 className={list.dayHead}>{label}</h3>
                {week.more && index === days.length - 1 ? null : (
                  <DayStrip
                    rows={calls.map((item) => ({
                      id: item.event_id,
                      durationSeconds: item.event.duration_seconds ?? 0,
                    }))}
                  />
                )}
              </div>
              <Rows
                items={calls}
                answers={answers}
                theirs={theirs}
                label={`${label}, newest first`}
              />
            </section>
          ))}
        </div>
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
      {more || (desk && !narrowed && items.length) ? (
        <Link className={styles.all} href={MY_WORK}>
          {more ? "See all in My work" : "My work"}
        </Link>
      ) : null}
      {filter && week.status === "ready" && week.more ? (
        <button
          data-sx-feature="calls_day_more"
          type="button"
          className={styles.all}
          disabled={coming || reading === "busy"}
          onClick={readNext}
        >
          {coming || reading === "busy"
            ? "Loading more…"
            : reading === "failed"
              ? "Didn't load. Try again"
              : "Show more calls"}
        </button>
      ) : null}
      {narrowed ? null : (
        <UnknownCallsCard onSave={setUnknown} opens={SAVE_OPENS} />
      )}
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
