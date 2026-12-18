import { useSyncExternalStore } from "react";

/**
 * A computer's width, where the rail shows (900 px and wider). The classic
 * desktop's own additions (IA-fix, 11 Dec 2026) ask this before they draw or
 * point anywhere new, because the phone UI is final (owner, 9 Dec 2026). It is
 * false on the server, on the first paint and without matchMedia, so a phone
 * never sees a computer's version, not even for a frame.
 */
export const DESK_QUERY = "(min-width: 900px)";

const desk = () =>
  typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia(DESK_QUERY)
    : null;

export function useDesk(): boolean {
  return useSyncExternalStore(
    (change) => {
      const query = desk();
      query?.addEventListener?.("change", change);
      return () => query?.removeEventListener?.("change", change);
    },
    () => desk()?.matches ?? false,
    () => false,
  );
}

/** The width every phone style uses (below 900 px). */
const PHONE_QUERY = "(max-width: 899.98px)";

/**
 * The other way round: a phone's own version (Growth, 18 Dec 2026) is drawn
 * only once the width is known, so the server, the first paint and a page
 * without matchMedia keep the computer's.
 */
export function useOnPhone(): boolean {
  return useSyncExternalStore(
    (change) => {
      const query = window.matchMedia?.(PHONE_QUERY);
      query?.addEventListener?.("change", change);
      return () => query?.removeEventListener?.("change", change);
    },
    () => window.matchMedia?.(PHONE_QUERY)?.matches === true,
    () => false,
  );
}
