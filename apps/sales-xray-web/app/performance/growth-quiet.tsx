"use client";

/**
 * Growth before the first call. A row of noughts says nothing, so the page says
 * it in one line with the one thing to do about it, and shows what yesterday came
 * to, in grey, as the day to beat; after a day off, the last day someone called.
 * A past day, a week or a month without a call has only the line.
 */

import { Phone } from "lucide-react";
import Link from "next/link";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";

import { dayName, indiaToday, shiftDay } from "../dashboard/home-day";
import { leadsHref } from "../dashboard/seller-home";
import { keepRoom } from "../shell/kept-rooms";
import { tick } from "../ui/haptics";
import { look } from "../ui/one/one";
import styles from "./growth-quiet.module.css";
import { isPastMonth, monthName } from "./growth-months";
import { both, readDailyCalls, type GrowthPeriod } from "./growth-visual";
import { readEffort, type Effort } from "./performance-client";

const WORDS: Partial<Record<GrowthPeriod, string>> = {
  "1": "No calls yet today",
  "7": "No calls in the last 7 days",
  month: "No calls yet this month",
};

type Before = { day: string; effort: Effort };

/** Yesterday, or before a day off the last of these seven days with a call. */
async function lastCalledDay(
  yesterday: string,
  team: boolean,
  signal: AbortSignal,
): Promise<Before | null> {
  const effort = await readEffort(1, signal, false, yesterday);
  if (both(effort, "attempted") > 0) return { day: yesterday, effort };
  const days = await readDailyCalls(7, team, signal);
  const day = days
    .filter((slot) => slot.calls > 0 && slot.key < yesterday)
    .at(-1)?.key;
  return day ? { day, effort: await readEffort(1, signal, false, day) } : null;
}

export function GrowthQuiet({
  period,
  day = null,
  team,
  onLine,
  needs = null,
  plate,
  children,
}: {
  period: GrowthPeriod;
  /** The chosen past day, or null for today. */
  day?: string | null;
  /** The numbers are the team's, not one seller's own. */
  team: boolean;
  /** Whether the line stands alone: no day to beat was found. */
  onLine?: (alone: boolean) => void;
  /** What waits, on the line's own plate: a phone. */
  needs?: ReactNode;
  /** The phone's plate, for whoever keeps its height. */
  plate?: RefObject<HTMLDivElement | null>;
  /** The page's own picture of a day, drawn here for the day to beat. */
  children: (effort: Effort, day: string) => ReactNode;
}) {
  const today = period === "1" && !day;
  const past = isPastMonth(period);
  const yesterday = shiftDay(indiaToday(), -1);
  // "none": nobody called these seven days. "failed": the line stands alone.
  const [before, setBefore] = useState<Before | "wait" | "none" | "failed">(
    "wait",
  );
  useEffect(() => {
    if (!today) return;
    const controller = new AbortController();
    lastCalledDay(yesterday, team, controller.signal).then(
      (found) => setBefore(found ?? "none"),
      () => {
        if (!controller.signal.aborted) setBefore("failed");
      },
    );
    return () => controller.abort();
  }, [today, yesterday, team]);
  // What stands below keeps its place on the next opening too.
  const room = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (before === "wait" || before === "failed" || !room.current) return;
    keepRoom("growthquiet", Math.max(1, room.current.offsetHeight));
  }, [before]);
  const alone = !today || before === "none" || before === "failed";
  useLayoutEffect(() => onLine?.(alone), [alone, onLine]);
  const line = (
    <div className={styles.line}>
      <span className={styles.icon} aria-hidden="true">
        <Phone size={20} strokeWidth={2.2} />
      </span>
      <b>
        {day
          ? "No calls that day"
          : past
            ? `No calls in ${monthName(period)}`
            : WORDS[period]}
      </b>
      {day || past ? null : (
        <Link
          data-sx-feature="growth_quiet_who_to_call"
          href={leadsHref("inbound", { view: "to_call" })}
          onClick={() => tick()}
        >
          Who to call
        </Link>
      )}
    </div>
  );
  return (
    <section className={styles.quiet} aria-label="From calls to meetings">
      {plate ? (
        <div ref={plate} className={`${look.plate} ${styles.now}`}>
          {line}
          {needs}
        </div>
      ) : (
        line
      )}
      {!today || before === "failed" ? null : before === "wait" ? (
        <div
          className={`${styles.room} ${plate ? look.plate : ""}`}
          aria-hidden="true"
        />
      ) : before === "none" ? (
        <div ref={room} className={styles.none} aria-hidden="true" />
      ) : (
        <div
          ref={room}
          className={`${styles.before} ${plate ? look.plate : ""}`}
        >
          <h3>{dayName(before.day)}</h3>
          {children(before.effort, before.day)}
        </div>
      )}
    </section>
  );
}
