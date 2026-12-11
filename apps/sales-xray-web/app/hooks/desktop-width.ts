import { useSyncExternalStore } from "react";

const query = "(min-width: 900px)";
const media = () => window.matchMedia?.(query);
const subscribe = (change: () => void) => {
  const list = media();
  list?.addEventListener?.("change", change);
  return () => list?.removeEventListener?.("change", change);
};

/** Desktop additions to existing screens stay out of the phone DOM. */
export function useDesktopWidth() {
  return useSyncExternalStore(
    subscribe,
    () => media()?.matches ?? false,
    () => false,
  );
}
