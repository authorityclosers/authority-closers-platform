"use client";

/**
 * The list in Leads' address: what an address says of it, and the one way the
 * page writes its own (23 Dec 2026).
 */

import { useCallback, useEffect, useRef } from "react";

import { OVERLAY_DEPTH_KEY } from "../ui/back-close";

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

/** Whether the current history entry is an open overlay's own (back-close). */
export function onOverlayEntry(): boolean {
  const state: unknown = window.history.state;
  const depth =
    state && typeof state === "object"
      ? (state as Record<string, unknown>)[OVERLAY_DEPTH_KEY]
      : 0;
  return typeof depth === "number" && depth > 0;
}

/**
 * Writes the list's address in place. An open sheet (or lead) stands on an
 * entry of its own above the page's (back-close.ts), which goes as it closes,
 * with whatever was written on it: so what is picked there waits, and the
 * page's own entry gets it once the sheet has closed. The sheet's entry says it
 * too meanwhile, for a reload, and keeps its mark.
 *
 * `here`: the page's address, as the router has it. `waits`: a pick is on
 * screen and not yet in the page's address.
 */
export function useListAddress(here: string): {
  write: (href: string) => void;
  waits: () => boolean;
} {
  const address = useRef(here);
  useEffect(() => {
    address.current = here;
  }, [here]);
  const waiting = useRef<{ href: string; list: string } | null>(null);
  useEffect(() => {
    const settle = () => {
      const pick = waiting.current;
      if (!pick || onOverlayEntry()) return;
      waiting.current = null;
      // Only on the page it was picked on, never on the one Back went to.
      const { pathname, search } = window.location;
      if (
        pathname === pick.href.split("?")[0] &&
        listWords(search) === pick.list
      )
        window.history.replaceState(null, "", pick.href);
    };
    let timer = 0;
    // After the sheet's own close, which hears the same Back.
    const later = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(settle, 0);
    };
    window.addEventListener("popstate", later);
    // Shown again after another tab (kept-tabs): the sheet may be gone by now.
    if (waiting.current) later();
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("popstate", later);
    };
  }, []);
  const write = useCallback((href: string) => {
    if (!onOverlayEntry()) {
      waiting.current = null;
      window.history.replaceState(null, "", href);
      return;
    }
    waiting.current = { href, list: listWords(address.current) };
    const lead = new URLSearchParams(window.location.search).get("lead");
    const [path, words] = href.split("?");
    const shown = new URLSearchParams(words);
    if (lead) shown.set("lead", lead);
    window.history.replaceState(
      window.history.state,
      "",
      `${path}${shown.size ? `?${shown}` : ""}`,
    );
  }, []);
  const waits = useCallback(() => waiting.current !== null, []);
  return { write, waits };
}
