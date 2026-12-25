import { useSyncExternalStore } from "react";

/** Home at desktop width. The site-visit pieces (the "Visits and bookings"
 *  card and the "Site visits" queue tab) stay off phone Home: the owner,
 *  9 Dec 2026, the phone UI is final and those landed there by mistake.
 *  Desktop keeps them. Without matchMedia it counts as wide, so nothing
 *  disappears by accident. */
export const WIDE_HOME = "(min-width: 900px)";

const query = () =>
  typeof window.matchMedia === "function" ? window.matchMedia(WIDE_HOME) : null;

export function useWideHome(): boolean {
  return useSyncExternalStore(
    (change) => {
      const list = query();
      list?.addEventListener?.("change", change);
      return () => list?.removeEventListener?.("change", change);
    },
    () => query()?.matches ?? true,
    () => false,
  );
}

/** The same question outside a component, for words made from data read after
 *  the page is up: a phone's Home. */
export const phoneHome = () => query()?.matches === false;
