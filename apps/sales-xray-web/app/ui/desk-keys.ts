"use client";

/**
 * The keys of a list with what is open beside it, on a computer, next to J, K
 * and Enter in the list (ui/row-keys.ts): "/" goes to the search, R in Chats to
 * the words to write, and Esc one step out: from the words to the list, then
 * from the chat or the lead to all of them.
 * They keep still while somebody types, on touch screens and under anything
 * that lies over the page.
 */

import { useEffect, useRef } from "react";

/** What "/" and R go to: a box takes the keys, a button is pressed. */
export type DeskPlaces = { search: string; write?: string };
const OPEN_ROW = '[data-row-key][aria-current="true"]';
const TYPING =
  "input, textarea, select, [contenteditable=''], [contenteditable='true'], [role='listbox']";
const OVER = "dialog[open], [role='dialog'], [role='menu'], [role='listbox']";

const at = (selector: string) => document.querySelector<HTMLElement>(selector);
/** The one on screen: a phone's twin of it may be there unseen. */
const seen = (selector: string) => {
  const all = [...document.querySelectorAll<HTMLElement>(selector)];
  return all.find((one) => one.getClientRects().length > 0) ?? all[0] ?? null;
};

export function useDeskKeys(
  onClose: (() => void) | null,
  { search, write }: DeskPlaces,
  enabled = true,
) {
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    if (!enabled) return;
    const pressed = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (window.matchMedia?.("(pointer: coarse)").matches) return;
      if (at(OVER)) return;
      const target = event.target instanceof Element ? event.target : null;
      const field = target?.closest<HTMLElement>(TYPING) ?? null;
      if (event.key === "Escape") {
        if (field) {
          // The search empties itself first; then it lets go.
          if (field.matches(search) && (field as HTMLInputElement).value)
            return;
          field.blur();
          at(OPEN_ROW)?.focus();
          return;
        }
        if (!close.current) return;
        event.preventDefault();
        close.current();
        return;
      }
      if (field) return;
      const to =
        event.key === "/"
          ? seen(search)
          : write && (event.key === "r" || event.key === "R")
            ? seen(write)
            : null;
      if (!to) return;
      event.preventDefault();
      if (to instanceof HTMLButtonElement) to.click();
      else to.focus();
    };
    window.addEventListener("keydown", pressed);
    return () => window.removeEventListener("keydown", pressed);
  }, [enabled, search, write]);
}

/** The same, for a page that only knows late whether its list is on screen. */
export function DeskKeys({
  onClose,
  places,
}: {
  onClose: (() => void) | null;
  places: DeskPlaces;
}) {
  useDeskKeys(onClose, places);
  return null;
}
