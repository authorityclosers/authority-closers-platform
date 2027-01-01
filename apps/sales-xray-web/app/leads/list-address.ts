"use client";

/**
 * The list in Leads' address: what an address says of it, and the one way the
 * page writes its own (23 Dec 2026).
 */

import { useEffect } from "react";

import { OVERLAY_DEPTH_KEY } from "../ui/back-close";
import { onWorkspaceChange } from "../workspace-change";

/**
 * The words that say which list shows. Everything else an address may carry
 * (?lead=, ?import=, ?nudge=, ?app=, a layout) opens something over the list,
 * or nothing at all, and says nothing of the list itself.
 */
const LIST_WORDS = [
  "tab",
  "stage",
  "pipeline",
  "who",
  "seller",
  "q",
  "side",
  "view",
  "step",
  "when",
  "source",
  "interest",
  "catalogue",
  "campaign",
  "ad_set",
  "ad",
  "form",
  "page",
  "import_batch",
  "due",
  "contact",
  "created",
  "since",
  "until",
  "moved",
  "moved_from",
  "moved_to",
  "call_permit",
  "whatsapp_permit",
  "test",
  "tag",
  "sort",
  "order",
] as const;

/** Only what this address says of the list; "" when that is nothing. */
export function listWords(address: string): string {
  const all = new URLSearchParams(address);
  const kept = new URLSearchParams();
  for (const word of LIST_WORDS) {
    const value = all.get(word);
    if (value) kept.set(word, value);
  }
  return kept.toString();
}

/**
 * Names one of the page's own history entries. A sheet or lead opened over it
 * copies the entry's state, this name with it (back-close.ts), so what is
 * picked there finds its way to that entry, and to no other that happens to
 * show the same list.
 */
const LIST_ENTRY_KEY = "sxListEntry";

function entryState(): Record<string, unknown> {
  const state: unknown = window.history.state;
  return state && typeof state === "object"
    ? (state as Record<string, unknown>)
    : {};
}

function entryName(): string {
  const name = entryState()[LIST_ENTRY_KEY];
  return typeof name === "string" ? name : "";
}

/** Whether the current history entry is an open overlay's own (back-close). */
export function onOverlayEntry(): boolean {
  const depth = entryState()[OVERLAY_DEPTH_KEY];
  return typeof depth === "number" && depth > 0;
}

/** A path as it stands, or with the slash the phone apps' pages end in. */
const isHere = (path: string) => {
  const bare = (value: string) => value.replace(/(.)\/$/, "$1");
  return bare(window.location.pathname) === bare(path);
};

/**
 * This list on the current entry; a lead open beside it stays in the address.
 * The entry keeps its marks, and the router hears of it (Next puts its own mark
 * back, and takes an address that comes with it for its own): what follows the
 * address, the side list or a link to the list it said before, stays right.
 */
function sayHere(href: string) {
  const said = new URLSearchParams(href.split("?")[1]);
  const { pathname, search } = window.location;
  const lead = new URLSearchParams(search).get("lead");
  if (lead) said.set("lead", lead);
  const query = said.toString();
  window.history.replaceState(
    { ...entryState(), __NA: undefined },
    "",
    query ? `${pathname}?${query}` : pathname,
  );
}

/**
 * The last pick made over each of the page's entries, by the entry's name, until
 * that entry says it. Kept here and not by the page: Leads left with a lead or a
 * sheet open is drawn anew on the way back (kept-tabs.tsx).
 */
const waiting = new Map<string, string>();

/** The pick this entry has yet to say; nothing where it says it already. */
function owed(): string | null {
  const href = waiting.get(entryName());
  if (href === undefined) return null;
  const [path, words = ""] = href.split("?");
  return isHere(path) && listWords(words) !== listWords(window.location.search)
    ? href
    : null;
}

/** An entry comes on screen: it says the pick. */
function arrive() {
  const href = owed();
  if (href !== null) sayHere(href);
}

/** The page's own entry says it now: nothing waits for it any more. */
function settle() {
  if (onOverlayEntry()) return;
  arrive();
  waiting.delete(entryName());
}

let listening = false;
function listen() {
  if (listening) return;
  listening = true;
  // Ahead of the router's own listener where the browser asks capture first.
  // Chrome calls a window's listeners as they were added: see pickFollows.
  window.addEventListener("popstate", arrive, true);
  // After the sheet's own close, which hears the same Back.
  window.addEventListener("popstate", () => window.setTimeout(settle, 0));
}

/**
 * Whether the router read `address` off an entry that has yet to say the pick
 * made over it. The pick's own address follows in the same moment, so this one
 * is no wish for another list.
 */
export function pickFollows(address: string): boolean {
  return (
    owed() !== null && listWords(address) === listWords(window.location.search)
  );
}

/**
 * Writes the list's address in place. An open sheet (or lead) stands on an
 * entry of its own above the page's (back-close.ts), which goes as it closes,
 * with whatever was written on it: so what is picked there is written on that
 * entry, and waits for the ones under it. Each says it the moment a close lands
 * there: an entry's old words would come back as a link to another list, and
 * take the pick off the screen (23 Dec 2026).
 */
export function writeListAddress(href: string) {
  if (onOverlayEntry()) {
    waiting.set(entryName(), href);
    sayHere(href);
    return;
  }
  waiting.delete(entryName());
  window.history.replaceState(null, "", href);
}

// The words another company's list left in the address: the switch happened on
// Leads, which then opens anew for this one.
let lastCompanys: string | null = null;
onWorkspaceChange((_reread, stage) => {
  if (stage !== "arrived") return;
  const { pathname, search } = window.location;
  lastCompanys = /^\/leads\/?$/.test(pathname) ? listWords(search) : null;
});

/** Whether `address` is still the last company's, not a link to a list here. */
export const isLastCompanys = (address: string) =>
  !!lastCompanys && lastCompanys === listWords(address);

/** This company's Leads is on screen: from here on an address is its own. */
export const addressIsOurs = () => {
  lastCompanys = null;
};

/** A pick is on screen, and the entry it was made on has yet to say it. */
export const listAddressWaits = () => waiting.has(entryName());

/**
 * Leads is on screen, and the router has drawn `address`: its entry gets a name,
 * and hears of the picks made over it.
 */
export function useListAddress(address: string) {
  useEffect(listen, []);
  useEffect(settle, [address]);
  // Every draw: a link to the list already open takes the entry's name off.
  useEffect(() => {
    if (onOverlayEntry() || entryName()) return;
    const name = Math.random().toString(36).slice(2);
    window.history.replaceState(
      { ...entryState(), [LIST_ENTRY_KEY]: name },
      "",
    );
    // Whatever was picked over an entry without a name belongs to the past.
    waiting.delete("");
  });
}
