/**
 * The one calm line at the top of Calls (after-call spec S5/S6, 11 Dec 2026):
 * the newest of your own calls whose report is being made ("Sunil Patil's
 * report · ready in about 2 min"), turning into "Sunil Patil's report is ready
 * · Open" when it is. No pop-up: the bell, its banner and the push already say
 * it once. A ready line stays 10 minutes from the call (or from when this page
 * saw it turn ready), and goes once it is opened.
 */

import type { CallReady } from "./ready-state";

/** How long "… report is ready" stays at the top. */
export const READY_LINE_MS = 10 * 60_000;

export type StripCall = Readonly<{
  id: string;
  /** Its lead's name, or null when no lead names the call. */
  name: string | null;
  createdMs: number;
  durationSeconds: number;
  /** Whose call, when it isn't yours (an owner's view of the team). */
  owner: string | null;
  report?: CallReady | null;
}>;

export type Strip<T extends StripCall = StripCall> = Readonly<{
  call: T;
  kind: "reading" | "ready";
}>;

/** What this tab saw: reports being made, when each turned ready, the lines opened. */
const seenReading = new Set<string>();
const readySince = new Map<string, number>();
const opened = new Set<string>();
let lastLook = 0;

/**
 * Notes a list as it arrives (never while drawing): which reports are being
 * made, and the moment one of them is seen ready.
 */
export function noteCalls(calls: readonly StripCall[], at: number) {
  lastLook = Math.max(lastLook, at);
  for (const call of calls) {
    const state = call.report?.state;
    if (state === "reading") seenReading.add(call.id);
    else if (
      state === "ready" &&
      seenReading.has(call.id) &&
      !readySince.has(call.id)
    )
      readySince.set(call.id, at);
  }
}

/** When the list was last noted (the strip's "now" until a timer says later). */
export function lastNoted(): number {
  return lastLook;
}

/** "Open" was tapped: this call's line doesn't come back. */
export function openedStrip(id: string) {
  opened.add(id);
}

/** For tests: forget what this tab saw. */
export function forgetStrip() {
  seenReading.clear();
  readySince.clear();
  opened.clear();
  lastLook = 0;
}

/** Until when a ready call's line stays, or null when it never shows. */
export function readyUntil(call: StripCall): number | null {
  if (call.report?.state !== "ready" || !call.report.id || opened.has(call.id))
    return null;
  const since = readySince.get(call.id);
  return Math.max(call.createdMs, since ?? 0) + READY_LINE_MS;
}

/**
 * The call the line is about: the newest of your own calls (newest first in
 * `calls`) whose report is being made, or that is ready and still fresh.
 */
export function pickStrip<T extends StripCall>(
  calls: readonly T[],
  now: number,
): Strip<T> | null {
  for (const call of calls) {
    if (call.owner || !call.report) continue;
    if (call.report.state === "reading") return { call, kind: "reading" };
    const until = readyUntil(call);
    if (until !== null && now < until) return { call, kind: "ready" };
  }
  return null;
}

/** "Sunil Patil's report", "Your call's report". */
export function stripName(call: Pick<StripCall, "name">): string {
  return call.name ? `${call.name}'s report` : "Your call's report";
}

/**
 * How far along a report being made is, from the call's upload to its
 * estimate: a thin bar, never a list of steps.
 */
export function stripShare(
  call: Pick<StripCall, "createdMs" | "report">,
  now: number,
): number {
  const left = call.report?.etaSeconds;
  if (left === null || left === undefined) return 0;
  const spent = Math.max(0, (now - call.createdMs) / 1000);
  return spent + left > 0 ? spent / (spent + left) : 0;
}
