/**
 * The Performance engine's read (Leads redesign, section 6; Dipak's table and
 * the owner's "a great API", 30 Oct 2026): each seller's work done, what was
 * missed and the breaks taken, over today, 7 or 30 days, with Inbound and Cold
 * leads measured apart. Owners and admins get every seller; a seller their own.
 */

import type { HomeBreak } from "../dashboard/my-day-client";
import { deskRequest, REPORT_WAIT_MS } from "../leads/leads-client";

/** Effort on Inbound or on Cold leads. */
export type SideEffort = {
  attempted: number;
  connected: number;
  talk_seconds: number;
  /** Call-button dials' time away from the app: an estimate, never talk time. */
  talk_estimated_seconds?: number;
  /** Calls out whose outcome the phone never told us: neither connected
   *  nor not (owner and Dipak, 2 Nov 2026). */
  unknown?: number;
  /** Different leads called, and different leads spoken to. */
  leads_attempted: number;
  reached: number;
  /** Different leads moved to Interested, given a meeting, won. */
  interested: number;
  meetings: number;
  /** Different leads whose demo or meeting took place; absent from an older
   *  server. */
  held?: number;
  won: number;
  /** Of the leads called, those moved to Interested or Won. */
  worked_interested: number;
  /** Open leads never called. */
  backlog: number;
  /** Leads open now or called in the period (coverage's whole). */
  eligible: number;
  /** Inbound only: median minutes from arriving to the first call. */
  first_call_minutes: number | null;
  /** Inbound open leads whose follow-up time has passed, now (the Late list). */
  late: number;
  /** Calls in nobody took, and those leads nobody reached afterwards. */
  missed_calls: number;
  not_called_back: number;
  /** Today's connected calls on this side's leads with no recording yet;
   *  absent from an older server (bug reports #174 #175). */
  missing_recordings?: number;
};

export type SellerEffort = {
  person_id: string;
  name: string;
  /** Their photo; null or absent (an older server) means initials. */
  photo_url?: string | null;
  inbound: SideEffort;
  cold: SideEffort;
  /** The three longest gaps between calls, longest first. */
  breaks: HomeBreak[];
  /** All the time between calls outside set breaks. */
  unplanned_break_minutes: number;
  /** Today: the first call's start and the last call's end. */
  first_call_at: string | null;
  last_call_at: string | null;
  /** Open tasks more than an hour past their time. */
  tasks_late: number;
  /** Today's connected lead calls with no recording yet. */
  missing_recordings: number;
  /** In the period: calls to leads past New, as Home counts them, and what their
   *  Won leads were worth in rupees (teardown #18); absent from an older server. */
  follow_ups_done?: number;
  won_amount?: number;
};

export type Effort = {
  days: number;
  start: string;
  end: string;
  /** Every seller (owners and admins), or the viewer's own. */
  team: boolean;
  sellers: SellerEffort[];
  inbound: SideEffort;
  cold: SideEffort;
  missing_recordings: number;
  /** The company's own name for the stage after the demo ("Demo Done"). */
  held_label?: string | null;
};

export type EffortDays = 1 | 7 | 30;

/** The engine for today, 7 or 30 days, or with `month` this month so far. */
export function readEffort(
  days: EffortDays,
  signal?: AbortSignal,
  month = false,
  /** One chosen past day for Home's date, India time ("2026-11-13"). */
  on?: string,
  /** One month from end to end, however long ago ("2026-10"). */
  of?: string | null,
) {
  return deskRequest<Effort>(
    of
      ? `/performance/sellers?of=${of}`
      : `/performance/sellers?days=${days}${month ? "&month=true" : ""}${on ? `&on=${on}` : ""}`,
    { signal },
    false,
    REPORT_WAIT_MS,
  );
}
