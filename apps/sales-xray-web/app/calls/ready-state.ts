/**
 * A call's report as a calls row shows it (after-call spec §6, owner 11 Dec
 * 2026: "can't tell where Swaroop's report is"). The server sends `report`,
 * `{id, state, eta_s}`, on each call row: GET /submissions?include_report=true
 * and the phone's call rows (GET /v1/lead-desk/activity). `id` is the call the
 * report opens by (null only with no recording); `eta_s` is set only while the
 * report is being made. Reports start by themselves after a call, so a row
 * only says where its report is: Open report, Ready in ~2 min, Short call or
 * No recording. "none" (not analysed) adds nothing to the row.
 */

import type { CSSProperties } from "react";

export type CallReadyState =
  | "ready"
  | "reading"
  | "short"
  | "no_recording"
  | "none";

export type CallReady = Readonly<{
  /** The call (submission) the report opens by; null with no recording. */
  id: string | null;
  state: CallReadyState;
  /** Seconds left, while the report is being made; else null. */
  etaSeconds: number | null;
}>;

const STATES: ReadonlySet<string> = new Set([
  "ready",
  "reading",
  "short",
  "no_recording",
  "none",
]);
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A row's `report`, checked: exactly `id`, `state` and `eta_s` as the contract
 * has them, else null (the caller decides whether that fails its contract).
 */
export function readCallReady(value: unknown): CallReady | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const report = value as Record<string, unknown>;
  if (
    Object.keys(report).some((key) => !["id", "state", "eta_s"].includes(key))
  )
    return null;
  const { id, state, eta_s: eta } = report;
  if (typeof state !== "string" || !STATES.has(state)) return null;
  if (id === null ? state !== "no_recording" : typeof id !== "string")
    return null;
  if (typeof id === "string" && !ID.test(id)) return null;
  if (
    eta !== undefined &&
    eta !== null &&
    (!Number.isSafeInteger(eta) || (eta as number) < 0)
  )
    return null;
  return {
    id: id as string | null,
    state: state as CallReadyState,
    etaSeconds:
      state === "reading" && typeof eta === "number" ? (eta as number) : null,
  };
}

/** Whole minutes left, rounded up; null under a minute or with no estimate. */
function minutesLeft(etaSeconds: number | null): number | null {
  if (etaSeconds === null || etaSeconds < 60) return null;
  return Math.ceil(etaSeconds / 60);
}

/** A row's chip while its report is made: "Ready in ~2 min", "Almost ready";
 *  `compact` (a narrow phone's row): "Ready ~2 min". */
export function readyInShort(
  etaSeconds: number | null,
  compact = false,
): string {
  if (etaSeconds === null) return compact ? "On its way" : "Report on its way";
  const minutes = minutesLeft(etaSeconds);
  if (minutes === null) return "Almost ready";
  return compact ? `Ready ~${minutes} min` : `Ready in ~${minutes} min`;
}

/** The same for a screen reader and the Calls strip: "Ready in about 2 min". */
export function readyInWords(etaSeconds: number | null): string {
  if (etaSeconds === null) return "Report on its way";
  const minutes = minutesLeft(etaSeconds);
  return minutes === null ? "Almost ready" : `Ready in about ${minutes} min`;
}

/** What a row's chip says for its report, or null for nothing new ("none").
 *  `compact`: the narrow phone's shorter words. */
export function readyChip(
  ready: CallReady | null | undefined,
  compact = false,
): { word: string; label: string; tone: "open" | "wait" } | null {
  switch (ready?.state) {
    case "ready":
      return ready.id
        ? { word: "Open report", label: "Open report", tone: "open" }
        : null;
    case "reading":
      return {
        word: readyInShort(ready.etaSeconds, compact),
        label: `Report: ${readyInWords(ready.etaSeconds).toLowerCase()}`,
        tone: "wait",
      };
    case "short":
      return {
        word: "Short call",
        label: "Short call, no full report",
        tone: "wait",
      };
    case "no_recording":
      return { word: "No recording", label: "No recording", tone: "wait" };
    default:
      return null;
  }
}

/**
 * The filled "Open report" look on a list's own chip (its shape and type are
 * the list's): the app's one green fill and its ink, the hero button's.
 */
export const OPEN_FILL: CSSProperties = {
  background: "var(--sx-gloss)",
  color: "var(--sx-gloss-ink)",
};

/** A row chip's other looks: grey, with its icon beside the words. */
export const WAIT_FILL: CSSProperties = {
  background: "var(--sx-sunken)",
  color: "var(--sx-ink-2)",
};

/** Words for a screen reader only (a chip whose own words are shorter). */
export const SCREEN_READER_ONLY: CSSProperties = {
  position: "absolute",
  width: 1,
  height: 1,
  overflow: "hidden",
  clip: "rect(0 0 0 0)",
  whiteSpace: "nowrap",
};

// ---- Reading again while a report is being made ---------------------------

/** The first read again comes no sooner than this. */
export const POLL_FIRST_MS = 15_000;
/** Reads never come further apart than this while a report is made. */
export const POLL_MAX_MS = 120_000;

/**
 * How long to wait before reading the list again: the report's own estimate
 * (never sooner than 15 s), then twice as long each time it is still being
 * made, up to 2 min. `tries`: reads already made while it was being made.
 */
export function pollDelay(tries: number, etaSeconds: number | null): number {
  const backoff = Math.min(
    POLL_MAX_MS,
    POLL_FIRST_MS * 2 ** Math.max(0, tries),
  );
  const estimate =
    etaSeconds === null ? 0 : Math.min(POLL_MAX_MS, etaSeconds * 1000);
  return Math.max(backoff, estimate);
}

/** The soonest estimate among reports being made; undefined when none is. */
export function soonestReading(
  reports: Iterable<CallReady | null | undefined>,
): number | null | undefined {
  let found = false;
  let soonest: number | null = null;
  for (const report of reports) {
    if (report?.state !== "reading") continue;
    if (!found) {
      found = true;
      soonest = report.etaSeconds;
    } else if (
      report.etaSeconds !== null &&
      (soonest === null || report.etaSeconds < soonest)
    )
      soonest = report.etaSeconds;
  }
  return found ? soonest : undefined;
}
