"use client";

import { useEffect, type RefObject } from "react";

/**
 * How a list was left: the row that was opened and the words looked for, kept
 * on the list's own history entry. Back draws the list anew and finds both
 * again; a new visit is a new entry and starts at the top. On this device
 * only, and never in the address.
 */
const kept = (): Record<string, unknown> => {
  const state: unknown = window.history.state;
  return state && typeof state === "object"
    ? (state as Record<string, unknown>)
    : {};
};

export function keepOnEntry(name: string, value: string) {
  const state = { ...kept() };
  if ((state[name] ?? "") === value) return;
  if (value) state[name] = value;
  else delete state[name];
  try {
    window.history.replaceState(state, "");
  } catch {
    // Too many changes in a short time (Safari): the next one is kept.
  }
}

export function onEntry(name: string): string {
  const value = kept()[name];
  return typeof value === "string" ? value : "";
}

const ROW = "sxRow";

/** Tapped: the row to stand at when Back returns. */
export const leaveAtRow = (key: string) => keepOnEntry(ROW, key);

/** The row this page was left from, or "": read before the first drawing, by a
 *  list that shows only its first lines and may have to show more. */
export const leftAtRow = () =>
  typeof window === "undefined" ? "" : onEntry(ROW);

/** Once the rows are here (`data-left-row` on each), the one that was opened is
 *  in view again. */
export function useBackAtRow(
  list: RefObject<HTMLElement | null>,
  ready: boolean,
) {
  useEffect(() => {
    if (!ready) return;
    const key = onEntry(ROW);
    if (!key) return;
    keepOnEntry(ROW, "");
    [...(list.current?.querySelectorAll<HTMLElement>("[data-left-row]") ?? [])]
      .find((row) => row.dataset.leftRow === key)
      ?.scrollIntoView?.({ block: "center" });
  }, [list, ready]);
}
