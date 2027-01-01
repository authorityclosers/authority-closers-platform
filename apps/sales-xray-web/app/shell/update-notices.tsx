"use client";

/**
 * What the bell has just received, as a light notice: a report ready, a lead
 * given to you, a paused analysis, an invite, or what's new. Since 27 Oct
 * 2026 it is the top banner (ui/alerts.tsx, work that needs the seller), not
 * a corner card: the bottom corner is for app problems only, so the two never
 * share it (orchestrator for the owner). The banner leaves by itself and the
 * line stays unread in the bell, the full list. One banner at a time: the
 * newest event, once per event on this device.
 */

import { useEffect, useRef } from "react";

import { clearAlert, raiseAlert } from "../ui/alerts";
import {
  claimUpdateCard,
  eligibleEvents,
  eligibleUpdate,
} from "./update-card-rules";
import {
  isRelativeUpdateHref,
  parseNotifications,
  serverNow,
  type UpdateNotification,
} from "./updates-client";
import type { useShellUpdates } from "./updates-store";
import { recentAge } from "./calm/recents";
import { ringNewLead } from "./new-lead-ring";
import type { SxEventId } from "../sounds/library";
import { playEvent } from "../sounds/player";
import { newsUntold } from "../updates/arrival";
import { ownRelease } from "../updates/use-app-updates";

type Updates = Omit<ReturnType<typeof useShellUpdates>, "refresh">;

/** How long the banner stays; the bell keeps the line. */
export const ACTIVITY_BANNER_MS = 8_000;

const VERB: Record<UpdateNotification["kind"], string> = {
  report_ready: "Open report",
  lead_assigned: "Open lead",
  lead_new: "Open lead",
  analysis_paused: "See why",
  invite_received: "Open invite",
  bug_solved: "Open",
  founders_brain: "Read",
  task_given: "Open tasks",
  ai_reply: "Open lead",
  whatsapp_template: "Open",
  payment: "Open",
  updates: "What's new",
};

/** The team's question to the founder is one to answer, not to read. */
const verbOf = (event: Pick<UpdateNotification, "kind" | "href">) =>
  event.kind === "founders_brain" && event.href?.includes("ask=asks")
    ? "Answer"
    : VERB[event.kind];

/**
 * The library moment each bell line sounds as (round-2 board 4, 20 Nov 2026);
 * a new lead rings through ringNewLead; What's new and Founders Brain stay
 * quiet (news to read, not work that waits).
 */
export const LINE_SOUND: Partial<
  Record<UpdateNotification["kind"], SxEventId>
> = {
  report_ready: "sx.report_ready",
  lead_assigned: "sx.new_lead",
  analysis_paused: "sx.upload_failed",
  invite_received: "sx.new_message",
  bug_solved: "sx.new_message",
  task_given: "sx.new_message",
  ai_reply: "sx.new_message",
  whatsapp_template: "sx.new_message",
  payment: "sx.payment",
};

const POPPED_KEY = "sx-activity-popped";
const popped = new Set<string>();

/** The events this device has already shown a banner for, oldest first. */
function keptPopped(): string[] {
  try {
    const kept = JSON.parse(
      window.localStorage.getItem(POPPED_KEY) ?? "[]",
    ) as unknown;
    return Array.isArray(kept)
      ? kept.filter((id): id is string => typeof id === "string")
      : [];
  } catch {
    return [];
  }
}

/** Whether this event's banner already showed on this device. */
const poppedBefore = (id: string) =>
  popped.has(id) || keptPopped().includes(id);

/**
 * Adds to the list this device keeps, never replaces it. Writing only what
 * this page had shown emptied the list at every second page load, so one lead
 * came back as "New lead · now" for hours (live app, 18 Dec 2026).
 */
function rememberPopped(ids: readonly string[]) {
  if (!ids.length) return;
  ids.forEach((id) => popped.add(id));
  try {
    window.localStorage.setItem(
      POPPED_KEY,
      JSON.stringify([...new Set([...keptPopped(), ...ids])].slice(-50)),
    );
  } catch {
    // A private window keeps nothing: memory still stops a second banner.
  }
}

/** The mounted bell's account and workspace, its way to open a line, and the
    banners it has up (to clear once read or gone). */
type Raiser = Readonly<{
  contextKey: string;
  openEvent: (href: string) => void;
  active: Set<string>;
}>;
let raiser: Raiser | null = null;

/** How long ago it came ("now", "5h ago"); nothing for a time it can't read. */
function cameWhen(createdAt: string): string | undefined {
  const at = Date.parse(createdAt);
  if (Number.isNaN(at)) return undefined;
  const age = recentAge(at, serverNow());
  return age === "now" ? age : `${age} ago`;
}

