"use client";

import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useWorkspaceAccess } from "../workspace-access";
import { afterFirstPaint } from "./after-first-paint";
import { useLastAnswer } from "./last-answer";
import {
  readUpdates,
  readNotifications,
  markUpdatesSeen,
  markNotificationsRead,
  type UpdateNote,
  type UpdateNotification,
} from "./updates-client";

type UpdatesState = Readonly<{
  notes: UpdateNote[];
  unseen_count: number;
  notifications: UpdateNotification[];
  unread_count: number;
  status: "loading" | "ready" | "error";
  notifications_status: "loading" | "ready" | "error";
}>;
const EMPTY: UpdatesState = {
  notes: [],
  unseen_count: 0,
  notifications: [],
  unread_count: 0,
  status: "loading",
  notifications_status: "loading",
};

/** Each account/session/workspace owns its requests, receipts and last successful lists. */
export function createUpdatesStore(isCurrent = () => true) {
  let state = EMPTY;
  let revision = 0;
  let pending: Promise<void> | null = null;
  const listeners = new Set<() => void>();
  const publish = (patch: Partial<UpdatesState>) => {
    state = { ...state, ...patch };
    listeners.forEach((listener) => listener());
  };
  const refresh = (): Promise<void> => {
    if (pending) return pending;
    const generation = revision;
    const request = Promise.all([
      readUpdates()
        .then((notes) => {
          if (revision === generation) publish({ ...notes, status: "ready" });
        })
        .catch(() => {
          if (revision === generation) publish({ status: "error" });
        }),
      readNotifications()
        .then((notifications) => {
          if (revision === generation)
            publish({ ...notifications, notifications_status: "ready" });
        })
        .catch(() => {
          if (revision === generation)
            publish({ notifications_status: "error" });
        }),
    ])
      .then(() => {})
      .finally(() => {
        if (pending === request) pending = null;
      });
    pending = request;
    return request;
  };
  // Serialize receipts so earlier counts cannot overwrite a newer acknowledgement.
  let writes = Promise.resolve();
  const acknowledge = (write: () => Promise<void>) => {
    const request = writes.then(write);
    writes = request.catch(() => {});
    return request;
  };
  const markSeen = (keys: string[]) =>
    acknowledge(async () => {
      if (!keys.length) return;
      if (!isCurrent()) throw new Error("updates_session_changed");
      const receipt = await markUpdatesSeen(keys);
      if (!isCurrent()) return;
      revision++;
      pending = null;
      publish({
        ...receipt,
        notes: state.notes.map((note) =>
          keys.includes(note.key) ? { ...note, seen: true } : note,
        ),
      });
      await refresh();
    });
  const markRead = (ids: string[]) =>
    acknowledge(async () => {
      if (!ids.length) return;
      if (!isCurrent()) throw new Error("updates_session_changed");
      const receipt = await markNotificationsRead(ids);
      if (!isCurrent()) return;
      revision++;
      pending = null;
      publish({
        ...receipt,
        notifications: state.notifications.map((entry) =>
          ids.includes(entry.id) ? { ...entry, read: true } : entry,
        ),
      });
      await refresh();
    });
  return {
    getSnapshot: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    refresh,
    markSeen,
    markRead,
  };
}
let owner: string | null = null;
let shared = createUpdatesStore();
const subscribers = new Set<() => void>();
const notify = () => {
  subscribers.forEach((listener) => listener());
  readOpenedReports();
};
// A report being read needs no "Report ready" any more, however it was opened
// (its push, the Calls list, the lead): its bell line goes read. The bell loads
// a moment after the page, so what was opened is remembered until it has.
const openedReports = new Set<string>();
let settling = false;
function readOpenedReports() {
  if (settling || !openedReports.size || owner === null) return;
  const ids = shared
    .getSnapshot()
    .notifications.filter(
      (entry) =>
        entry.kind === "report_ready" &&
        !entry.read &&
        [...openedReports].some((call) => entry.href?.endsWith(call)),
    )
    .map((entry) => entry.id);
  if (!ids.length) return;
  settling = true;
  void shared
    .markRead(ids)
    .catch(() => undefined)
    .finally(() => {
      settling = false;
    });
}
/** This call's report is on screen. */
export function reportOpened(callId: string) {
  if (!callId) return;
  openedReports.add(callId);
  readOpenedReports();
}
let unsubscribe = shared.subscribe(notify);
function bindUpdatesStore(key: string | null) {
  if (key !== owner) {
    unsubscribe();
    owner = key;
    shared = createUpdatesStore(() => owner === key);
    unsubscribe = shared.subscribe(notify);
    notify();
  }
  return shared;
}
/** The lines kept last: every reader of the bell sees the same ones. */
let lastKept: UpdateNotification[] | null = null;
const FIRST_LOAD_AT_MS = 3_000;
/** How long until the page is 3 s old (none under test, where the shell reads nothing). */
const startWait = () =>
  process.env.NODE_ENV === "test"
    ? 0
    : Math.max(0, FIRST_LOAD_AT_MS - performance.now());
