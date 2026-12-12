/**
 * To call's last desk for each identity and pipeline, kept on the same
 * shelves as Home's and Calls' answers (calls-cache.ts: memory only, keyed by
 * person, session and workspace). A return to Leads paints it at once and
 * reads again quietly, so the tab never opens on a blank outline twice
 * (orchestrator, 23 Oct 2026: the owner wants the app to feel instant).
 */
import { cachedPanel, rememberPanel } from "../calls-cache";
import { cachedLeadData, rememberLeadData } from "./list-cache";
import type { Desk } from "./leads-client";

/** `fresh`: the new desktop layout's desk (fresh leads only, ?fresh=1), kept
 *  on a shelf of its own so neither layout paints the other's. */
const shelfOf = (pipeline: string | null, fresh = false) =>
  `leads.desk:${fresh ? "fresh:" : ""}${pipeline ?? ""}`;

/** The desk this identity last read for this pipeline (null: all of them). */
export function cachedDesk(
  identity: string | null | undefined,
  pipeline: string | null,
  fresh = false,
): Desk | null {
  return (
    cachedPanel<Desk>(identity, shelfOf(pipeline, fresh)) ??
    cachedLeadData<Desk>(identity, shelfOf(pipeline, fresh))
  );
}

export function rememberDesk(
  identity: string | null | undefined,
  pipeline: string | null,
  desk: Desk,
  fresh = false,
) {
  rememberPanel(identity, shelfOf(pipeline, fresh), desk);
  rememberLeadData(identity, shelfOf(pipeline, fresh), desk);
}

/** Data and the identity that supplied it travel together, including failures. */
export type DeskSnapshot = { identity: string | null; desk: Desk | null };
export function deskFor(
  snapshot: DeskSnapshot,
  identity: string | null,
): Desk | null {
  return identity && snapshot.identity === identity ? snapshot.desk : null;
}
export function deskReadFailed(
  snapshot: DeskSnapshot,
  identity: string | null,
): DeskSnapshot {
  return snapshot.identity === identity ? snapshot : { identity, desk: null };
}
