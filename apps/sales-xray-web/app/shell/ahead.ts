"use client";

/**
 * Reading ahead (owner, 25 Dec 2026: "every screen should be there before I
 * touch it"): once the app has settled after a start, the few answers other
 * screens open with are read into what this device keeps (kept-data.ts), so a
 * tap finds them there. What is read, and for whom: ahead-steps.ts.
 *
 * It never gets in the way:
 * - after everything else a start reads, once per start;
 * - one read at a time, in an idle moment, the next only when the last one has
 *   answered, and at most AHEAD_MOST of them;
 * - nothing while the person acts, nor for REST_MS after; nothing while the app
 *   is hidden or there is no connection;
 * - not at all on a device that saves data or on 2G;
 * - an answer younger than YOUNG_MS is not asked for again;
 * - a server that is busy or failing is left alone for the rest of the start.
 *
 * The code of the pages under the tabs (LATER_PLACES) comes last, as quietly.
 */
import { useEffect } from "react";

import type { OrgRole } from "../organisation/organisation-api";
import { onWorkspaceChange } from "../workspace-change";
import { useAppRouter } from "./app-router";
import { LATER_PLACES, prefetchPlace, savingData } from "./route-prefetch";

export const AHEAD_MOST = 12;
/** How long the start's own reads and the person must have been quiet. */
export const REST_MS = 2_000;
export const YOUNG_MS = 15 * 60_000;

/** One screen's answers. `age`: how old the kept one is, null when none is. */
export type AheadStep = Readonly<{
  name: string;
  /** How many requests it makes. */
  reads: number;
  age: () => number | null;
  read: (signal: AbortSignal) => Promise<unknown>;
}>;

const statusOf = (error: unknown) =>
  Number((error as { status?: unknown } | null)?.status ?? 0);

/** Not theirs to see, or not there: the other screens are still worth it. */
const goesOn = (error: unknown) => {
  const status = statusOf(error);
  return status >= 400 && status < 500 && status !== 401 && status !== 429;
};

const ACTS = [
  "pointerdown",
  "pointermove",
  "touchmove",
  "wheel",
  "keydown",
  "scroll",
] as const;

type IdleWindow = Window & {
  requestIdleCallback?: (run: () => void) => number;
  cancelIdleCallback?: (handle: number) => void;
};

/**
 * Reads the steps one after another. Returns what stops it: for good, with the
 * read that is on its way.
 */
export function readAhead(
  steps: readonly AheadStep[],
  { most = AHEAD_MOST } = {},
): () => void {
  const controller = new AbortController();
  const { signal } = controller;
  const win = window as IdleWindow;
  let last = Date.now();
  let timer: number | null = null;
  let idle: number | null = null;
  const acted = () => {
    last = Date.now();
  };
  const listen = { capture: true, passive: true, signal };
  for (const act of ACTS) window.addEventListener(act, acted, listen);
  document.addEventListener("visibilitychange", acted, listen);
  window.addEventListener("online", acted, listen);
  let left = most;
  const queue = [...steps];
  // From when to when this read last: what the app itself reads goes first.
  let own = { from: Infinity, to: Infinity };
  let watch: PerformanceObserver | null = null;
  try {
    watch = new PerformanceObserver((list) => {
      if (
        list
          .getEntries()
          .some(
            ({ name, startTime }) =>
              name.includes("/v1/") &&
              (startTime < own.from || startTime > own.to),
          )
      )
        acted();
    });
    watch.observe({ type: "resource" });
  } catch {
    // An older browser: the quiet after a touch is enough.
  }
  const stop = () => {
    controller.abort();
    watch?.disconnect();
    if (timer !== null) window.clearTimeout(timer);
    if (idle !== null) win.cancelIdleCallback?.(idle);
  };
  const away = () =>
    document.visibilityState === "hidden" || navigator.onLine === false;

  /** The next one, once it has been quiet for long enough. */
  const wait = () => {
    if (signal.aborted) return;
    const rest = away() ? REST_MS : REST_MS - (Date.now() - last);
    if (rest > 0) {
      timer = window.setTimeout(wait, rest);
      return;
    }
    if (win.requestIdleCallback) idle = win.requestIdleCallback(next);
    else timer = window.setTimeout(next, 0);
  };
  const next = () => {
    if (signal.aborted) return;
    // Touched, hidden or offline while it waited for an idle moment.
    if (away() || Date.now() - last < REST_MS) return wait();
    let step = queue.shift();
    while (step && (step.reads > left || isYoung(step))) step = queue.shift();
    if (!step) return stop();
    left -= step.reads;
    own = { from: performance.now(), to: Infinity };
    Promise.resolve()
      .then(() => step.read(signal))
      .then(
        () => true,
        (error: unknown) => goesOn(error),
      )
      .then((good) => {
        own.to = performance.now();
        if (signal.aborted) return;
        if (!good) return stop();
        // Straight on in an idle moment, unless somebody touched meanwhile.
        if (Date.now() - last < REST_MS || away()) wait();
        else if (win.requestIdleCallback) idle = win.requestIdleCallback(next);
        else timer = window.setTimeout(next, 0);
      });
  };
  wait();
  return stop;
}

function isYoung(step: AheadStep): boolean {
  const age = step.age();
  return age !== null && age < YOUNG_MS;
}

/** A page's code and layout: the router says nothing when they are here, so the
 *  next one waits a moment. No person's data comes with them. */
const PAGE_WAIT_MS = 600;
const pages = (router: ReturnType<typeof useAppRouter>): AheadStep[] =>
  router
    ? LATER_PLACES.map((href) => ({
        name: `page:${href}`,
        reads: 0,
        age: () => null,
        read: () => {
          prefetchPlace(router, href);
          return new Promise((done) => setTimeout(done, PAGE_WAIT_MS));
        },
      }))
    : [];

/** Whose start has been read ahead, or is being. */
let started: string | null = null;
let stopNow: (() => void) | null = null;
/** Who the app is quiet for (route-prefetch.ts has the next places ready). */
let ready: string | null = null;
const waiting = new Set<() => void>();

/** Another company, role or person: what was being read is not theirs. */
function stopAhead() {
  stopNow?.();
  stopNow = null;
  started = null;
}
onWorkspaceChange(() => {
  stopAhead();
  ready = null;
});

/** The code of the next places is here: their answers may follow. */
export function readyForAhead(owner: string | null) {
  ready = owner;
  for (const run of waiting) run();
}

/** Once per start, for this person here; nobody (null) stops it. */
export function useReadAhead(
  owner: string | null,
  role: OrgRole | null | undefined,
) {
  const router = useAppRouter();
  useEffect(() => {
    if (process.env.NODE_ENV === "test") return;
    if (!owner) {
      stopAhead();
      return;
    }
    // A personal workspace has none of these screens.
    if (!role) return;
    const run = () => {
      if (ready !== owner || started === owner || savingData()) return;
      stopAhead();
      started = owner;
      let live = true;
      stopNow = () => {
        live = false;
      };
      void import("./ahead-steps").then(
        (steps) => {
          if (live)
            stopNow = readAhead([
              ...steps.aheadSteps(owner, role),
              ...pages(router),
            ]);
        },
        () => {
          // Its code didn't come: each screen reads for itself.
        },
      );
    };
    run();
    waiting.add(run);
    return () => {
      waiting.delete(run);
    };
  }, [owner, role, router]);
}
