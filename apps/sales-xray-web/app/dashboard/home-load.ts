"use client";

/**
 * Home's reads and their health (persona QA, 31 Oct 2026: when /v1 failed, Home
 * sat on grey boxes for ever, with no error and no Retry).
 *
 * - Each read keeps its last good answer for the workspace: a read that fails
 *   shows what was there before, not grey boxes.
 * - After 8 s with a read still missing or failed, one calm corner card says
 *   so with Retry, which reads everything again; it goes once all is in.
 * - A workspace switch forgets every answer (workspace-change.ts).
 * - Offline, the app's own line says so (shell/offline-watch.tsx) and the card
 *   stays quiet; back online, everything is read again (QA robot 331fa263,
 *   1 Nov 2026).
 */

import { useEffect, useState, useSyncExternalStore } from "react";

import { dismissNotice, notify } from "../notice-center";
import { onWorkspaceChange, workspaceGeneration } from "../workspace-change";

type Health = "pending" | "ok" | "failed";

const kept = new Map<string, unknown>();
const health = new Map<string, Health>();
const listeners = new Set<() => void>();
let round = 0;
let version = 0;

function emit() {
  version += 1;
  listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

onWorkspaceChange((reread) => {
  kept.clear();
  health.clear();
  flying.clear();
  // The workspace shown is known: what Home shows is read for it.
  if (reread) round += 1;
  emit();
});

/** Read everything on Home again (the corner card's Retry). */
export function retryHome() {
  round += 1;
  emit();
}

/** Home keeps itself fresh (design-research part 1, 15 Nov 2026): it reads
 *  again every 2 minutes while it is on screen, and on coming back to it after
 *  a minute away. The numbers shown stay until the new ones land. */
export function useHomeAutoRefresh(every = 120_000) {
  useEffect(() => {
    let last = Date.now();
    const again = () => {
      last = Date.now();
      retryHome();
    };
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") again();
    }, every);
    const back = () => {
      if (document.visibilityState === "visible" && Date.now() - last > 60_000)
        again();
    };
    document.addEventListener("visibilitychange", back);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", back);
    };
  }, [every]);
}

/** Tests: start from nothing. */
export function resetHomeReads() {
  kept.clear();
  health.clear();
  flying.clear();
  round = 0;
  emit();
}

/** The answer a block that reads on its own showed last in this workspace,
 *  kept with Home's other reads and forgotten with them on a switch: a return
 *  to Home draws it at once, at its size, and its read only refreshes it (QA
 *  robot 27a7dd88, 9 Nov 2026). */
export function homeKept<T>(key: string): T | null {
  return (kept.get(key) as T | undefined) ?? null;
}

export function keepHome<T>(key: string, value: T) {
  kept.set(key, value);
}

/** Reads on their way, so two parts of Home that ask the same thing at the same
 *  moment make one request between them. The last one to leave ends it. */
type Flight = {
  round: number;
  users: number;
  controller: AbortController;
  answer: Promise<unknown>;
};
const flying = new Map<string, Flight>();

function board<T>(key: string, read: (signal: AbortSignal) => Promise<T>) {
  let flight = flying.get(key);
  if (!flight || flight.round !== round || flight.controller.signal.aborted) {
    const controller = new AbortController();
    const made: Flight = {
      round,
      users: 0,
      controller,
      answer: read(controller.signal),
    };
    const land = () => {
      if (flying.get(key) === made) flying.delete(key);
    };
    made.answer.then(land, land);
    flying.set(key, made);
    flight = made;
  }
  const mine = flight;
  mine.users += 1;
  return {
    answer: mine.answer as Promise<T>,
    leave() {
      mine.users -= 1;
      // A part that leaves and comes straight back keeps its read.
      queueMicrotask(() => {
        if (mine.users === 0) mine.controller.abort();
      });
    },
  };
}

/** A block that reads on its own: the same request for everyone who asks for
 *  the same key at the same moment. */
export function sharedRead<T>(
  key: string,
  read: (signal: AbortSignal) => Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  const flight = board(key, read);
  signal.addEventListener("abort", flight.leave, { once: true });
  return flight.answer;
}

type Got<T> = { key: string; value: T | null; failed: boolean };

