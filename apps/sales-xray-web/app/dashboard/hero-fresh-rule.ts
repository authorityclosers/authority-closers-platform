/**
 * The people nobody has called yet, for "New people" on top of Home: the one
 * who came last is called first.
 */
import { displayName } from "../display-name";
import { ago, type LeadRow } from "../leads/leads-client";
import { CLOSEST, personOf, type ClosePerson } from "./hero-closest-rule";

const DAY = 86_400_000;
const cameAt = (row: LeadRow) => row.received_at ?? row.created_at;

export const freshOf = (rows: readonly LeadRow[], most = CLOSEST): LeadRow[] =>
  rows
    .filter((row) => !row.test_data && row.stage === "new")
    .sort(
      (a, b) =>
        (Date.parse(cameAt(b)) || 0) - (Date.parse(cameAt(a)) || 0) ||
        a.lead_id.localeCompare(b.lead_id),
    )
    .slice(0, most);

/** As their card says it: where they came from, and when. */
export function freshPerson(row: LeadRow, now: Date): ClosePerson {
  const came = cameAt(row);
  const old = now.getTime() - Date.parse(came);
  return {
    ...personOf(row, now),
    waits: displayName(row.source_label ?? "") || "New lead",
    when: Number.isNaN(old) ? "Not called yet" : `Came ${ago(came, now)}`,
    alert: old > DAY,
  };
}
