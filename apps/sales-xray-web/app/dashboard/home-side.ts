/**
 * The lead type the team's Home shows (22 Dec 2026): Inbound and Cold together
 * first, then either one alone. "all" adds the two up, and its numbers open
 * Leads' list of both, so nothing waiting on one side hides behind the other.
 */
import type {
  Effort,
  SellerEffort,
  SideEffort,
} from "../performance/performance-client";
import type { Side } from "../ui/side-selector";

export type FloorSide = Side | "all";

export const SIDE_WORD: Record<FloorSide, string> = {
  all: "All leads",
  inbound: "Inbound",
  cold: "Cold",
};

/** Undefined only while neither side has it (an older server). */
const plus = (a: number | undefined, b: number | undefined) =>
  a === undefined && b === undefined ? undefined : (a ?? 0) + (b ?? 0);

/** Two sides' work as one. A lead is on one side, so its leads add up too. */
export function bothSides(a: SideEffort, b: SideEffort): SideEffort {
  return {
    attempted: a.attempted + b.attempted,
    connected: a.connected + b.connected,
    talk_seconds: a.talk_seconds + b.talk_seconds,
    talk_estimated_seconds: plus(
      a.talk_estimated_seconds,
      b.talk_estimated_seconds,
    ),
    unknown: plus(a.unknown, b.unknown),
    leads_attempted: a.leads_attempted + b.leads_attempted,
    reached: a.reached + b.reached,
    interested: a.interested + b.interested,
    meetings: a.meetings + b.meetings,
    won: a.won + b.won,
    worked_interested: a.worked_interested + b.worked_interested,
    backlog: a.backlog + b.backlog,
    eligible: a.eligible + b.eligible,
    // Only an Inbound lead has a first call to be quick about.
    first_call_minutes: a.first_call_minutes,
    late: a.late + b.late,
    missed_calls: a.missed_calls + b.missed_calls,
    not_called_back: a.not_called_back + b.not_called_back,
    missing_recordings: plus(a.missing_recordings, b.missing_recordings),
  };
}

/** The team's day on the lead type shown; null until it is read. */
export function teamDay(
  effort: Effort | null | undefined,
  side: FloorSide,
): SideEffort | null {
  if (!effort) return null;
  if (side !== "all") return effort[side] ?? null;
  return effort.inbound && effort.cold
    ? bothSides(effort.inbound, effort.cold)
    : (effort.inbound ?? effort.cold ?? null);
}

/** One seller's day on the lead type shown. */
export function sellerDay(seller: SellerEffort, side: FloorSide): SideEffort {
  return side === "all" ? bothSides(seller.inbound, seller.cold) : seller[side];
}

/** A read's or a link's side; both sides are asked for by naming none. */
export const sideParam = (side: FloorSide) =>
  side === "all" ? "" : `&side=${side}`;

/** With one side shown: whether the other still has leads to work, so an empty
 *  side is never called all clear. */
export function otherSide(
  side: FloorSide,
  effort: Effort | null | undefined,
): Side | null {
  if (side === "all" || !effort) return null;
  const other: Side = side === "cold" ? "inbound" : "cold";
  const day = effort[other];
  return day && (day.eligible > 0 || day.backlog > 0 || day.late > 0)
    ? other
    : null;
}
