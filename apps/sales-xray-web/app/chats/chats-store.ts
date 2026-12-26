"use client";

/**
 * One reader of the chats list for the whole app (orchestrator's dev pass,
 * 20 Oct: the list was read in bursts and every 2-3 s per tab, on a busy
 * server). The Chats page, the desk card and the tab badges all read from
 * here, so there is never more than one read in flight:
 *
 * - when a message came or went in any chat, within 3 s (live.ts), and every
 *   15 s while a Chats screen is open and the tab is in view,
 *   every 2 minutes while only a badge shows;
 * - nothing while the tab is hidden; once on coming back or on focus, at most
 *   every 5 s;
 * - at once after a send (`refreshChats({ force: true })`).
 */

import { useEffect, useMemo, useSyncExternalStore } from "react";

import { identityOf } from "../calls-cache";
import { LeadsError } from "../leads/leads-client";
import { afterFirstPaint } from "../shell/after-first-paint";
import { forgetName, keepAnswer, refusedKept } from "../shell/kept-data";
import { useLastAnswer } from "../shell/last-answer";
import { useWorkspaceAccess } from "../workspace-access";
import { onWorkspaceChange, workspaceGeneration } from "../workspace-change";
import { readChats, type ChatList, type ChatThread } from "./chats-client";
import { watchList } from "./live";

export const PAGE_EVERY_MS = 15 * 1000;
export const BADGE_EVERY_MS = 2 * 60 * 1000;
export const MIN_GAP_MS = 5 * 1000;

export type ChatsState = {
  list: ChatList | null;
  error: LeadsError | null;
  /** Bumped by every finished read, so screens can tell a new answer. */
  version: number;
};

let state: ChatsState = { list: null, error: null, version: 0 };
/** Whose the list is, for the copy the next start of the app opens with. */
let owner: string | null = null;
export const KEPT_CHATS = "chats:list";
/** A chat with somebody who is no lead has their whole number for an address:
 *  it stays off the device. Only such chats: nothing is kept, so the next start
 *  never opens on "No chats yet". */
function keepList(list: ChatList) {
  const threads = list.threads.filter((thread) => !thread.waId);
  if (threads.length || !list.threads.length)
    keepAnswer(owner, KEPT_CHATS, { ...list, threads });
  else forgetName(owner, KEPT_CHATS);
}
const isList = (value: unknown) =>
  Array.isArray((value as ChatList).threads) &&
  (value as ChatList).threads.every((thread) => !!thread.key);
let inflight: Promise<void> | null = null;
let readAt = 0;
let timer: number | null = null;
let screens = 0;
// A 403 (Leads works only inside an organisation): the timer stops reading
// until the app comes back to the front or the workspace changes (Lead OS,
// 27 Oct 2026).
let forbidden = false;
// How far back the list looks; undefined: the last month, as every badge does.
let days: number | undefined;
// A badge's first read, waiting for the page's first paint.
let firstWait: (() => void) | null = null;
const listeners = new Set<() => void>();

const emit = () => listeners.forEach((listener) => listener());
const visible = () =>
  typeof document === "undefined" || document.visibilityState === "visible";

/** Read the list now, unless a read is running or one finished moments ago. */
export function refreshChats({ force = false } = {}): Promise<void> {
  if (inflight) return inflight;
  if (!force && Date.now() - readAt < MIN_GAP_MS) return Promise.resolve();
  readAt = Date.now();
  // An answer for a workspace the page has left is dropped (owner bug #17).
  const asked = workspaceGeneration();
  const request = readChats(days)
    .then((list) => {
      if (asked !== workspaceGeneration()) return;
      state = { list, error: null, version: state.version + 1 };
      // The list every start opens with: not the longer look back.
      if (days === undefined) keepList(list);
    })
    .catch((reason: unknown) => {
      if (asked !== workspaceGeneration()) return;
      if (reason instanceof LeadsError && reason.status === 403)
        forbidden = true;
      refusedKept(owner, KEPT_CHATS, reason);
      state = {
        ...state,
        error:
          reason instanceof LeadsError
            ? reason
            : new LeadsError("Your chats didn't load. Try again.", 0),
        version: state.version + 1,
      };
    })
    .finally(() => {
      if (inflight === request) inflight = null;
      if (asked !== workspaceGeneration()) return;
      readAt = Date.now();
      emit();
    });
  inflight = request;
  return request;
}

