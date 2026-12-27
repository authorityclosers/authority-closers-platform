"use client";

/**
 * Home's reads and their health (persona QA, 31 Oct 2026: when /v1 failed, Home
 * sat on grey boxes for ever, with no error and no Retry).
 *
 * - Each read keeps its last good answer for the workspace: a read that fails
 *   shows what was there before, not grey boxes. The next start of the app
 *   draws it too, from this device (kept-data.ts), and reads again behind it.
 * - Home says "today": a number belongs to the India day it was read on, and
 *   an earlier day's is no answer. Only what is not about today (the month's
 *   money, what is open, the team: CARRIES) opens a new day with its last
 *   answer, and Home says from when that is until the new ones are in
 *   (useHomeBefore).
 * - After 8 s with a read still missing or failed, one calm corner card says
 *   so with Retry, which reads everything again; it goes once all is in.
 * - A workspace switch forgets every answer (workspace-change.ts).
 * - Offline, the app's own line says so (shell/offline-watch.tsx) and the card
 *   stays quiet; back online, everything is read again (QA robot 331fa263,
 *   1 Nov 2026).
 */

import { useEffect, useState, useSyncExternalStore } from "react";

import { identityOf, onCallForgotten, RECENT_PANEL } from "../calls-cache";
import { dismissNotice, notify } from "../notice-center";
import { keepData, readKept, useKept } from "../shell/kept-data";
import { forDevice, noLongerTheirs } from "../shell/kept-safe";
import { useWorkspaceAccess } from "../workspace-access";
import { onWorkspaceChange, workspaceGeneration } from "../workspace-change";
import { indiaToday } from "./home-day";

type Health = "pending" | "ok" | "failed";

/** An answer, the India day it was asked on, and when it came. */
type Answer = { day: string; value: unknown; at?: number };

const kept = new Map<string, Answer>();
/** Whose they are, once the app knows, and those that came before it did. */
let owner: string | null = null;
const unsaved = new Set<string>();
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
  unsaved.clear();
  health.clear();
  flying.clear();
  // The workspace shown is known: what Home shows is read for it.
  if (reread) round += 1;
  emit();
});

// A deleted call: Home's recent calls are read again without it.
onCallForgotten(() => kept.delete(RECENT_PANEL));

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
  unsaved.clear();
  owner = null;
  health.clear();
  flying.clear();
  round = 0;
  emit();
}

/** What stays on this device for the next start: Home as it opens, never a
 *  past day looked at. */
const ON_DEVICE =
  /^(?:(?:desk|queue)(?::fresh)?|effort:1|targets:mine|team:(?:reps|targets)|tasks:(?:today|late)|(?:counts|money|revenue|overdue|follow-ups|late|visits|panel|sides|last-day):.+)$/;
const deviceName = (key: string) => `home:${key}`;

function toDevice(key: string) {
  const answer = kept.get(key);
  if (!answer || !ON_DEVICE.test(key)) return;
  if (!owner) {
    unsaved.add(key);
    return;
  }
  const who = owner;
  const name = deviceName(key);
  const keep = () =>
    keepData<Answer>(who, name, {
      day: answer.day,
      at: answer.at,
      value: forDevice(answer.value),
    });
  if (answer.value !== null) return keep();
  // Nothing takes an older answer's place there, and no place of its own.
  void readKept(who, name).then((last) => {
    if (last !== null && kept.get(key) === answer) keep();
  });
}

/** The app knows whose Home this is: another one's answers go, and those that
 *  came before it knew are kept for them. */
function openedFor(who: string | null) {
  if (!who) return;
  if (owner && owner !== who) {
    kept.clear();
    unsaved.clear();
  }
  owner = who;
  for (const key of unsaved) toDevice(key);
  unsaved.clear();
}

const ofToday = (answer: Answer | null | undefined): Answer | null =>
  answer?.day === indiaToday() ? answer : null;

/** Not about today: money won and waiting, open leads, the team. */
const CARRIES = /^(?:revenue|money|counts|team):/;
/** The month's own: last month's is never drawn as this month's. */
const OF_MONTH = /^revenue:/;

/** An earlier day's answer that may stand until today's is here. */
const carried = (
  key: string,
  answer: Answer | null | undefined,
): Answer | null =>
  answer &&
  answer.value !== null &&
  typeof answer.at === "number" &&
  CARRIES.test(key) &&
  (!OF_MONTH.test(key) || answer.day?.slice(0, 7) === indiaToday().slice(0, 7))
    ? answer
    : null;

/** When each earlier day's answer on screen came. */
const before = new Map<symbol, number>();

/** From when the oldest of what Home shows is, or null once all is today's. */
export function useHomeBefore(): number | null {
  return useSyncExternalStore(
    subscribe,
    () => (before.size ? Math.min(...before.values()) : null),
    () => null,
  );
}

/** What Home showed last today, for this person here alone: from this visit,
 *  else from this device, a moment after the app starts. */
