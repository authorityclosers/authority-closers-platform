"use client";

import { useSyncExternalStore } from "react";

// Only a pending command, never an identity, cookie or address.
export const PENDING_LOGOUT = "sx.pending-logout";
let memoryOnly = false;
const changed = "sx:pending-logout";
export function deferLogout() {
  memoryOnly = true;
  try {
    localStorage.setItem(PENDING_LOGOUT, "1");
    memoryOnly = false;
  } catch {}
  window.dispatchEvent(new Event(changed));
}
export function pendingLogout() {
  try {
    return memoryOnly || localStorage.getItem(PENDING_LOGOUT) === "1";
  } catch {
    return memoryOnly;
  }
}
export function finishLogout() {
  memoryOnly = false;
  try {
    localStorage.removeItem(PENDING_LOGOUT);
  } catch {}
  window.location.replace(new URL("/login", window.location.origin).href);
}
function subscribe(listener: () => void) {
  function sync(event: StorageEvent) {
    if (event.key !== PENDING_LOGOUT) return;
    if (event.newValue === null)
      window.location.replace(new URL("/login", window.location.origin).href);
    else listener();
  }
  window.addEventListener(changed, listener);
  window.addEventListener("storage", sync);
  return () => {
    window.removeEventListener(changed, listener);
    window.removeEventListener("storage", sync);
  };
}
export function usePendingLogout() {
  return useSyncExternalStore(subscribe, pendingLogout, () => false);
}