/** A message came or went: a read that began before it doesn't count. */
const readNew = () => {
  if (forbidden) return;
  if (!inflight) return void refreshChats({ force: true });
  void inflight.then(() => refreshChats({ force: true }));
};

/** The steps "Older chats" takes; a server without them answers the same. */
const FURTHER = [90, 365];

/** Whether the list can look further back than it does. */
export const canLookBack = () => days !== FURTHER.at(-1);

/** What a look further back came to. */
export type Older = "more" | "none" | "failed";

/** Chats from before the last month too: further back until some show, or
 *  there are none. `shows`: how many of a list are on screen, so ones the
 *  filter hides are not taken for an answer. */
export async function lookBack(
  shows = (threads: ChatThread[]) => threads.length,
): Promise<Older> {
  const asked = workspaceGeneration();
  const count = () => shows(state.list?.threads ?? []);
  const had = count();
  while (canLookBack()) {
    const from = days;
    days = FURTHER.find((step) => step > (days ?? 30));
    // A read on its way asked for the shorter list.
    if (inflight) await inflight;
    await refreshChats({ force: true });
    if (asked !== workspaceGeneration()) return "more";
    if (state.error) {
      days = from;
      return "failed";
    }
    if (count() > had) return "more";
  }
  return "none";
}

// The workspace changed in place: the list was the old workspace's.
onWorkspaceChange((reread) => {
  state = { list: null, error: null, version: state.version + 1 };
  inflight = null;
  readAt = 0;
  forbidden = false;
  days = undefined;
  emit();
  if (reread && listeners.size) void refreshChats({ force: true });
});

function schedule() {
  if (timer !== null) window.clearTimeout(timer);
  timer = null;
  if (!listeners.size) return;
  timer = window.setTimeout(
    () => {
      if (visible() && !forbidden) void refreshChats({ force: true });
      schedule();
    },
    screens > 0 ? PAGE_EVERY_MS : BADGE_EVERY_MS,
  );
}

const onBack = () => {
  if (!visible()) return;
  forbidden = false;
  void refreshChats();
};

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    const stale = () => !state.list || Date.now() - readAt > PAGE_EVERY_MS;
    // A Chats screen reads at once; a badge after the page's first paint.
    if (screens > 0) {
      if (stale()) void refreshChats();
    } else
      firstWait = afterFirstPaint(() => {
        firstWait = null;
        if (listeners.size && stale()) void refreshChats();
      });
    schedule();
    document.addEventListener("visibilitychange", onBack);
    window.addEventListener("focus", onBack);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    firstWait?.();
    firstWait = null;
    if (timer !== null) window.clearTimeout(timer);
    timer = null;
    document.removeEventListener("visibilitychange", onBack);
    window.removeEventListener("focus", onBack);
  };
}

const snapshot = () => state;
const serverSnapshot = (): ChatsState => ({
  list: null,
  error: null,
  version: 0,
});
const SERVER = serverSnapshot();
const idle = () => () => undefined;

/**
 * The shared list. `screen` marks a Chats screen (15 s); badges leave it off
 * (2 minutes). `live` false reads nothing (signed out, loading, under test).
 */
export function useChats({
  live,
  screen = false,
}: {
  live: boolean;
  screen?: boolean;
}): ChatsState {
  useEffect(() => {
    if (!live || !screen) return;
    screens += 1;
    schedule();
    const unwatch = watchList(readNew);
    return () => {
      unwatch();
      screens -= 1;
      schedule();
    };
  }, [live, screen]);
  const who = identityOf(useWorkspaceAccess()?.context);
  useEffect(() => {
    if (live) owner = who;
  }, [live, who]);
  const now = useSyncExternalStore(
    live ? subscribe : idle,
    snapshot,
    () => SERVER,
  );
  // A Chats screen opens with the list as it stood last; a badge waits for the
  // real count.
  const { last } = useLastAnswer<ChatList>(
    live && screen ? KEPT_CHATS : null,
    isList,
  );
  return useMemo(
    () =>
      now.list || !last || [403, 404].includes(now.error?.status ?? 0)
        ? now
        : { ...now, list: last },
    [now, last],
  );
}

/** For tests: forget everything read so far. */
export function resetChatsStore(): void {
  if (timer !== null) window.clearTimeout(timer);
  timer = null;
  state = { list: null, error: null, version: 0 };
  inflight = null;
  readAt = 0;
  screens = 0;
  forbidden = false;
  days = undefined;
  owner = null;
}