function useLast(key: string, carries = true): Answer | null {
  const { visit, device } = useAnswers(key);
  const today = ofToday(visit) ?? ofToday(device);
  const earlier =
    today || !carries ? null : (carried(key, visit) ?? carried(key, device));
  const at = earlier?.at ?? null;
  useEffect(() => {
    if (at === null) return;
    const mark = Symbol(key);
    before.set(mark, at);
    emit();
    return () => {
      before.delete(mark);
      emit();
    };
  }, [at, key]);
  return today ?? earlier;
}

/** The last answer whatever its day, for what a day doesn't change (who they
 *  are here, the stages): never to be shown as a number of today. */
export function useHomeAnyDay<T>(key: string): T | null {
  const { visit, device } = useAnswers(key);
  return ((visit ?? device)?.value as T | undefined) ?? null;
}

function useAnswers(key: string) {
  const who = identityOf(useWorkspaceAccess()?.context);
  useEffect(() => openedFor(who), [who]);
  const device = useKept<Answer>(who, deviceName(key));
  const visit = owner === null || owner === who ? kept.get(key) : null;
  return { visit, device };
}

/** The answer a block that reads on its own showed last in this workspace,
 *  kept with Home's other reads and forgotten with them on a switch: a return
 *  to Home draws it at once, at its size, and its read only refreshes it (QA
 *  robot 27a7dd88, 9 Nov 2026). */
export function useHomeKept<T>(key: string, carries = true): T | null {
  return (useLast(key, carries)?.value as T | undefined) ?? null;
}

/** The same, with when it came. */
export function useHomeKeptSince<T>(
  key: string,
): { value: T; at: number } | null {
  const last = useLast(key);
  if (!last || last.value === null || last.value === undefined) return null;
  return { value: last.value as T, at: last.at ?? 0 };
}

/** `day`: the India day it was asked on, when the answer came later. */
export function keepHome<T>(key: string, value: T, day = indiaToday()) {
  kept.set(key, { day, value, at: Date.now() });
  toDevice(key);
}

/** A read that failed leaves what was there before, unless the server says it
 *  is no longer theirs to see. */
export function homeFailed(key: string, error: unknown) {
  if (noLongerTheirs(error)) keepHome(key, null);
}

/** Tests: what is kept in this visit. */
export function homeKept<T>(key: string): T | null {
  return (ofToday(kept.get(key))?.value as T | undefined) ?? null;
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

type Got = { key: string; answer: Answer | null; failed: boolean };

/** One of Home's reads: its answer (or the last good one) and whether it failed. */
export function useHomeRead<T>(
  key: string,
  read: (signal: AbortSignal) => Promise<T>,
  /** False: an earlier day's answer never stands here (a screen without
   *  Home's "Yesterday, 6:40 pm"). */
  carries = true,
): {
  value: T | null;
  failed: boolean;
  /** From when `value` is, once its new read failed. */
  before: number | null;
  answered: boolean;
} {
  const tick = useSyncExternalStore(
    subscribe,
    () => round,
    () => 0,
  );
  const last = useLast(key, carries);
  // A page left open past midnight in India reads the new day's number.
  const today = indiaToday();
  const [got, setGot] = useState<Got>({ key, answer: null, failed: false });
  useEffect(() => {
    let gone = false;
    // An answer that lands after a workspace switch is another workspace's.
    const world = workspaceGeneration();
    const stale = () => gone || world !== workspaceGeneration();
    const day = indiaToday();
    health.set(key, "pending");
    emit();
    const flight = board(key, read);
    flight.answer.then(
      (value) => {
        if (stale()) return;
        keepHome(key, value, day);
        health.set(key, "ok");
        setGot({ key, answer: { day, value }, failed: false });
        emit();
      },
      (error: unknown) => {
        if (stale()) return;
        homeFailed(key, error);
        health.set(key, "failed");
        setGot({ key, answer: null, failed: true });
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
  }, [key, tick, today]); // eslint-disable-line react-hooks/exhaustive-deps
  // Another key (a side or a period), a failed read or a new start of the app:
  // the last good answer at once.
  const mine = got.key === key ? got : null;
  const answer = ofToday(mine?.answer) ?? last;
  return {
    value: (answer?.value as T | undefined) ?? null,
    failed: mine?.failed ?? false,
    before: mine?.failed && answer?.value != null ? (answer.at ?? null) : null,
    // This visit asked and was answered: the value is not the last visit's.
    answered: Boolean(mine && (mine.answer || mine.failed)),
  };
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

/** Whether a read is on its way, so Try again shows that it was pressed.
 *  `key`: how its name begins. */
export function useHomeReading(key: string): boolean {
  return useSyncExternalStore(
    subscribe,
    () =>
      [...health].some(
        ([name, state]) => state === "pending" && name.startsWith(key),
      ),
    () => false,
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
