"use client";

/**
 * Growth without tables (owner, 10 Nov 2026, picking from the design page: "G4
 * and G1 are better"). Two views of the same period, one after the other, each
 * its own component so they can later be A/B tested or chosen (GROWTH_VIEWS):
 * - PulseTiles (G1): four equal tiles (attempted, connected, talk time, moved to
 *   Interested), one total each with a line of what is behind it (owner, 10
 *   Nov: "we don't have to focus on inbound and cold leads"), what needs
 *   attention, and each seller's calls.
 * - DayRhythm (G4): only what the tiles don't say (owner, 13 Nov 2026: "drop
 *   the repeats"): talk time by seller on the team's Growth, and when calls
 *   happen (by hour today, by day over 7 days or the month). Attempted,
 *   connected and talk time are the tiles' numbers, so they aren't here again.
 * - SpeedTile (G2's one number, small): how soon new Inbound leads are called.
 * Only real numbers: a missing value is a dash, a real zero shows 0.
 */

import {
  AlarmClock,
  ChevronRight,
  MicOff,
  PhoneMissed,
  PhoneOff,
  Timer,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import {
  useEffect,
  useId,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";

import { indiaToday, noonOf, shiftDay } from "../dashboard/home-day";
import { breakLength } from "../dashboard/home-today";
import type { FloorSide } from "../dashboard/home-side";
import { OVERDUE_HREF, useOverdue } from "../dashboard/overdue";
import { leadsHref } from "../dashboard/seller-home";
import { displayName } from "../display-name";
import { readDayCalls, type ActivityPage } from "../leads/leads-client";
import { useDesktopUi } from "../shell/calm/desktop-ui";
import { tick } from "../ui/haptics";
import {
  daysOf,
  isOver,
  isPastMonth,
  monthOf,
  movedHref,
  type MonthKey,
} from "./growth-months";
import type { Effort, SellerEffort, SideEffort } from "./performance-client";
import { useStillNew } from "./still-new";
import styles from "./growth-visual.module.css";

/** The views in the order Growth shows them; a test or a choice reorders this. */
export const GROWTH_VIEWS = ["tiles", "rhythm"] as const;
export type GrowthView = (typeof GROWTH_VIEWS)[number];

/** The Growth period: today, 7 days, or this month so far. */
/** A past month is its own key: "2026-10". */
export type GrowthPeriod = "1" | "7" | "month" | MonthKey;
/** What the hours are read for: a past day other than yesterday has none. */
export type RhythmDay = "today" | "yesterday" | null;

type Sides = { inbound: SideEffort; cold: SideEffort };
type Summed =
  | "attempted"
  | "connected"
  | "talk_seconds"
  | "interested"
  | "leads_attempted"
  | "reached"
  | "meetings";

export const both = (sides: Sides, key: Summed) =>
  sides.inbound[key] + sides.cold[key];
export const talkTime = (seconds: number) =>
  breakLength(Math.round(seconds / 60));
const number = new Intl.NumberFormat("en-IN");
const n = (value: number) => number.format(value);
/** "34%", or a dash when there is nothing to divide. */
const share = (part: number, whole: number) =>
  whole > 0 ? `${Math.round((part / whole) * 100)}%` : "–";
/** A delay so the parts of one card arrive in turn (none when motion is off). */
const step = (index: number) =>
  ({ "--gv-delay": `${index * 60}ms` }) as CSSProperties;

/** One share as a ring that draws itself, its percent in the middle. */
function Ring({
  part,
  whole,
  label,
}: {
  part: number;
  whole: number;
  label: string;
}) {
  const radius = 18;
  const around = 2 * Math.PI * radius;
  const value = whole > 0 ? Math.min(1, part / whole) : null;
  return (
    <span
      className={styles.ring}
      role="img"
      aria-label={`${label}: ${share(part, whole)}`}
    >
      <svg viewBox="0 0 44 44" aria-hidden="true">
        <circle cx="22" cy="22" r={radius} className={styles.ringTrack} />
        {value ? (
          <circle
            cx="22"
            cy="22"
            r={radius}
            className={styles.ringValue}
            strokeDasharray={around}
            strokeDashoffset={around * (1 - value)}
            transform="rotate(-90 22 22)"
            style={{ "--gv-around": around } as CSSProperties}
          />
        ) : null}
      </svg>
      <span className={styles.ringWords} aria-hidden="true">
        {/* No calls yet reads 0%, never a lone dash (owner, 13 Nov 2026). */}
        {whole > 0 ? share(part, whole) : "0%"}
      </span>
    </span>
  );
}

/** A duration as Home writes it (owner, 15 Nov 2026): the digits big, the units
 *  small beside them, the spaces kept as text so it reads as words. */
function Units({ value }: { value: string }) {
  const parts = value.match(/\d+|\s+|[^\d\s]+/g) ?? [value];
  return (
    <>
      {parts.map((part, index) =>
        /^\s+$/.test(part) ? (
          " "
        ) : /^\d+$/.test(part) ? (
          <span key={index}>{part}</span>
        ) : (
          <small key={index}>{part}</small>
        ),
      )}
    </>
  );
}

/** G2's speed to a new lead, small: the median minutes to the first call. */
export function SpeedTile({ effort }: { effort: Effort }) {
  const minutes = effort.inbound.first_call_minutes;
  return (
    <section
      className={styles.speed}
      aria-label="Speed to new lead"
      data-empty={minutes === null ? "" : undefined}
    >
      <span className={styles.speedWords}>
        <span className={styles.label}>Speed to new lead</span>
        <span className={styles.meta}>Inbound, median to the first call</span>
      </span>
      {minutes === null ? (
        // No new Inbound lead called yet: words, never a lone dash (owner,
        // 13 Nov 2026: "a stray small dash"), and a real empty state, not a
        // word at the edge (owner's review, 17 Nov 2026: it read like a toast).
        // One quiet line, not a block (owner, 15 Dec 2026: "the first thing
        // you see, and it spoils the whole mood"): the time shows here once a
        // new lead has had its first call.
        <span
          className={styles.speedWait}
          title="The time to the first call shows here once a new Inbound lead is called."
        >
          <Timer size={14} aria-hidden="true" />
          No first call yet
        </span>
      ) : (
        <strong className={styles.speedFigure}>
          {breakLength(Math.round(minutes))}
        </strong>
      )}
    </section>
  );
}

/** What needs someone now: only real counts above zero. A team's overdue
 *  follow-ups are Home's own count (`overdue`), the leads still new their
 *  list's (`newWaits`, useStillNew); null while one is read. */
export function attention(
  effort: Effort,
  overdue: Overdue = null,
  newWaits = false,
) {
  const { inbound, cold } = effort;
  const rows: { key: NeedKey; value: number | null }[] = [
    {
      key: "late",
      value: overdue === "wait" ? null : (overdue ?? inbound.late + cold.late),
    },
    {
      key: "backlog",
      value: newWaits ? null : inbound.backlog + cold.backlog,
    },
    { key: "missed", value: inbound.missed_calls + cold.missed_calls },
    { key: "recordings", value: effort.missing_recordings },
  ];
  return rows.filter((row) => row.value === null || row.value > 0);
}

/** What useOverdue answers: a number, on its way, or not asked for. */
export type Overdue = ReturnType<typeof useOverdue>;

/** The lead type with leads late or not called yet: both when both have some. */
const sideWith = (effort: Effort, pick: "late" | "backlog"): FloorSide =>
  !effort.cold[pick] ? "inbound" : effort.inbound[pick] ? "all" : "cold";

/** Overdue as the list it opens counts it. The team's is Home's own number. One
 *  person's comes with their day; the New layout on a computer, whose lists
 *  leave older leads out, asks for theirs too. */
export function useLate(
  effort: Effort,
  person: string | null,
  day: string | null,
): Overdue {
  const own = useDesktopUi() && effort.inbound.late + effort.cold.late > 0;
  return useOverdue(
    effort.team ? !day : own,
    effort.team
      ? undefined
      : { who: person ?? "mine", side: sideWith(effort, "late") },
  );
}

export type NeedKey = "late" | "backlog" | "missed" | "recordings";

/** Each need's own mark and words. */
export const NEEDS: Record<NeedKey, { words: string; Icon: LucideIcon }> = {
  late: { words: "Overdue", Icon: AlarmClock },
  backlog: { words: "Still new", Icon: PhoneOff },
  missed: { words: "Missed calls", Icon: PhoneMissed },
  recordings: { words: "No recording", Icon: MicOff },
};

/** The list a need counts: the leads waiting, on both sides when both have
 *  some, the missed calls, or today's calls without a recording. */
export function needHref(
  key: NeedKey,
  effort: Effort,
  {
    person = null,
    day = null,
    overdue = null,
  }: {
    /** One seller's own, from their day's sheet. */
    person?: string | null;
    /** A chosen past day. */
    day?: string | null;
    /** The team's own count, which opens the list Home opens. */
    overdue?: Overdue;
  } = {},
): string {
  const leads = (pick: "late" | "backlog", query: Record<string, string>) =>
    leadsHref(sideWith(effort, pick), {
      ...query,
      ...(person ? { seller: person } : {}),
    });
  if (key === "late")
    return overdue === null || !effort.team
      ? leads("late", { tab: "all", due: "late" })
      : OVERDUE_HREF;
  // The leads still in the first stage, as the number counts them: To Call also
  // holds follow-ups that are due.
  if (key === "backlog") return leads("backlog", { tab: "all", stage: "new" });
  const links = tileLinks(effort, person, day);
  if (key === "recordings") return links.recordings;
  return links.missed ?? leadsHref("inbound", { view: "to_call" });
}

export const sellerCalls = (seller: SellerEffort) => both(seller, "attempted");

/** Whose numbers these are when they are one seller's sheet: a number there
 *  opens that seller's leads. */
export type EffortOf = Effort & { person?: string };

/** One seller's numbers as G1's tiles read them, for their day's sheet: over
 *  the page's period, so a tile opens the calls it counts. */
export function sellerEffort(
  seller: SellerEffort,
  days = 1,
  /** The page's answer: which days these are. */
  of?: Pick<Effort, "start" | "end" | "held_label">,
): EffortOf {
  return {
    person: seller.person_id,
    days,
    start: of?.start ?? "",
    end: of?.end ?? "",
    held_label: of?.held_label,
    team: false,
    sellers: [seller],
    inbound: seller.inbound,
    cold: seller.cold,
    missing_recordings: seller.missing_recordings,
  };
}

/**
 * A tile's right half, so no tile has an empty side (owner, 13 Nov 2026,
 * Growth on the Redmi: "every tile must be symmetric"): one more number in
 * colour, with its words under it.
 */
function Side({ value, words }: { value: string; words: string }) {
  return (
    <span className={styles.side}>
      <b className={styles.sideFigure}>{value}</b>
      <span className={styles.sideWords}>{words}</span>
    </span>
  );
}

/**
 * Where each tile opens (orchestrator, 13 Nov 2026, the owner's "clickable
 * must look clickable", as Home's tiles): today's calls, the team's or one
 * seller's, connected or all; the calls longest first; the leads at
 * Interested, where meetings are booked. Calls' address takes one day, the
 * last 7 or a whole month.
 */
export function tileLinks(
  effort: Effort,
  person: string | null,
  /** A chosen past day: Calls' address knows only today and yesterday. */
  past: string | null = null,
) {
  const day =
    effort.days === 7
      ? "week"
      : effort.days !== 1
        ? null
        : !past
          ? "today"
          : past === shiftDay(indiaToday(), -1)
            ? "yesterday"
            : null;
  const month = day || past ? null : monthOf(effort);
  const calls = (on: string | null, outcome?: string) => {
    if (!on) return null;
    const params = new URLSearchParams({ day: on });
    if (effort.team) params.set("team", "1");
    else if (person) params.set("person", person);
    if (outcome) params.set("outcome", outcome);
    return `/analysis/calls?${params}`;
  };
  // Null where Calls has no such list (an older day): a number, not a door to
  // every call.
  return {
    attempted: calls(day ?? month),
    connected: calls(day ?? month, "connected"),
    /** Null where Calls has no such list (a month, an older day). */
    missed: calls(day, "missed"),
    // Always today's: a recording is looked for on the day itself.
    recordings: calls("today", "no_recording")!,
    // The calls whose talk it adds up, as Home's Talk time opens them.
    talk: calls(day ?? month, "connected"),
    interested: movedHref(daysOf(effort), "interested", "all", person),
    meetings: movedHref(daysOf(effort), "meetings", "all", person),
    held: movedHref(daysOf(effort), "held", "all", person),
  };
}

/** One tile: a link that looks like one, with a light tick on the phone; with
 *  no list to open, the same tile without its arrow. */
function Tile({
  href,
  label,
  index,
  children,
}: {
  href: string | null;
  label: string;
  index: number;
  children: ReactNode;
}) {
  if (!href)
    return (
      <div className={styles.tile} style={step(index)}>
        <span className={styles.label}>{label}</span>
        {children}
      </div>
    );
  return (
    <Link
      data-sx-feature="performance_growth_visual_tile"
      href={href}
      className={styles.tile}
      style={step(index)}
      onClick={() => tick()}
    >
      <span className={styles.label}>
        {label}
        <ChevronRight
          size={14}
          className={styles.tileChevron}
          aria-hidden="true"
        />
      </span>
      {children}
    </Link>
  );
}

/** G1: four equal tiles, what needs attention, and each seller's calls. */
export function PulseTiles({
  effort,
  onOpen,
  title,
  day = null,
}: {
  effort: Effort;
  onOpen?: (seller: SellerEffort) => void;
  /** The heading: Team, Your work, or a seller's own in their day's sheet. */
  title?: string;
  /** A chosen past day. */
  day?: string | null;
}) {
  const headingId = useId();
  const attempted = both(effort, "attempted");
  const connected = both(effort, "connected");
  const talked = both(effort, "talk_seconds");
  const leadsCalled = both(effort, "leads_attempted");
  const reached = both(effort, "reached");
  const meetings = both(effort, "meetings");
  // A seller's own tiles in their day's sheet (titled) open that seller's calls.
  const person =
    !effort.team && title ? (effort.sellers[0]?.person_id ?? null) : null;
  const links = tileLinks(effort, person, day);
  const overdue = useLate(effort, person, day);
  const still = useStillNew(effort, person);
  const needs = attention(still.effort, overdue, still.waits);
  const over = isOver(effort);
  const sellers = [...effort.sellers].sort(
    (a, b) => sellerCalls(b) - sellerCalls(a),
  );
  const working = sellers.filter((seller) => sellerCalls(seller) > 0);
  return (
    <section
      className={styles.view}
      data-growth-view="tiles"
      aria-labelledby={headingId}
    >
      <h2 id={headingId} className={styles.heading}>
        {title ?? (effort.team ? "Team" : "Your work")}
      </h2>
      {/* One total a tile, no Inbound | Cold split (owner, 10 Nov 2026: "we
          don't have to focus on inbound and cold leads"), each with one
          line of what is behind it. */}
      <div className={styles.tiles}>
        {/* Each tile is two halves (owner, 13 Nov 2026): its name and total
            on the left, one more thing in colour on the right. */}
        <Tile href={links.attempted} label="Attempted" index={0}>
          <strong className={styles.figure}>{n(attempted)}</strong>
          <Side
            value={n(leadsCalled)}
            words={leadsCalled === 1 ? "lead called" : "leads called"}
          />
        </Tile>
        <Tile href={links.connected} label="Connected" index={1}>
          <strong className={styles.figure}>{n(connected)}</strong>
          <span className={styles.side}>
            <Ring
              part={connected}
              whole={attempted}
              label="Connected of attempted"
            />
            <span className={styles.sideWords}>{n(reached)} reached</span>
          </span>
        </Tile>
        <Tile href={links.talk} label="Talk time" index={2}>
          <strong className={styles.figure}>
            <Units value={talkTime(talked)} />
          </strong>
          {connected ? (
            <Side value={talkTime(talked / connected)} words="a call" />
          ) : (
            <Side value="0" words="calls" />
          )}
        </Tile>
        <Tile href={links.interested} label="Interested" index={3}>
          <strong className={styles.figure}>
            {n(both(effort, "interested"))}
          </strong>
          <Side
            value={n(meetings)}
            words={meetings === 1 ? "meeting" : "meetings"}
          />
        </Tile>
      </div>
      {/* Who made the calls the tiles count (owner's review, 17 Nov 2026). */}
      {effort.team && working.length ? (
        <p className={styles.whoCalled} data-who-called="">
          Called by{" "}
          {working.slice(0, 3).map((seller, index) => (
            <span key={seller.person_id}>
              {index ? " · " : ""}
              <b>{displayName(seller.name)}</b> {n(sellerCalls(seller))}
            </span>
          ))}
          {working.length > 3 ? ` · ${working.length - 3} more` : ""}
        </p>
      ) : null}

      {over ? null : (
        <div className={styles.card}>
          <h3 className={styles.cardTitle}>Needs attention</h3>
          {needs.length ? (
            <ul className={styles.needs}>
              {needs.map(({ key, value }) => {
                const { words, Icon } = NEEDS[key];
                const said = (
                  <>
                    <Icon size={20} strokeWidth={1.9} aria-hidden="true" />
                    <span>
                      {key === "recordings" && effort.days !== 1
                        ? `${words} today`
                        : words}
                    </span>
                    <b>{value === null ? "–" : n(value)}</b>
                  </>
                );
                // As on a phone: no list of these missed calls, no door to
                // To Call with another count on it.
                if (key === "missed" && !links.missed)
                  return (
                    <li key={key} data-need={key}>
                      <div>{said}</div>
                    </li>
                  );
                return (
                  <li key={key}>
                    <Link
                      data-sx-feature={`growth_needs_${key}`}
                      data-need={key}
                      href={needHref(key, still.effort, {
                        person,
                        day,
                        overdue,
                      })}
                      onClick={() => tick()}
                    >
                      {said}
                      <ChevronRight size={16} aria-hidden="true" />
                    </Link>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className={styles.meta}>Nothing needs attention.</p>
          )}
        </div>
      )}

      {effort.team && sellers.length ? (
        <div className={styles.card}>
          <h3 className={styles.cardTitle}>Each seller</h3>
          <SellerRows sellers={effort.sellers} onOpen={onOpen} past={over} />
        </div>
      ) : null}
    </section>
  );
}

/** Of the connected calls, how many have a recording: "none", "4". */
const recordedOf = (connected: number, missing: number) => {
  const found = Math.max(0, connected - missing);
  return found ? n(found) : "none";
};

/** Each seller's calls: a bar as long as their share of the team's calls, the
 *  part that connected filled in; most calls first, a tap opens their day. */
export function SellerRows({
  sellers: all,
  face,
  past = false,
  recorded = false,
  onOpen,
}: {
  sellers: readonly SellerEffort[];
  /** Each row's face, where the page has the room for it. */
  face?: (seller: SellerEffort) => ReactNode;
  /** A month that is over: no more calls will come. */
  past?: boolean;
  /** Today: how many of the connected calls have a recording. */
  recorded?: boolean;
  onOpen?: (seller: SellerEffort) => void;
}) {
  const sellers = [...all].sort((a, b) => sellerCalls(b) - sellerCalls(a));
  // Each bar is the seller's share of the team's calls (owner's review, 17 Nov
  // 2026: the bars didn't match the numbers; scaled to the busiest seller, one
  // call read as a full bar).
  const teamCalls = Math.max(
    1,
    sellers.reduce((sum, seller) => sum + sellerCalls(seller), 0),
  );
  const working = sellers.filter((seller) => sellerCalls(seller) > 0);
  const percent = (part: number, whole: number) =>
    `${Math.round((part / Math.max(1, whole)) * 100)}%`;
  const idle = sellers.length - working.length;
  return (
    <>
      {/* Sellers with calls get a row; the rest are one line, not a
          column of zeros. */}
      <ul className={styles.sellers} aria-label="Each seller's calls">
        {working.map((seller, index) => {
          const tried = sellerCalls(seller);
          const spoke = both(seller, "connected");
          return (
            <li key={seller.person_id}>
              <button
                data-sx-feature="performance_growth_visual_seller"
                type="button"
                className={styles.sellerRow}
                data-face={face ? "" : undefined}
                onClick={() => onOpen?.(seller)}
                disabled={!onOpen}
              >
                {face ? (
                  <span className={styles.sellerFace} aria-hidden="true">
                    {face(seller)}
                  </span>
                ) : null}
                <span className={styles.sellerTop}>
                  <span className={styles.sellerName}>
                    {displayName(seller.name)}
                  </span>
                  <span className={styles.meta}>
                    {talkTime(both(seller, "talk_seconds"))}
                  </span>
                </span>
                <span
                  className={styles.sellerBar}
                  role="img"
                  aria-label={`${n(tried)} attempted, ${n(spoke)} connected`}
                  style={step(index)}
                >
                  <span
                    className={styles.sellerTried}
                    style={{ width: `${(tried / teamCalls) * 100}%` }}
                  >
                    <span
                      className={styles.sellerSpoke}
                      style={{
                        width: `${tried ? (spoke / tried) * 100 : 0}%`,
                      }}
                    />
                  </span>
                </span>
                <span className={styles.meta}>
                  {n(tried)} attempted · {n(spoke)} connected
                  {recorded
                    ? spoke
                      ? ` · ${recordedOf(spoke, seller.missing_recordings)} recorded`
                      : ""
                    : ` · ${percent(tried, teamCalls)} of the team's calls`}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {idle ? (
        <p className={styles.meta}>
          {idle === sellers.length
            ? `No calls${past ? "" : " yet"}.`
            : `${n(idle)} more ${idle === 1 ? "seller" : "sellers"} with no calls${past ? "" : " yet"}.`}
        </p>
      ) : null}
    </>
  );
}

/* ---------- When calls happen (G4's fourth card) ---------- */

export type Slot = { key: string; label: string; short: string; calls: number };

const HOUR = (timezone: string) =>
  new Intl.DateTimeFormat("en-GB", {
    hour: "numeric",
    hourCycle: "h23",
    timeZone: timezone,
  });
// "9 AM", "12 PM", "3 PM" (owner, 13 Nov 2026, Growth on the Redmi: the bars
// read "9A 12P 3A 6P").
const hourWords = (hour: number) =>
  `${hour % 12 || 12} ${hour < 12 ? "AM" : "PM"}`;
/** The fewest hours the chart shows, so a short day still fills it. */
const MIN_HOURS = 6;

/**
 * Today's calls by hour, India time. The chart covers the hours with calls,
 * at least six of them and centred on the calls, so it is never half empty
 * (owner, 13 Nov 2026: calls at 4 and 5 PM sat at the right of 9 AM to 7 PM);
 * before any call, 9 AM to 7 PM.
 */
export function hourSlots(
  items: ActivityPage["items"],
  timezone = "Asia/Kolkata",
): Slot[] {
  const format = HOUR(timezone);
  const counts = new Map<number, number>();
  for (const item of items) {
    if (item.event.kind !== "call") continue;
    const hour = Number(format.format(new Date(item.event.at)));
    counts.set(hour, (counts.get(hour) ?? 0) + 1);
  }
  const hours = [...counts.keys()];
  let first = 9;
  let last = 19;
  if (hours.length) {
    const low = Math.min(...hours);
    const high = Math.max(...hours);
    const pad = Math.max(0, MIN_HOURS - (high - low + 1));
    first = Math.max(0, low - Math.floor(pad / 2));
    last = Math.min(23, Math.max(high, first + MIN_HOURS - 1));
    first = Math.max(0, Math.min(first, last - MIN_HOURS + 1));
  }
  const slots: Slot[] = [];
  for (let hour = first; hour <= last; hour++)
    slots.push({
      key: String(hour),
      label: hourWords(hour),
      short: hourWords(hour),
      calls: counts.get(hour) ?? 0,
    });
  return slots;
}

const DAY_WORDS = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});
/** The period's calls by day, from the activity summary's daily counts. */
export function daySlots(
  people: { daily?: { day: string; calls: number }[] }[],
  start: string,
  end: string,
): Slot[] {
  // The summary's daily rows also cover the period before (for its
  // comparison): only the period's own days count, each day drawn, a day
  // with no calls as 0.
  const counts = new Map<string, number>();
  for (const person of people)
    for (const day of person.daily ?? []) {
      const key = day.day.slice(0, 10);
      counts.set(key, (counts.get(key) ?? 0) + day.calls);
    }
  const slots: Slot[] = [];
  const last = Date.parse(`${end.slice(0, 10)}T00:00:00Z`);
  for (
    let at = Date.parse(`${start.slice(0, 10)}T00:00:00Z`);
    at <= last && slots.length < 92;
    at += 86400000
  ) {
    const key = new Date(at).toISOString().slice(0, 10);
    const words = DAY_WORDS.format(new Date(at));
    slots.push({
      key,
      label: words,
      short: words.split(" ")[0],
      calls: counts.get(key) ?? 0,
    });
  }
  return slots;
}

/** Today's calls are read page by page; this many pages at most. */
const PAGES = 12;

export type Rhythm =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; slots: Slot[]; byHour: boolean; partial: boolean };

/** The days since the 1st, today included (India time): this month so far. */
const monthDays = () =>
  Number(
    new Intl.DateTimeFormat("en-GB", {
      day: "numeric",
      timeZone: "Asia/Kolkata",
    }).format(new Date()),
  );

/** The days from one in the past to today, both in. */
const daysSince = (day: string) =>
  Math.round(
    (noonOf(indiaToday()).getTime() - noonOf(day).getTime()) / 86_400_000,
  ) + 1;

/** Calls made each day, oldest first, today last. */
export async function readDailyCalls(
  days: number,
  team: boolean,
  signal: AbortSignal,
): Promise<Slot[]> {
  // The team's days for those who see the team, a seller's own otherwise.
  const query = new URLSearchParams({ days: String(days) });
  if (team) query.set("team", "true");
  const response = await fetch(`/v1/lead-desk/activity/summary?${query}`, {
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    signal,
    headers: { accept: "application/json" },
  });
  if (!response.ok) throw new Error("Calls by day could not load");
  const summary = (await response.json()) as {
    start: string;
    today: string;
    people?: { daily?: { day: string; calls: number }[] }[];
  };
  return daySlots(summary.people ?? [], summary.start, summary.today);
}

async function readRhythm(
  period: GrowthPeriod,
  team: boolean,
  signal: AbortSignal,
  day: RhythmDay = "today",
) {
  if (period === "1" && !day)
    return { slots: [], byHour: true, partial: false };
  if (period === "1" && day) {
    const items: ActivityPage["items"] = [];
    let before: string | null = null;
    let timezone = "Asia/Kolkata";
    for (let page = 0; page < PAGES; page++) {
      const read: ActivityPage = await readDayCalls(
        day,
        { person: null, team },
        before,
        signal,
      );
      items.push(...read.items);
      timezone = read.timezone ?? timezone;
      before = read.next_before;
      if (!before) break;
    }
    return {
      slots: hourSlots(items, timezone),
      byHour: true,
      partial: before !== null,
    };
  }
  if (isPastMonth(period)) {
    // Calls by day are kept for 90 days: an older month has none to draw.
    const back = daysSince(`${period}-01`);
    const slots = back > 90 ? [] : await readDailyCalls(back, team, signal);
    return {
      slots: slots.filter((slot) => slot.key.startsWith(period)),
      byHour: false,
      partial: false,
    };
  }
  const days = period === "7" ? 7 : monthDays();
  return {
    slots: await readDailyCalls(days, team, signal),
    byHour: false,
    partial: false,
  };
}

export function useRhythm(
  period: GrowthPeriod,
  team: boolean,
  day: RhythmDay = "today",
): Rhythm {
  // Each answer is kept with the read it is for, so a new period reads as
  // loading until its own answer lands, with no reset inside the effect.
  const key = `${period}:${team}:${day}`;
  const [rhythm, setRhythm] = useState<{ key: string; value: Rhythm }>({
    key,
    value: { status: "loading" },
  });
  useEffect(() => {
    const controller = new AbortController();
    const asked = `${period}:${team}:${day}`;
    readRhythm(period, team, controller.signal, day).then(
      (ready) =>
        setRhythm({ key: asked, value: { status: "ready", ...ready } }),
      (reason: unknown) => {
        if (reason instanceof DOMException && reason.name === "AbortError")
          return;
        // Hours already drawn stay when reading them again fails.
        setRhythm((now) =>
          now.key === asked && now.value.status === "ready"
            ? now
            : { key: asked, value: { status: "error" } },
        );
      },
    );
    return () => controller.abort();
  }, [period, team, day]);
  return rhythm.key === key ? rhythm.value : { status: "loading" };
}

/** The busiest slot's words, or null with no calls. */
export function busiest(slots: Slot[]): Slot | null {
  const top = slots.reduce<Slot | null>(
    (best, slot) => (slot.calls > (best?.calls ?? 0) ? slot : best),
    null,
  );
  return top;
}

export function RhythmBars({ rhythm }: { rhythm: Rhythm }) {
  if (rhythm.status !== "ready")
    return (
      <div className={styles.bars} data-empty="">
        {rhythm.status === "error" ? (
          <p className={styles.meta} role="alert">
            When calls happen didn&apos;t load.
          </p>
        ) : null}
      </div>
    );
  const { slots } = rhythm;
  const most = Math.max(1, ...slots.map((slot) => slot.calls));
  // Every hour's name where they fit, else every second or third: "9 AM,
  // 12 PM, 3 PM, 6 PM" across a whole day. Days: every third, or weekly.
  const every = rhythm.byHour
    ? slots.length <= 7
      ? 1
      : slots.length <= 10
        ? 2
        : 3
    : slots.length > 14
      ? 7
      : 3;
  // Each bar's number on it, so the chart reads without a tap (Redmi QA on
  // the owner's production build, 13 Nov 2026: bars had no counts). Up to 14
  // bars, every bar with calls; the hours and the month, the busiest only.
  const peak = busiest(slots);
  const counted = (slot: Slot) =>
    slot.calls > 0 && (slots.length <= 14 || slot.key === peak?.key);
  return (
    <div
      className={styles.bars}
      role="img"
      aria-label={slots
        .map((slot) => `${slot.label}: ${n(slot.calls)}`)
        .join(", ")}
    >
      {slots.map((slot, index) => (
        <span key={slot.key} className={styles.barSlot}>
          <span
            className={styles.bar}
            style={{
              ...step(index),
              height: `${Math.max(slot.calls ? 4 : 0, (slot.calls / most) * 100)}%`,
            }}
          >
            {counted(slot) ? (
              <span className={styles.barCount} aria-hidden="true">
                {n(slot.calls)}
              </span>
            ) : null}
          </span>
          <span className={styles.barLabel} aria-hidden="true">
            {index % every === 0 ? slot.short : ""}
          </span>
        </span>
      ))}
    </div>
  );
}

/** G4: four larger cards, each with its own small animation. */
export function DayRhythm({
  effort,
  period,
}: {
  effort: Effort;
  period: GrowthPeriod;
}) {
  const talkers = [...effort.sellers]
    .map((seller) => ({ seller, seconds: both(seller, "talk_seconds") }))
    .filter((row) => row.seconds > 0)
    .sort((a, b) => b.seconds - a.seconds)
    .slice(0, 4);
  // A bar is the seller's share of the team's talk time, as its title says
  // (owner's review, 17 Nov 2026: a 2-minute talker drew a full bar).
  const teamTalk = Math.max(
    1,
    effort.sellers.reduce(
      (sum, seller) => sum + both(seller, "talk_seconds"),
      0,
    ),
  );
  const rhythm = useRhythm(period, effort.team);
  const top = rhythm.status === "ready" ? busiest(rhythm.slots) : null;
  return (
    <section
      className={styles.view}
      data-growth-view="rhythm"
      aria-labelledby="growth-rhythm-title"
    >
      <h2 id="growth-rhythm-title" className={styles.heading}>
        Day rhythm
      </h2>
      {/* Each seller's share of the talk time: the team's Growth only, and
          only once someone has talked (a seller's own total is a tile). */}
      {effort.team && talkers.length ? (
        <div className={styles.big} style={step(0)}>
          <span className={styles.label}>Talk time by seller</span>
          <ul className={styles.talkers} aria-label="Talk time by seller">
            {talkers.map(({ seller, seconds }, index) => (
              <li key={seller.person_id}>
                <span className={styles.talkerTop}>
                  <span className={styles.sellerName}>
                    {displayName(seller.name)}
                  </span>
                  <span className={styles.meta}>
                    {talkTime(seconds)} ·{" "}
                    {Math.round((seconds / teamTalk) * 100)}%
                  </span>
                </span>
                <span className={styles.talkTrack} aria-hidden="true">
                  <span
                    className={styles.talkBar}
                    style={{
                      ...step(index),
                      width: `${(seconds / teamTalk) * 100}%`,
                    }}
                  />
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className={styles.big} style={step(1)}>
        <span className={styles.label}>
          {period === "1" ? "Calls by hour" : "Calls by day"}
        </span>
        <strong className={styles.bigTitle}>
          {rhythm.status !== "ready"
            ? " "
            : top
              ? `Busiest ${period === "1" ? "at" : "on"} ${top.label}`
              : "No calls yet"}
        </strong>
        <RhythmBars rhythm={rhythm} />
        {rhythm.status === "ready" && rhythm.partial ? (
          <p className={styles.meta}>
            Only the day&apos;s latest calls are counted here.
          </p>
        ) : null}
      </div>
    </section>
  );
}
