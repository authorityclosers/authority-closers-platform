"use client";

/**
 * Where this person is in the app, said to the server every twenty seconds while
 * it is in front: which chat is open, and a finger on the keys. It keeps AI from
 * answering while somebody writes, keeps a phone quiet about the chat on its own
 * screen, and brings back which chats need them. One small request for the whole
 * app, never one a chat; none while it is hidden or outside an organisation.
 */

import { useEffect, useSyncExternalStore } from "react";

import {
  sayHere,
  type AiChannel,
  type ChatAlert,
} from "../leads/ai-replies-client";
import { LeadsError } from "../leads/leads-client";
import { desktopInFront, onDesktopFront } from "../shell/desktop-app";
import { onWorkspaceChange, workspaceGeneration } from "../workspace-change";

export const HERE_EVERY_MS = 20 * 1000;
/** Their WhatsApp shows "typing…" for 25 seconds: said again while the keys go. */
export const TYPING_AGAIN_MS = 20 * 1000;
/** The server holds AI this long after the last sign of typing. */
export const TYPING_HOLDS_MS = 45 * 1000;
const NONE: ChatAlert[] = [];

type Place = { leadId: string; channel: AiChannel };
export type Doing = "typing" | "recording" | "choosing";

let live = 0;
let place: Place | null = null;
let doing: Doing | null = null;
/** The last key, and the last time the server heard of one. */
let keyAt = 0;
let keySaid = 0;
/** When this typing was said by a key, not by the clock. */
let typedAt = 0;
let timer: number | null = null;
let soon = false;
let asked = 0;
let off = false;
let alerts: ChatAlert[] = NONE;
/** Closed, answered or opened here: each notice only comes back as a new one. */
let done: string[] = [];
let turn: { place: Place; stamp: string } | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());

/** What still needs a look: not closed, and not the chat on screen. */
const open = (all: ChatAlert[]) => {
  const left = all.filter(
    (each) => !done.includes(each.mark) && !same(place, each),
  );
  return left.length ? left : NONE;
};
// Our own window on a computer may be put away and still count as visible.
const seen = () => document.visibilityState === "visible" && desktopInFront();
const same = (a: Place | null, b: Place | null) =>
  a?.leadId === b?.leadId && a?.channel === b?.channel;

function say(front: boolean) {
  if (off || (!live && front)) return;
  const at = place;
  const mine = ++asked;
  const generation = workspaceGeneration();
  keySaid = Date.now();
  sayHere(
    { front, ...(at ?? {}), ...(at && doing && front ? { doing } : {}) },
    !front,
  )
    .then((now) => {
      if (mine !== asked || generation !== workspaceGeneration() || !front)
        return;
      alerts = open(Array.isArray(now?.alerts) ? now.alerts : NONE);
      if (at && now?.turn) turn = { place: at, stamp: now.turn };
      emit();
    })
    .catch((reason: unknown) => {
      // No Leads here, or an older server: quiet until the workspace changes.
      if (
        generation === workspaceGeneration() &&
        reason instanceof LeadsError &&
        [403, 404, 405].includes(reason.status)
      )
        off = true;
    });
}

/** Several things that change in one moment are one request. */
function sayNow() {
  if (soon) return;
  soon = true;
  queueMicrotask(() => {
    soon = false;
    if (live && seen()) say(true);
  });
}

function tick() {
  if (!seen()) return;
  if (doing === "typing") {
    if (Date.now() - keyAt >= TYPING_HOLDS_MS) doing = null;
    // Nothing typed since: saying it again would hold AI longer than it should.
    else if (keyAt <= keySaid) return;
  }
  say(true);
}

const onSeen = () => (seen() ? sayNow() : say(false));

let unfollow: (() => void) | null = null;

/** From now on, until the returned stop. */
export function startHere(): () => void {
  live += 1;
  if (live > 1) return stop;
  off = false;
  timer = window.setInterval(tick, HERE_EVERY_MS);
  document.addEventListener("visibilitychange", onSeen);
  unfollow = onDesktopFront(onSeen);
  sayNow();
  return stop;
}
function stop() {
  live -= 1;
  if (live) return;
  if (timer !== null) window.clearInterval(timer);
  timer = null;
  document.removeEventListener("visibilitychange", onSeen);
  unfollow?.();
  unfollow = null;
  alerts = NONE;
  turn = null;
}

/** The app is open and signed in: say so, for as long as this is mounted. */
export function useHere(on: boolean): void {
  useEffect(() => {
    if (!on) return;
    return startHere();
  }, [on]);
}

/** This chat is on screen; it returns what takes it away again. */
export function standIn(leadId: string, channel: AiChannel): () => void {
  const here: Place = { leadId, channel };
  if (!same(place, here)) {
    place = here;
    doing = null;
    turn = null;
    for (const each of alerts) if (same(here, each)) closeAlert(each.mark);
    sayNow();
  }
  return () => {
    if (!same(place, here)) return;
    place = null;
    doing = null;
    turn = null;
    sayNow();
  };
}

/** Every key, a recording, a file being picked; null once the box is empty. */
export function showDoing(what: Doing | null): void {
  if (!place) return;
  keyAt = Date.now();
  if (
    doing === what &&
    !(what === "typing" && keyAt - typedAt >= TYPING_AGAIN_MS)
  )
    return;
  doing = what;
  if (what === "typing") typedAt = keyAt;
  sayNow();
}

/** Something about the open chat's line may be new. Not while somebody writes:
 *  saying that again without a key would hold AI longer than it should. */
export function lookAgain(): void {
  if (!doing) sayNow();
}

/** Closed, answered or opened: gone at once, not with the next answer. */
export function closeAlert(mark: string): void {
  done = [...done.filter((each) => each !== mark), mark].slice(-30);
  alerts = open(alerts);
  emit();
}

onWorkspaceChange((reread) => {
  asked += 1;
  off = false;
  alerts = NONE;
  turn = null;
  emit();
  if (live && reread) sayNow();
});

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** For a look outside the screen (tests). */
export const alertsNow = () => alerts;

/** The chats that need this person, the newest first. */
export const useChatAlerts = (): ChatAlert[] =>
  useSyncExternalStore(
    subscribe,
    () => alerts,
    () => NONE,
  );

/** Changes whenever the open chat's line or its ready answer has something new. */
export const useTurnStamp = (leadId: string, channel: AiChannel) =>
  useSyncExternalStore(
    subscribe,
    () => (same(turn?.place ?? null, { leadId, channel }) ? turn!.stamp : null),
    () => null,
  );

/** For tests: nobody is anywhere. */
export function resetHere(): void {
  done = [];
  if (timer !== null) window.clearInterval(timer);
  document.removeEventListener("visibilitychange", onSeen);
  unfollow?.();
  unfollow = null;
  timer = null;
  live = 0;
  asked += 1;
  place = null;
  doing = null;
  off = false;
  soon = false;
  typedAt = 0;
  alerts = NONE;
  turn = null;
}
