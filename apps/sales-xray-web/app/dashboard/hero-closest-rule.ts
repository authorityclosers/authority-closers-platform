/**
 * Who is nearest to buying, for Home's "Six closest people" (25 Dec 2026).
 *
 * They come from the two stages that "Can still come" counts (money-math.ts):
 * Interested and Follow-up, on the lead type Home shows, no test lead. That
 * list has no order of its own but the newest first, so the order is this one
 * rule, `closeness`, out of 100:
 *
 *  - the stage: Interested 40, Follow-up 0;
 *  - the last talk: today or yesterday 30, within 3 days 24, a week 14, two
 *    weeks 6; quiet for more than a month takes 40 away;
 *  - what was promised next: today or tomorrow 30, late by up to 3 days 26
 *    (they wait for us), within a week 18, later 8, late for longer 4.
 *
 * As many points: who was talked to last, then the older id, so the order is
 * the same on every opening.
 */
import { displayName } from "../display-name";
import type { LeadRow } from "../leads/leads-client";
import { noonOf } from "./home-day";

/** How many stand on the arc. */
export const CLOSEST = 6;

export type ClosePerson = {
  id: string;
  revision: number;
  name: string;
  /** What they asked about and where, at most two short parts. */
  about: string;
  /** What they wait for: the promise in the seller's words, else their stage. */
  waits: string;
  /** "Was due yesterday", "Due today, 4:30 pm", "2 days quiet". */
  when: string;
  /** Asks for a hand now: a promise is past, or two days without a word. */
  alert: boolean;
  seller: { id: string; name: string } | null;
  /** There is a number to call and to write to. */
  reach: boolean;
};

const IST_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" });
const IST_TIME = new Intl.DateTimeFormat("en-IN", {
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
  timeZone: "Asia/Kolkata",
});

/** Whole days in India from `now` to `at`: -1 yesterday, 1 tomorrow; null for
 *  no time, or one that can't be read. */
export function daysTo(
  at: string | null | undefined,
  now: Date,
): number | null {
  const time = at ? Date.parse(at) : NaN;
  if (Number.isNaN(time)) return null;
  const noon = (date: Date) => noonOf(IST_DAY.format(date)).getTime();
  return Math.round((noon(new Date(time)) - noon(now)) / 86_400_000);
}

const isLate = (row: LeadRow, now: Date) =>
  Boolean(row.next_action_at && Date.parse(row.next_action_at) < now.getTime());

/** Higher is nearer to buying: the rule above. */
export function closeness(row: LeadRow, now: Date): number {
  let points = row.stage === "interested" ? 40 : 0;
  const talked = daysTo(row.last_contact_at, now);
  if (talked !== null) {
    const quiet = Math.max(0, -talked);
    if (quiet <= 1) points += 30;
    else if (quiet <= 3) points += 24;
    else if (quiet <= 7) points += 14;
    else if (quiet <= 14) points += 6;
    else if (quiet > 31) points -= 40;
  }
  const next = daysTo(row.next_action_at, now);
  if (next !== null) {
    if (next < -3) points += 4;
    else if (next < 0) points += 26;
    else if (next <= 1) points += 30;
    else if (next <= 7) points += 18;
    else points += 8;
  }
  return points;
}

/** The nearest first; a lead both reads bring counts once. */
export function closestOf(
  rows: readonly LeadRow[],
  now: Date,
  most = CLOSEST,
): LeadRow[] {
  const talked = (row: LeadRow) => Date.parse(row.last_contact_at ?? "") || 0;
  return [...new Map(rows.map((row) => [row.lead_id, row])).values()]
    .filter(
      (row) =>
        !row.test_data &&
        (row.stage === "interested" || row.stage === "follow_up"),
    )
    .sort(
      (a, b) =>
        closeness(b, now) - closeness(a, now) ||
        talked(b) - talked(a) ||
        a.lead_id.localeCompare(b.lead_id),
    )
    .slice(0, most);
}

/** The time that matters most about them, in a few words. */
export function whenOf(
  row: LeadRow,
  now: Date,
): { when: string; alert: boolean } {
  const next = daysTo(row.next_action_at, now);
  if (isLate(row, now) && next !== null)
    return {
      when:
        next === 0
          ? "Was due today"
          : next === -1
            ? "Was due yesterday"
            : `${-next} days late`,
      alert: true,
    };
  if (next === 0)
    return {
      when: `Due today, ${IST_TIME.format(new Date(row.next_action_at!))}`,
      alert: false,
    };
  const talked = daysTo(row.last_contact_at, now);
  if (talked === null)
    return {
      when: next === 1 ? "Due tomorrow" : "Not talked yet",
      alert: false,
    };
  const quiet = Math.max(0, -talked);
  if (quiet === 0) return { when: "Talked today", alert: false };
  if (quiet === 1) return { when: "Talked yesterday", alert: false };
  return { when: `${quiet} days quiet`, alert: true };
}

/** A lead as its card says it. */
export function personOf(row: LeadRow, now: Date): ClosePerson {
  const words = (text: string | null | undefined) =>
    (text ?? "").replace(/\s+/g, " ").trim();
  return {
    id: row.lead_id,
    revision: row.revision,
    name: displayName(row.name) || "No name",
    about: [words(row.interest) || words(row.company), words(row.city)]
      .filter(Boolean)
      .join(", "),
    waits: words(row.next_action_note) || words(row.stage_label),
    ...whenOf(row, now),
    seller:
      row.owner_person_id && row.owner_name
        ? { id: row.owner_person_id, name: displayName(row.owner_name) }
        : null,
    reach: hasNumber(row),
  };
}

/** Somebody can be called: they have a number. */
export const hasNumber = (row: LeadRow): boolean =>
  Boolean(row.phone_last4 || row.phone);

/** What a button calls them: "Ashwini", "Dr. Arun"; nothing for a name too long
 *  for it. */
export function firstName(name: string): string {
  const [first = "", second = ""] = name.split(" ");
  const said = /^(?:dr|mr|mrs|ms|prof|adv|shri|smt|er|ca)\.?$/i.test(first)
    ? `${first} ${second}`.trim()
    : first;
  return said.length > 16 || /[@\d]/.test(said) ? "" : said;
}
