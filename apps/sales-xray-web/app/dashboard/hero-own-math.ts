/**
 * What somebody without a company has on Home: their own calls. Their last
 * seven days once there are reports to count, else the first three steps.
 */
import type { LibrarySubmission } from "../acquisition-client";
import type { CallActivity, CallSummary } from "./dashboard-data";
import { pitchOf, type Stairs } from "./hero-month-math";
import type { HeroDay } from "./hero-now";
import { weekStairs, weekSum } from "./hero-week-math";

export type OwnCalls = {
  calls: number;
  /** With a report. */
  ready: number;
  /** Their report is being made. */
  making: number;
  /** The newest call. */
  newest: string | null;
  /** Seven days, today last: each day's calls with a report; null: not read. */
  week: readonly HeroDay[] | null;
};

/** Null: nothing said yet how many calls there are. */
export function ownCalls(
  summary: CallSummary | null,
  activity: CallActivity | null,
  recent: readonly LibrarySubmission[] | null,
): OwnCalls | null {
  if (!summary && !recent) return null;
  const has = recent ?? [];
  return {
    calls: summary?.total ?? has.length,
    ready: summary?.completed ?? has.filter((call) => call.hasReport).length,
    making: summary?.processing ?? 0,
    newest:
      has.reduce<LibrarySubmission | null>(
        (last, call) =>
          last && last.createdAt >= call.createdAt ? last : call,
        null,
      )?.id ?? null,
    week:
      activity?.days.slice(-7).map(({ date, analysed }) => ({
        day: date,
        calls: analysed,
        connected: analysed,
        won: 0,
        leads: 0,
      })) ?? null,
  };
}

export const OWN_STEPS = ["call", "report", "next"] as const;
export type OwnStep = (typeof OWN_STEPS)[number];

/** So many of the three are done. */
export const ownDone = ({ calls, ready }: OwnCalls): number =>
  ready > 1 ? 3 : ready > 0 ? 2 : calls > 0 ? 1 : 0;

/** The week has something to say once the first steps are behind them. */
export const ownWeek = (own: OwnCalls): readonly HeroDay[] | null =>
  ownDone(own) === OWN_STEPS.length && own.week && weekSum(own.week).calls > 0
    ? own.week
    : null;

export function ownStairs(own: OwnCalls): Stairs | null {
  const week = ownWeek(own);
  if (week) return weekStairs(week);
  const done = ownDone(own);
  return {
    steps: OWN_STEPS.map((_, index) => ({
      day: index + 1,
      parts: [
        {
          kind: index < done ? "won" : index === done ? "coming" : "open",
          to: index + 1.6,
        },
      ],
    })),
    top: OWN_STEPS.length + 0.6,
    past: done,
    firstComing: done < OWN_STEPS.length ? done : null,
    firstSlipping: null,
    reached: done === OWN_STEPS.length,
    pitch: pitchOf(OWN_STEPS.length),
  };
}
