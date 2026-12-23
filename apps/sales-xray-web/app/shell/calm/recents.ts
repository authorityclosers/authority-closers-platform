"use client";

// Recent: the leads, calls and pages you opened last, newest first, kept in
// this browser only (owner, desktop bench, 12 Dec 2026: "shortcuts pekssaa
// recents caamgalam raahiil ... kutthalii lead ughaddalii hoti"). Copied from
// Vitals OS's packages/ui-shell/src/recents.tsx (the owner's code) and named
// for Sales X-Ray.

import { useSyncExternalStore } from "react";

export type RecentKind = "lead" | "call" | "chat" | "page";
export type Recent = Readonly<{
  href: string;
  title: string;
  kind: RecentKind;
  at: number;
}>;

const STORAGE_KEY = "sx.recents";
const CHANGED = "sx:recents";
export const RECENT_LIMIT = 7;
const empty: readonly Recent[] = [];
let cache: { raw: string | null; list: readonly Recent[] } = {
  raw: null,
  list: empty,
};

function read(): readonly Recent[] {
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(STORAGE_KEY);
  } catch {}
  if (raw === cache.raw) return cache.list;
  let list: readonly Recent[] = empty;
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed))
      list = parsed
        .filter(
          (r): r is Recent =>
            typeof r?.href === "string" &&
            r.href.startsWith("/") &&
            typeof r?.title === "string" &&
            typeof r?.at === "number",
        )
        .slice(0, RECENT_LIMIT);
  } catch {}
  cache = { raw, list };
  return list;
}

function write(list: readonly Recent[]) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
    window.dispatchEvent(new Event(CHANGED));
  } catch {}
}

function subscribe(onChange: () => void) {
  window.addEventListener(CHANGED, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(CHANGED, onChange);
    window.removeEventListener("storage", onChange);
  };
}

export function useRecents() {
  return useSyncExternalStore(subscribe, read, () => empty);
}

/** A page's own address, whatever it was filtered by. */
const page = (href: string) => href.split(/[?#]/, 1)[0];

export function recordRecent(href: string, title: string, kind: RecentKind) {
  // A page opened again with other filters is one row, not two of one name.
  const again = (recent: Recent) =>
    recent.href === href ||
    (kind === "page" &&
      recent.kind === "page" &&
      recent.title === title &&
      page(recent.href) === page(href));
  const rest = read().filter((recent) => !again(recent));
  write(
    [{ href, title, kind, at: Date.now() }, ...rest].slice(0, RECENT_LIMIT),
  );
}

/** What an address is, for its icon in Recent. */
export function recentKind(pathname: string): RecentKind {
  if (/^\/leads\/[^/]+/.test(pathname)) return "lead";
  if (/^\/(analysis|calls)\/./.test(pathname)) return "call";
  if (pathname.startsWith("/chats")) return "chat";
  return "page";
}

export function recentAge(at: number, now = Date.now()) {
  const minutes = Math.max(0, Math.round((now - at) / 60000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 1440) return `${Math.round(minutes / 60)}h`;
  return `${Math.round(minutes / 1440)}d`;
}

/** What an element says to a reader: a name that measures itself keeps its
 *  short form beside it, hidden, and that is no part of the name. */
export function saidIn(node: Element | null): string | null {
  if (!node) return null;
  const copy = node.cloneNode(true) as Element;
  copy
    .querySelectorAll('[aria-hidden="true"]')
    .forEach((part) => part.remove());
  return (copy.textContent ?? "").replace(/\s+/g, " ").trim();
}
