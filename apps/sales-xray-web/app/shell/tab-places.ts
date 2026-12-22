/**
 * The phone's five tabs, left to right, and what the app knows about each
 * while it is open: the address it was left on, whether it can be shown
 * without waiting (its screen is still mounted, or its code and layout are
 * already here), and the place on the page to give back.
 */

export const TAB_PLACES = [
  "/dashboard",
  "/leads",
  "/ask-dipak",
  "/analysis/calls",
  "/growth",
] as const;

export type TabPlace = (typeof TAB_PLACES)[number];

/** The tab an address is, or null: a page under a tab (a call's report) or
 *  any other place is not a tab. */
export function tabPlaceOf(
  pathname: string | null | undefined,
): TabPlace | null {
  const route = pathname?.replace(/\/$/, "") ?? "";
  return TAB_PLACES.find((place) => place === route) ?? null;
}

/**
 * One-time words in an address: a lead opened over the list, a form asked
 * for. Tapping the tab again opens its list, not the same card.
 */
const ONE_TIME = [
  "lead",
  "add",
  "import",
  "report",
  "after_call",
  "invite",
  "theme",
] as const;

/** Whether a tab left on this address comes back as it was when tapped. */
export function keepsAddress(url: string): boolean {
  if (url.includes("#")) return false;
  const query = url.split("?")[1];
  if (!query) return true;
  const params = new URLSearchParams(query);
  return !ONE_TIME.some((name) => params.has(name));
}

let kept: ReadonlySet<TabPlace> = new Set();

/** The tabs still mounted (kept-tabs.tsx) that a tap brings back. */
export function setKeptTabs(places: Iterable<TabPlace>) {
  kept = new Set(places);
}

// Places whose code and layout the app has asked for in full
// (route-prefetch.ts), with the moment it did.
const asked = new Map<string, number>();
/** The least time a full prefetch needs before a tap can count on it. */
const ARRIVES_MS = 1_200;

export function markPlaceAsked(pathname: string, now = Date.now()) {
  if (!asked.has(pathname)) asked.set(pathname, now);
}

/** True when a tap on this place needs nothing from the server first. */
export function placeReady(pathname: string, now = Date.now()): boolean {
  const place = tabPlaceOf(pathname);
  if (place && kept.has(place)) return true;
  const at = asked.get(place ?? pathname);
  return at !== undefined && now - at >= ARRIVES_MS;
}

let giveBack: (() => void) | null = null;

/** A kept tab is on screen again: how to put its scroll back. */
export function offerScroll(restore: () => void) {
  giveBack = restore;
}

/** Puts the shown tab's scroll back, once. False: a new screen, no place.
 *  With Back the browser scrolls too, just after the page is drawn, to the
 *  place it kept for the address: that was taken with the next screen's outline
 *  up, at or near the top. The tab's own place then follows in the same frame. */
export function restoreScroll(back = false): boolean {
  const restore = giveBack;
  giveBack = null;
  restore?.();
  if (restore && back) window.requestAnimationFrame(restore);
  return restore !== null;
}

/** Tests: nothing mounted, nothing asked, nothing to give back. */
export function forgetPlacesForTests() {
  kept = new Set();
  asked.clear();
  giveBack = null;
}
