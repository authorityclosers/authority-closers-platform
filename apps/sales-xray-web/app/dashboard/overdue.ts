"use client";

/**
 * The leads whose promised follow-up is past, both lead types: one count and
 * one list, so Growth says the same number as Home's "Overdue follow-ups".
 */
import { deskRequest, type LeadPage } from "../leads/leads-client";
import { useDesktopUi } from "../shell/calm/desktop-ui";
import { useHomeRead } from "./home-load";
import { sideParam, type FloorSide } from "./home-side";
import type { Side } from "../ui/side-selector";

export const OVERDUE_HREF = "/leads?tab=all&due=late&side=all";

/** The late leads as the list on that link asks for them: To Call's, so a test
 *  lead is in neither the number nor the list. */
export const LATE_LEADS = "&due=late&view=to_call";

/** Past the end of any list: the server answers with the counts, no leads. */
export const COUNT_ONLY = 100_000;

/** Whose late leads, and on which lead type: the team's, your own ("mine"), or
 *  one seller's by their id. */
export type Whose = { who: string; side: FloorSide };
const TEAM: Whose = { who: "team", side: "all" };

/** The length of that list; "wait" until it is read, null where it isn't asked
 *  for or didn't come. */
export function useOverdue(
  asked: boolean,
  { who, side }: Whose = TEAM,
): number | "wait" | null {
  // The New layout's lists on a computer leave older leads out: so does this.
  const fresh = useDesktopUi();
  const scope = who === "team" || who === "mine" ? who : `team&owner=${who}`;
  const path = `/leads?scope=${scope}${sideParam(side)}${LATE_LEADS}${fresh ? "&fresh=1" : ""}&offset=${COUNT_ONLY}`;
  const read = useHomeRead<number | null>(
    asked ? `overdue:${path}` : "overdue:none",
    async (signal) =>
      asked ? (await deskRequest<LeadPage>(path, { signal })).total : null,
  );
  if (!asked) return null;
  return read.value ?? (read.failed ? null : "wait");
}

/** The leads still at the first stage on one lead type, as the list Growth's
 *  "Still new" opens counts them: a lead with no seller yet is in both. "wait"
 *  until it is read, null where it isn't asked for or didn't come. */
export function useStillNewCount(
  asked: boolean,
  who: string,
  side: Side,
): number | "wait" | null {
  const fresh = useDesktopUi();
  const scope = who === "team" || who === "mine" ? who : `team&owner=${who}`;
  const path = `/leads?scope=${scope}${sideParam(side)}&view=all&stage=new${fresh ? "&fresh=1" : ""}&offset=${COUNT_ONLY}`;
  const read = useHomeRead<number | null>(
    asked ? `still-new:${path}` : `still-new:none:${side}`,
    async (signal) =>
      asked ? (await deskRequest<LeadPage>(path, { signal })).total : null,
  );
  if (!asked) return null;
  return read.value ?? (read.failed ? null : "wait");
}

/** Your own open leads with a next step planned, on one lead type: the length
 *  of the New layout's Follow-ups list. "wait" until read, null if it failed. */
export function useFollowUpCount(side: Side): number | "wait" | null {
  const path = `/leads?scope=mine${sideParam(side)}&view=follow_ups&fresh=1&offset=${COUNT_ONLY}`;
  const read = useHomeRead<number>(
    `follow-ups:${path}`,
    async (signal) => (await deskRequest<LeadPage>(path, { signal })).total,
  );
  return read.value ?? (read.failed ? null : "wait");
}

/** The day's queue stops at this many leads, both lead types together. */
export const QUEUE_FULL = 30;

/** Your own late leads on one lead type, for a day whose queue was cut short: a
 *  long Cold list fills it and leaves Inbound's late ones out. Null while not
 *  asked, not read, or failed. */
export function useLateLeads(side: Side, asked: boolean): LeadPage | null {
  const path = `/leads?scope=mine${sideParam(side)}${LATE_LEADS}&fresh=1`;
  const read = useHomeRead<LeadPage | null>(
    asked ? `late:${path}` : "late:none",
    async (signal) =>
      asked ? await deskRequest<LeadPage>(path, { signal }) : null,
  );
  return asked ? (read.value ?? null) : null;
}