/** The newest of these lines not shown on this device yet; the others wait in
    the bell, and none of them pops later. */
function raiseNewest(to: Raiser, entries: readonly UpdateNotification[]) {
  const fresh = eligibleEvents(entries, serverNow()).filter(
    (event) => !poppedBefore(`${to.contextKey}:${event.id}`),
  );
  rememberPopped(fresh.map((event) => `${to.contextKey}:${event.id}`));
  const event = fresh[0];
  if (!event) return;
  const id = `event:${to.contextKey}:${event.id}`;
  to.active.add(id);
  const href = event.href;
  // A new lead that came in by itself rings and, in a background tab, pops on
  // the computer (owner, 17 Nov 2026).
  if (event.kind === "lead_new")
    ringNewLead(event.id, event.title, event.body, () => {
      if (isRelativeUpdateHref(href)) to.openEvent(href);
    });
  else {
    // Every other line plays the sound picked for its moment.
    const sound = LINE_SOUND[event.kind];
    if (sound) playEvent(sound);
  }
  raiseAlert({
    id,
    level: "normal",
    title: event.title,
    message: event.body,
    when: cameWhen(event.created_at),
    timeout: ACTIVITY_BANNER_MS,
    ...(isRelativeUpdateHref(href)
      ? { action: { label: verbOf(event), run: () => to.openEvent(href) } }
      : {}),
  });
}

/**
 * Bell lines a page already holds before the bell's own first read, which
 * waits until the page is 3 s old: raised now by the bell's rules, so that read
 * finds them shown (QA robot 10572d93, 1 Nov 2026: Leads' "<name> is your lead
 * now" line arrived at 3.2 s and pushed Leads down 52 px). The entries are
 * /v1/notifications lines; anything that is not one raises nothing, and so does
 * a call before the shell's bell is ready.
 */
export function raiseNotificationLines(entries: unknown) {
  if (!raiser) return;
  let lines: UpdateNotification[];
  try {
    lines = parseNotifications({
      notifications: entries,
      unread_count: 0,
    }).notifications;
  } catch {
    return;
  }
  raiseNewest(raiser, lines);
}

export function UpdateNotices({
  updates,
  contextKey,
  openNews,
  openEvent,
}: {
  updates: Updates;
  contextKey: string | null;
  openNews: () => void;
  openEvent: (href: string) => void;
}) {
  const active = useRef(new Set<string>());
  useEffect(() => {
    const ids = active.current;
    return () => {
      ids.forEach(clearAlert);
      ids.clear();
    };
  }, [contextKey]);
  // Lines a page raises early share this bell's account, banners and memory.
  useEffect(() => {
    if (!contextKey) return;
    const mine: Raiser = { contextKey, openEvent, active: active.current };
    raiser = mine;
    return () => {
      if (raiser === mine) raiser = null;
    };
  }, [contextKey, openEvent]);

  useEffect(() => {
    if (!contextKey) return;
    const note = eligibleUpdate(updates.notes);
    let storage: Storage | null = null;
    try {
      storage = window.sessionStorage;
    } catch {}
    // A new version's own pop-up tells its news; never both (24 Dec 2026).
    if (note && newsUntold(note, ownRelease()) && claimUpdateCard(storage)) {
      const id = `update:${contextKey}:${note.key}`;
      active.current.add(id);
      raiseAlert({
        id,
        level: "normal",
        title: note.title,
        message: note.items[0],
        action: { label: VERB.updates, run: openNews },
        timeout: ACTIVITY_BANNER_MS,
      });
    }
    raiseNewest(
      { contextKey, openEvent, active: active.current },
      updates.notifications,
    );
    for (const item of updates.notes.filter((n) => n.seen)) {
      const id = `update:${contextKey}:${item.key}`;
      clearAlert(id);
      active.current.delete(id);
    }
    for (const item of updates.notifications.filter((n) => n.read)) {
      const id = `event:${contextKey}:${item.id}`;
      clearAlert(id);
      active.current.delete(id);
    }
    // A line gone from the bell takes its banner too, as a read one does (QA
    // robot bbc3aca3, 1 Nov 2026: a lead given to someone else or deleted).
    // Only from a list that loaded: one that failed proves nothing gone.
    if (updates.notifications_status !== "ready") return;
    const listed = new Set(
      updates.notifications.map((item) => `event:${contextKey}:${item.id}`),
    );
    for (const id of [...active.current]) {
      if (!id.startsWith(`event:${contextKey}:`) || listed.has(id)) continue;
      clearAlert(id);
      active.current.delete(id);
    }
  }, [contextKey, updates, openNews, openEvent]);
  return null;
}
