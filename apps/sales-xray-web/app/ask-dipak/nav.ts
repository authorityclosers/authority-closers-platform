/**
 * Ask Dipak's screens live in its address (/ask-dipak?lesson=PB03), so the
 * phone's Back steps back one screen and a link can open a lesson. Moves use
 * the browser's own history (Next's router keeps its search params in step),
 * so changing screens fetches nothing.
 *
 * Back returns to the page a screen was opened from, as the phone's own Back
 * and every other page of the app do, so the history never loops. A screen
 * opened from outside leads one step up: a topic to All lessons, the rest to
 * Ask Dipak's home.
 */

import { useSyncExternalStore } from "react";

import { cameFromTheApp } from "../shell/step-back";

export const ASK_PATH = "/ask-dipak";

export type AskView =
  | Readonly<{ kind: "home" }>
  | Readonly<{ kind: "history" }>
  | Readonly<{ kind: "topics" }>
  | Readonly<{ kind: "topic"; id: string }>
  | Readonly<{ kind: "category"; id: string }>
  | Readonly<{ kind: "lesson"; id: string }>
  | Readonly<{ kind: "search" }>
  | Readonly<{ kind: "saved" }>
  /** The coaching loop's minimal screen (13 Nov 2026 meeting, section 5). */
  | Readonly<{ kind: "missions" }>
  /** Founders Brain v0: the owner's interview (founders-brain.tsx). */
  | Readonly<{ kind: "brain" }>;

export const HOME: AskView = { kind: "home" };

const ID = /^[A-Za-z0-9-]{1,16}$/;

/** The screen an address's query names; anything unknown is the home. */
export function parseView(
  params: Pick<URLSearchParams, "get"> | null | undefined,
): AskView {
  if (!params) return HOME;
  const id = (key: string) => {
    const value = params.get(key);
    return value && ID.test(value) ? value : null;
  };
  const lesson = id("lesson");
  if (lesson) return { kind: "lesson", id: lesson };
  const category = id("category");
  if (category) return { kind: "category", id: category };
  const topic = id("topic");
  if (topic) return { kind: "topic", id: topic };
  const view = params.get("view");
  if (
    view === "history" ||
    view === "topics" ||
    view === "search" ||
    view === "saved" ||
    view === "missions" ||
    view === "brain"
  )
    return { kind: view };
  return HOME;
}

export function viewHref(view: AskView): string {
  switch (view.kind) {
    case "home":
      return ASK_PATH;
    case "history":
    case "topics":
    case "search":
    case "saved":
    case "missions":
    case "brain":
      return `${ASK_PATH}?view=${view.kind}`;
    case "topic":
    case "category":
    case "lesson":
      return `${ASK_PATH}?${view.kind}=${encodeURIComponent(view.id)}`;
  }
}

/** One step up, for a screen with nothing behind it (a link, a notification). */
export const parentOf = (view: AskView): AskView =>
  view.kind === "category" ? { kind: "topics" } : HOME;

export type Move = "load" | "push" | "replace" | "pop";

/** This visit's screens, oldest first, to tell a Back from a new screen. */
let trail: string[] = [];
const trailListeners = new Set<() => void>();
const trailMoved = () => trailListeners.forEach((listener) => listener());
function subscribeTrail(listener: () => void) {
  trailListeners.add(listener);
  return () => {
    trailListeners.delete(listener);
  };
}
let pending: { href: string; move: "push" | "replace" | "restart" } | null =
  null;
/** How far each screen was scrolled when the seller left it. */
const scrolled = new Map<string, number>();

/** Search's words: kept while the seller goes to a result and back. */
let words = "";
const wordListeners = new Set<() => void>();
function setWords(next: string) {
  words = next;
  wordListeners.forEach((listener) => listener());
}
function subscribeWords(listener: () => void) {
  wordListeners.add(listener);
  return () => {
    wordListeners.delete(listener);
  };
}
export function useSearchWords(): [string, (next: string) => void] {
  return [
    useSyncExternalStore(
      subscribeWords,
      () => words,
      () => "",
    ),
    setWords,
  ];
}