/** One of Home's reads: its answer (or the last good one) and whether it failed. */
export function useHomeRead<T>(
  key: string,
  read: (signal: AbortSignal) => Promise<T>,
): { value: T | null; failed: boolean } {
  const tick = useSyncExternalStore(
    subscribe,
    () => round,
    () => 0,
  );
  const [got, setGot] = useState<Got<T>>(() => ({
    key,
    value: (kept.get(key) as T | undefined) ?? null,
    failed: false,
  }));
  useEffect(() => {
    let gone = false;
    // An answer that lands after a workspace switch is another workspace's.
    const world = workspaceGeneration();
    const stale = () => gone || world !== workspaceGeneration();
    health.set(key, "pending");
    emit();
    const flight = board(key, read);
    flight.answer.then(
      (value) => {
        if (stale()) return;
        kept.set(key, value);
        health.set(key, "ok");
        setGot({ key, value, failed: false });
        emit();
      },
      () => {
        if (stale()) return;
        health.set(key, "failed");
        setGot({
          key,
          value: (kept.get(key) as T | undefined) ?? null,
          failed: true,
        });
        emit();
      },
    );
    return () => {
      gone = true;
      flight.leave();
      // What has left the screen is not missing from it: a number that didn't
      // load on Growth, or on the lead type shown before, is no gap on Home.
      if (health.get(key) !== "ok" && health.delete(key)) emit();
    };
    // The read is the caller's inline function: the key says what it reads.
  }, [key, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  // Another key (a side or a period): its last good answer at once.
  return got.key === key
    ? { value: got.value, failed: got.failed }
    : { value: (kept.get(key) as T | undefined) ?? null, failed: false };
}

const NOTICE = "home-load";

/** The corner card: 8 s after Home (or Retry) asked, if anything is still
 *  missing or failed. */
function watchOnline(listener: () => void) {
  window.addEventListener("online", listener);
  window.addEventListener("offline", listener);
  return () => {
    window.removeEventListener("online", listener);
    window.removeEventListener("offline", listener);
  };
}

/** Whether the browser has a connection (it says so on "online" and "offline"). */
export function useOnline(): boolean {
  return useSyncExternalStore(
    watchOnline,
    () => navigator.onLine,
    () => true,
  );
}

/** A read's name in words, for the note when it is stuck. */
function readName(key: string): string {
  if (key === "desk") return "Leads and tasks";
  if (key.startsWith("performance")) return "Growth numbers";
  if (key.startsWith("effort")) return "Today\u2019s calls";
  if (key.startsWith("counts")) return "Lead counts";
  return "";
}

export function HomeLoadWatch() {
  const online = useOnline();
  // Back online: read everything again.
  useEffect(() => {
    window.addEventListener("online", retryHome);
    return () => window.removeEventListener("online", retryHome);
  }, []);
  // Every change in a read's health draws this again.
  useSyncExternalStore(
    subscribe,
    () => version,
    () => 0,
  );
  const tick = useSyncExternalStore(
    subscribe,
    () => round,
    () => 0,
  );
  const [late, setLate] = useState<number | null>(null);
  useEffect(() => {
    const timer = window.setTimeout(() => setLate(tick), 8_000);
    // Home is kept while another tab is open: each return waits its own 8 s.
    return () => {
      window.clearTimeout(timer);
      setLate(null);
    };
  }, [tick]);
  const states = [...health.values()];
  // Offline, the app's own line says why; no "Couldn't load" card on top of it.
  const stuck =
    online &&
    late === tick &&
    states.some((state) => state === "failed" || state === "pending");
  // Say what is missing and that the rest is fine (owner, live bench,
  // 11 Dec 2026: "Couldn't load" alone said nothing).
  const missing = [
    ...new Set(
      [...health.entries()]
        .filter(([, state]) => state === "failed" || state === "pending")
        .map(([key]) => readName(key))
        .filter(Boolean),
    ),
  ];
  const failed = states.some((state) => state === "failed");
  const what = `${missing.join(", ")}|${failed}`;
  useEffect(() => {
    if (!stuck) {
      dismissNotice(NOTICE);
      return;
    }
    notify({
      id: NOTICE,
      tone: "info",
      noReport: true,
      title:
        missing.length === 1
          ? `${missing[0]} ${failed ? "didn\u2019t load" : "still loading"}`
          : `Some numbers ${failed ? "didn\u2019t load" : "still loading"}`,
      message:
        missing.length > 1
          ? `${missing.join(" and ")}. The rest is up to date.`
          : "Everything else on Home is up to date.",
      action: {
        label: "Try again",
        run: () => {
          dismissNotice(NOTICE);
          retryHome();
        },
      },
      onDismiss: async () => undefined,
    });
    // `what` names the missing reads; the words above follow it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stuck, what]);
  useEffect(() => () => dismissNotice(NOTICE), []);
  return null;
}
