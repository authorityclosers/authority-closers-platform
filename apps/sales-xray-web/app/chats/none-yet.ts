"use client";

/**
 * Whether Chats held nothing at the last look, for its outline: most companies
 * have no chat before they connect WhatsApp, and the outline's row of views and
 * rows of chats stood there for a moment, then went, and the page moved up
 * (23 Dec 2026). One word on this device; the page itself always asks.
 */
import { useSyncExternalStore } from "react";

import { useWorkspaceAccess } from "../workspace-access";

const KEY = "sx-chats-none";
const never = () => () => undefined;

export function noteChats(contextKey: string, none: boolean) {
  try {
    if (none) window.localStorage.setItem(KEY, contextKey);
    else if (window.localStorage.getItem(KEY) === contextKey)
      window.localStorage.removeItem(KEY);
  } catch {
    // Nothing kept: the outline shows its rows, as before.
  }
}

export function useNoChatsYet(): boolean {
  const context = useWorkspaceAccess()?.context;
  const contextKey = context ? `${context.personId}:${context.tenantId}` : null;
  return useSyncExternalStore(
    never,
    () => {
      try {
        return !!contextKey && window.localStorage.getItem(KEY) === contextKey;
      } catch {
        return false;
      }
    },
    () => false,
  );
}