function subscribeUpdates(listener: () => void) {
  subscribers.add(listener);
  return () => {
    subscribers.delete(listener);
  };
}
export function useShellUpdates(authenticated = true, enabled = true) {
  const access = useWorkspaceAccess();
  const context = access?.context;
  const key =
    authenticated && access?.authenticated === true && context
      ? JSON.stringify([context.personId, context.sessionId, context.tenantId])
      : null;
  const state = useSyncExternalStore(
    subscribeUpdates,
    () => (key !== null && owner === key ? shared.getSnapshot() : EMPTY),
    () => EMPTY,
  );
  useEffect(() => {
    const store = bindUpdatesStore(key);
    if (!key || !enabled) return;
    const refresh = () => {
      void store.refresh();
    };
    // Not among the app's first requests (27 Oct 2026: about 19 at once
    // stalled a busy server): the page's first 3 s go by first. Then on
    // focus, and every five minutes while the app is on view.
    // And never before the page's first paint (a slow phone's can come later).
    let cancel: () => void = () => undefined;
    const first = window.setTimeout(() => {
      cancel = afterFirstPaint(refresh);
    }, startWait());
    window.addEventListener("focus", refresh);
    const interval = window.setInterval(
      () => {
        if (document.visibilityState !== "hidden") refresh();
      },
      5 * 60 * 1000,
    );
    return () => {
      window.clearTimeout(first);
      cancel();
      window.removeEventListener("focus", refresh);
      window.clearInterval(interval);
    };
  }, [key, enabled]);
  // The bell opens with the lines it had last; how many are new is only said
  // once they are read.
  const { last, keep } = useLastAnswer<UpdateNotification[]>(
    key === null ? null : "updates:lines",
    (value) =>
      Array.isArray(value) &&
      value.every((line: UpdateNotification) => typeof line.id === "string"),
  );
  const { notifications, notifications_status: read } = state;
  useEffect(() => {
    if (read === "ready" && notifications !== lastKept) {
      lastKept = notifications;
      keep(notifications);
    }
  }, [read, notifications, keep]);
  const actions = useMemo(
    () => ({
      /** Reads both lists again, now. */
      refresh: () =>
        key !== null && owner === key ? shared.refresh() : Promise.resolve(),
      markSeen: (keys: string[]) =>
        key !== null && owner === key
          ? shared.markSeen(keys)
          : Promise.reject(new Error("updates_session_changed")),
      markRead: (ids: string[]) =>
        key !== null && owner === key
          ? shared.markRead(ids)
          : Promise.reject(new Error("updates_session_changed")),
    }),
    [key],
  );
  return {
    ...state,
    ...(read === "loading" && last
      ? { notifications: last, notifications_status: "ready" as const }
      : {}),
    ...actions,
  };
}
