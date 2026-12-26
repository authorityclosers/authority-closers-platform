"use client";

/**
 * Whole months in Growth: "2026-10" is October from end to end. The server
 * says which months have anything to show, back to the first lead or call.
 */
import { useEffect, useState } from "react";

import { indiaToday, noonOf, shiftDay } from "../dashboard/home-day";
import type { FloorSide } from "../dashboard/home-side";
import { leadsHref } from "../dashboard/seller-home";
import { deskRequest, type ListMoved } from "../leads/leads-client";
import { useLastAnswer } from "../shell/last-answer";
import type { Effort } from "./performance-client";

export type MonthKey = `${number}-${number}`;
export type MonthSeen = { month: string; leads: number; calls: number };

const SHAPE = /^20\d{2}-(0[1-9]|1[0-2])$/;
const NAME = new Intl.DateTimeFormat("en-GB", {
  month: "long",
  timeZone: "Asia/Kolkata",
});
const DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" });

export const thisMonth = () => indiaToday().slice(0, 7) as MonthKey;

/** A month that is over; the one now running is "month", so far. */
export const isPastMonth = (key: string | null): key is MonthKey =>
  !!key && SHAPE.test(key) && key < thisMonth();

/** The month's last day. */
export function lastDay(month: string): string {
  const [year, at] = month.split("-").map(Number) as [number, number];
  const next =
    at === 12
      ? `${year + 1}-01-01`
      : `${year}-${String(at + 1).padStart(2, "0")}-01`;
  return shiftDay(next, -1);
}

/** "October", with its year when that isn't this one. */
export const monthName = (month: string) => {
  const year = month.slice(0, 4);
  return `${NAME.format(noonOf(`${month}-15`))}${
    year === thisMonth().slice(0, 4) ? "" : ` ${year}`
  }`;
};

/** Read ahead under the same name (shell/ahead.ts). */
export const KEPT_MONTHS = "growth:months";
const NONE: readonly MonthSeen[] = [];

/** The months with anything in them, newest first; empty until read, or when
 *  the server doesn't say. */
export function useMonths(): readonly MonthSeen[] {
  const [months, setMonths] = useState<readonly MonthSeen[] | null>(null);
  const { last, keep, refused } = useLastAnswer<readonly MonthSeen[]>(
    KEPT_MONTHS,
    Array.isArray,
  );
  useEffect(() => {
    const controller = new AbortController();
    deskRequest<{ months?: MonthSeen[] }>("/performance/months", {
      signal: controller.signal,
    }).then(
      (answer) => {
        const read = Array.isArray(answer?.months) ? answer.months : [];
        keep(read);
        setMonths(read);
      },
      // Without them the periods stay as they were.
      refused,
    );
    return () => controller.abort();
  }, [keep, refused]);
  return months ?? last ?? NONE;
}

/** The days an answer counts, both in; null when it doesn't say. */
export function daysOf(
  effort: Pick<Effort, "start" | "end">,
): { from: string; to: string } | null {
  const [start, end] = [Date.parse(effort.start), Date.parse(effort.end)];
  if (Number.isNaN(start) || Number.isNaN(end) || end <= start) return null;
  // A past period ends as the next day begins.
  return { from: DAY.format(start), to: DAY.format(end - 1) };
}

/** The whole month an answer counts, so far while it runs; null for days that
 *  are no month. */
export function monthOf(
  effort: Pick<Effort, "start" | "end">,
): MonthKey | null {
  const days = daysOf(effort);
  if (!days || days.from === days.to || !days.from.endsWith("-01")) return null;
  const month = days.from.slice(0, 7) as MonthKey;
  const today = indiaToday();
  const end = month === today.slice(0, 7) ? today : lastDay(month);
  return days.to === end ? month : null;
}

/** Several days that are over, a past month: how things stand now (overdue, not
 *  called yet) is none of its numbers. */
export function isOver(effort: Pick<Effort, "start" | "end">): boolean {
  const days = daysOf(effort);
  return !!days && days.from !== days.to && days.to < indiaToday();
}

/** The leads one of Growth's numbers counts; without its days, all that stand
 *  at that stage now. */
export function movedHref(
  days: { from: string; to: string } | null,
  moved: ListMoved,
  side: FloorSide = "all",
  person: string | null = null,
): string {
  const of: Record<string, string> = person ? { seller: person } : {};
  return days
    ? leadsHref(side, {
        tab: "all",
        view: "all",
        moved,
        moved_from: days.from,
        moved_to: days.to,
        ...of,
      })
    : leadsHref(side === "all" ? "inbound" : side, {
        tab: "all",
        stage: moved === "won" ? "won" : "interested",
        ...of,
      });
}
