"use client";

/**
 * The Leads tab's badge (UX study item 3): the Inbound To Call list's rows
 * (orchestrator, 1 Nov 2026, #9 option A: one count, the list's), red when any
 * of them is more than an hour late, teal when none is. One
 * shared reader serves the rail and the phone tab bar: it reads on open and when
 * the app or tab comes back to the front; while shown it comes with the app's one
 * question a minute (pulse.ts), or every two minutes where that has no answer.
 * The Leads page also hands over its fresh counts, so the badge never lags it.
 * It reads only while the shell says so: signed in, loaded and not under test,
 * so a signed-out visitor never sends a read (pages count their reads).
 */

import { useSyncExternalStore } from "react";

import { useWaitingChats } from "../chats/chats-badge";
import { afterFirstPaint } from "../shell/after-first-paint";
import { onWorkspaceChange, workspaceGeneration } from "../workspace-change";
import { readBadge, type Badge } from "./badge-client";
import { LeadsGlyph } from "../shell/nav-glyphs";
import { forgetPulse, onPulse, PULSE_EVERY_MS } from "./pulse";
import styles from "./leads-badge.module.css";

const EVERY_MS = 2 * 60 * 1000;
const AGAIN_MS = 20 * 1000;

let current: Badge | null = null;
let readAt = 0;
let stopPulse: (() => void) | null = null;
let reading = false;
// "Off" where Leads doesn't apply (a 403 outside an organisation): no more
// reads until the app comes back to the front or the workspace changes.
let off = false;
// The first read, waiting for the page's first paint.
let firstWait: (() => void) | null = null;
let publishedAt = 0;
const listeners = new Set<() => void>();

function emit(next: Badge | null) {
  if (next?.overdue === current?.overdue && next?.to_call === current?.to_call)
    return;
  current = next;
  listeners.forEach((listener) => listener());
}

/** The Leads page's own counts, straight after it loads. */
export function publishBadge(next: Badge): void {
  readAt = Date.now();
  publishedAt = readAt;
  emit(next);
}

function read(force = false) {
  if (off || reading || document.visibilityState !== "visible") return;
  if (!force && Date.now() - readAt < AGAIN_MS) return;
  reading = true;
  readAt = Date.now();
  // Counts for a workspace the page has left are dropped (owner bug #17).
  const asked = workspaceGeneration();
  void readBadge()
    .then((next) => {
      if (asked !== workspaceGeneration()) return;
      if (next === "off") {
        off = true;
        emit(null);
      } else {
        // Not read: it comes with the next minute's answer.
        if (!next) forgetPulse();
        emit(next);
      }
    })
    .finally(() => {
      if (asked === workspaceGeneration()) reading = false;
    });
}

// The workspace changed in place: these counts were the old workspace's.
onWorkspaceChange((reread) => {
  reading = false;
  readAt = 0;
  publishedAt = 0;
  off = false;
  emit(null);
  if (reread && listeners.size) read(true);
});

const onVisible = () => {
  off = false;
  read();
};

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    // After the page's first paint, and not at all when Leads has just handed
    // over its own counts (publishBadge): its desk already said them.
    firstWait = afterFirstPaint(() => {
      firstWait = null;
      if (listeners.size && Date.now() - publishedAt >= AGAIN_MS) read(true);
    });
    stopPulse = onPulse((pulse) => {
      if (pulse) {
        if (pulse.badge) publishBadge(pulse.badge);
      } else if (Date.now() - readAt > EVERY_MS - PULSE_EVERY_MS / 2)
        read(true);
    });
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    firstWait?.();
    firstWait = null;
    stopPulse?.();
    stopPulse = null;
    document.removeEventListener("visibilitychange", onVisible);
    window.removeEventListener("focus", onVisible);
  };
}

const snapshot = () => current;
const serverSnapshot = () => null;
/** Not live: no reads, no timer, no listeners. */
const idle = () => () => undefined;

/** The counts the badge shows: late calls, else calls due and chats that wait
 *  (also the calm desktop rail's one badge, shell/calm/calm-rail.tsx). */
export function useLeadsCounts(live: boolean, withChats: boolean) {
  const latest = useSyncExternalStore(
    live ? subscribe : idle,
    snapshot,
    serverSnapshot,
  );
  const badge = live ? latest : null;
  const waiting = useWaitingChats(live && withChats);
  const late = badge?.overdue ?? 0;
  // Late rows are To Call rows; an older server may count them apart.
  const due = Math.max(badge?.to_call ?? 0, late);
  return { late, due, waiting, count: due + waiting };
}

/**
 * What the badge says, for its link's name after the label ("Leads, 8 to
 * call, 3 late"):
 * a screen reader hears the place first, then what waits there (the test
 * robot, 31 Oct 2026: it said "3, 3 late Leads"). The badge itself is hidden.
 */
export function useLeadsBadgeWords(live: boolean, withChats = false): string {
  const { late, due, waiting } = useLeadsCounts(live, withChats);
  return [
    due ? `, ${due} to call` : "",
    late ? `, ${late} late` : "",
    waiting ? `, ${waiting} chats waiting` : "",
  ].join("");
}

/** The Leads icon with its badge, for the rail and the phone tab bar; its
    link carries the words (useLeadsBadgeWords). */
export function LeadsTabIcon({
  size = 20,
  strokeWidth,
  live,
  withChats = false,
}: {
  size?: number;
  strokeWidth?: number;
  /** Signed in, loaded and not under test; otherwise no badge and no read. */
  live: boolean;
  /** Phones: Chats lives inside Leads, so the ones that wait count here too. */
  withChats?: boolean;
}) {
  // To Call's rows and chats that wait; red when any row is late.
  const { late, count } = useLeadsCounts(live, withChats);
  return (
    <span className={styles.tabIcon}>
      <LeadsGlyph size={size} strokeWidth={strokeWidth} />
      {count ? (
        <span
          className={styles.tabBadge}
          data-tone={late ? "bad" : "accent"}
          aria-hidden="true"
        >
          {count > 99 ? "99+" : count}
        </span>
      ) : null}
    </span>
  );
}
