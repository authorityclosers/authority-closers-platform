"use client";

/**
 * How many are on the Work queue's Overdue tab, for the parts of the same Home
 * above it: one read and one number, so Today's list never says "All clear"
 * over a Work queue that says "Overdue (4)".
 */
import { useSyncExternalStore, type MouseEvent } from "react";

/** "wait" until the Work queue is read; null where there is none, or it didn't
 *  load. */
export type QueueOverdue = number | "wait" | null;

let count: QueueOverdue = null;
const listeners = new Set<() => void>();

/** The Work queue says what it shows. */
export function tellQueueOverdue(next: QueueOverdue) {
  if (next === count) return;
  count = next;
  listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const useQueueOverdue = (): QueueOverdue =>
  useSyncExternalStore(
    subscribe,
    () => count,
    () => null,
  );

export const QUEUE_OVERDUE_HREF = "/dashboard?queue=overdue";

/** Opens that tab where it stands, further down the same page. */
export function openQueueOverdue(event: MouseEvent) {
  const tab = document.getElementById("queue-tab-overdue");
  if (!tab) return;
  event.preventDefault();
  // On a phone the queue is folded: the tab opens it, and can be focused only
  // once it is out.
  const folded = tab.closest("[inert]") !== null;
  tab.click();
  const go = () => {
    tab.focus({ preventScroll: true });
    tab.scrollIntoView?.({ block: "center" });
  };
  if (folded) requestAnimationFrame(() => requestAnimationFrame(go));
  else go();
}