/** A fresh visit: the trail starts at the screen the page opened on. */
export function startTrail(href: string) {
  trail = [href];
  pending = null;
  setWords("");
  trailMoved();
}

/**
 * The address changed (our move, Back or Forward, or a tab tap): keep the
 * trail in step and say how it moved, so the screen can scroll to the top
 * or back to where it was.
 */
export function arrive(href: string): Move {
  const move = stepTo(href);
  trailMoved();
  return move;
}
function stepTo(href: string): Move {
  if (pending && pending.href === href) {
    const { move } = pending;
    pending = null;
    if (move === "restart") {
      trail = [href];
      return "push";
    }
    if (move === "push") trail.push(href);
    else trail[Math.max(trail.length - 1, 0)] = href;
    return move;
  }
  pending = null;
  const at = trail.lastIndexOf(href);
  if (at >= 0 && at < trail.length - 1) {
    trail = trail.slice(0, at + 1);
    return "pop";
  }
  if (trail[trail.length - 1] !== href) trail.push(href);
  return "push";
}

export function rememberScroll(href: string, top: number) {
  scrolled.set(href, top);
}
export const scrollFor = (href: string): number => scrolled.get(href) ?? 0;

/** The screen in the address bar now, as viewHref writes it. */
export function currentHref(): string {
  if (window.location.pathname.replace(/\/$/, "") !== ASK_PATH) return "";
  return viewHref(parseView(new URLSearchParams(window.location.search)));
}

/** What the open screen does as it is left (it notes how far it was scrolled). */
let leaving: (() => void) | null = null;
export function onLeave(run: () => void): () => void {
  leaving = run;
  return () => {
    if (leaving === run) leaving = null;
  };
}

/** Opens a screen as a new step in the history; opening Search starts it empty, as the sample does. */
export function go(view: AskView) {
  const href = viewHref(view);
  if (view.kind === "search") setWords("");
  if (href === currentHref()) return;
  leaving?.();
  pending = { href, move: "push" };
  window.history.pushState(null, "", href);
}

/** Shows a screen in place of this one (a breadcrumb with nothing behind it). */
export function replace(view: AskView) {
  const href = viewHref(view);
  pending = { href, move: "replace" };
  window.history.replaceState(null, "", href);
}

const viewOf = (href: string) =>
  parseView(new URLSearchParams(href.split("?")[1]));

/** The address Back returns to: the screen before in this visit, else one step
 *  up; "" for a page of the app outside Ask Dipak. */
const hrefBehind = (): string =>
  trail.length > 1
    ? trail[trail.length - 2]
    : cameFromTheApp()
      ? ""
      : viewHref(parentOf(viewOf(trail[0] ?? ASK_PATH)));

/** The screen Back returns to; null for a page outside Ask Dipak. */
export function useBehind(): AskView | null {
  const href = useSyncExternalStore(subscribeTrail, hrefBehind, () => ASK_PATH);
  return href ? viewOf(href) : null;
}

/** Back: the page this one was opened from, here or elsewhere in the app. */
export function goBack(view: AskView) {
  if (trail.length > 1 || cameFromTheApp()) window.history.back();
  else replace(parentOf(view));
}

/**
 * The Ask Dipak tab tapped again: its link opens the home as a fresh start
 * (the top of the page, nothing behind it to step back to).
 */
export function restart() {
  if (currentHref() !== ASK_PATH) pending = { href: ASK_PATH, move: "restart" };
}

/** A question another screen hands to the chat: asked there as it opens. An
    empty one only opens Chat, ready to be asked. */
let toAsk: string | null = null;
export function askInChat(question: string) {
  toAsk = question;
  go(HOME);
}
/** Whether one waits, without taking it. */
export const handedAsk = (): boolean => toAsk !== null;
export function takeAsk(): string | null {
  const question = toAsk;
  toAsk = null;
  return question;
}

/** For tests: the trail as it stands. */
export const trailNow = (): readonly string[] => trail;
