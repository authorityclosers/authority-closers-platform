/**
 * A card that opens on any click (IA-fix, 11 Dec 2026). A new admin's first
 * session (9 Dec) had 8 rage clicks on settings cards that look like buttons
 * (a card, a hover, a chevron) but opened only from a small link or button
 * inside. IA rule 4: whatever looks clickable is clickable.
 *
 * The card passes a click on its own area (its words, logo, padding, chevron)
 * to its main link or button, the one marked `data-card-main`, exactly as a
 * click on it would go (modifier keys included, so Ctrl or Cmd still opens a
 * link in a new tab). A click on any of the card's own controls, or on a box
 * that holds them, stays theirs: the card ignores it, as if they stopped it
 * going further. Keyboard and
 * screen readers keep the main control itself, one link with its own focus
 * ring; the card adds no role, no tab stop, no style and no pixel, so on a
 * phone it only widens what a tap can hit.
 */
import type { MouseEvent as ReactMouseEvent } from "react";

/** Marks a card's main link or button, the one a click on the card opens. */
export const CARD_MAIN = "data-card-main";

/** Anything in a card that takes its own click. */
const CONTROLS = [
  "a[href]",
  "button",
  "input",
  "select",
  "textarea",
  "label",
  "summary",
  "[contenteditable]",
  '[role="button"]',
  '[role="link"]',
  '[role="checkbox"]',
  '[role="switch"]',
  '[role="radio"]',
  '[role="tab"]',
  '[role="menuitem"]',
  '[role="option"]',
].join(", ");

// The clicks a card passed on: the person's own click on the card is the one
// telemetry counts, so a passed click is never a second tap (or a rage tap).
const passed = new WeakSet<Event>();

/** Whether a click is one a card passed on to its main control. */
export function isPassedCardClick(event: Event): boolean {
  return passed.has(event);
}

/** A card's click handler: open its main control from anywhere on it. */
export function openCardMain(event: ReactMouseEvent<HTMLElement>): void {
  const card = event.currentTarget;
  const hit = event.target;
  if (event.defaultPrevented || !(hit instanceof Element)) return;
  // Its own controls keep their click; so does the main one itself, and so
  // does a box holding controls (a switch's frame, a row of buttons): a click
  // there is a near miss, not a click on the card.
  const control = hit.closest(CONTROLS);
  if (control && card.contains(control)) return;
  if (hit !== card && hit.querySelector(CONTROLS)) return;
  // Selecting the card's words to copy them isn't a click on it.
  const selection = window.getSelection?.();
  if (
    selection &&
    !selection.isCollapsed &&
    selection.anchorNode &&
    card.contains(selection.anchorNode)
  )
    return;
  const main = card.querySelector<HTMLElement>(`[${CARD_MAIN}]`);
  if (!main || main.matches(":disabled, [aria-disabled='true']")) return;
  const click = new MouseEvent("click", {
    bubbles: true,
    cancelable: true,
    clientX: event.clientX,
    clientY: event.clientY,
    ctrlKey: event.ctrlKey,
    metaKey: event.metaKey,
    shiftKey: event.shiftKey,
    altKey: event.altKey,
  });
  passed.add(click);
  main.dispatchEvent(click);
}

/** The props that make an element a card that opens on any click. */
export const wholeCard = {
  onClick: openCardMain,
  "data-whole-card": "",
} as const;
