/**
 * What Connected apps last read, shared by its screens on a phone
 * (app-screens.tsx): the next screen shows it at once and reads it again
 * quietly. Kept in memory only; changing workspace loads the app afresh.
 */
import { useEffect, useState, useSyncExternalStore } from "react";

import type { MessagingStatus } from "../leads/social-client";
import { waCall, type WaStatus } from "../leads/whatsapp-client";
import {
  AppsError,
  readHealth,
  readMetaPages,
  type AppHealth,
} from "./connected-apps-client";

type Read<T> = {
  value: T | null;
  /** Why it couldn't be read, in plain words. */
  failed: string | null;
  /** Owners and admins only. */
  refused: boolean;
  again: () => void;
  set: (next: T) => void;
};

function shared<T>(read: (signal: AbortSignal) => Promise<T>) {
  let value: T | null = null;
  // How often something was saved: a read that began before that is old.
  let saves = 0;
  const watching = new Set<() => void>();
  const show = (next: T) => {
    value = next;
    watching.forEach((tell) => tell());
  };
  const set = (next: T) => {
    saves += 1;
    show(next);
  };
  const watch = (tell: () => void) => {
    watching.add(tell);
    return () => void watching.delete(tell);
  };
  function useIt(): Read<T> {
    const now = useSyncExternalStore(
      watch,
      () => value,
      () => null,
    );
    const [failed, setFailed] = useState<string | null>(null);
    const [refused, setRefused] = useState(false);
    const [tries, setTries] = useState(0);
    useEffect(() => {
      const controller = new AbortController();
      const began = saves;
      read(controller.signal).then(
        (next) => {
          if (controller.signal.aborted) return;
          setFailed(null);
          if (began === saves) show(next);
        },
        (reason: unknown) => {
          if (controller.signal.aborted) return;
          setRefused(reason instanceof AppsError && reason.status === 403);
          setFailed(
            reason instanceof AppsError
              ? reason.message
              : "Check your connection and try again.",
          );
        },
      );
      return () => controller.abort();
    }, [tries]);
    return {
      value: now,
      failed,
      refused,
      again: () => setTries((count) => count + 1),
      set,
    };
  }
  return { use: useIt, set, forget: () => void (value = null) };
}

const health = shared<{ apps: AppHealth[]; checkedAt: string | null }>(
  readHealth,
);
const whatsapp = shared<WaStatus>(async (signal) => {
  const status = await waCall<WaStatus>("/whatsapp/status", { signal });
  return Array.isArray(status?.numbers) && Array.isArray(status?.templates)
    ? status
    : { configured: false, numbers: [], templates: [] };
});
const messaging = shared<MessagingStatus>(async (signal) => {
  const status = await waCall<MessagingStatus>("/messaging/status", { signal });
  return Array.isArray(status?.accounts)
    ? status
    : { configured: false, accounts: [] };
});
const pages = shared(readMetaPages);
export const useHealth = health.use;
export const keepHealth = health.set;
export const useWhatsApp = whatsapp.use;
export const useMessaging = messaging.use;
export const useLeadPages = pages.use;

/** For tests: nothing read yet. */
export function forgetApps() {
  for (const store of [health, whatsapp, messaging, pages]) store.forget();
}
