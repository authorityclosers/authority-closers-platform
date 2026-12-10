"use client";

import { useEffect, useRef } from "react";

import { pollDelay } from "./ready-state";

/**
 * Reads the list again while a report on it is being made (`reading` is the
 * soonest estimate, undefined when nothing is being made), with backoff. A
 * hidden page stops it: the timer that finds the page hidden reads nothing and
 * sets no new one, so the caller reads again when the page is seen again.
 * `seen` changes with every list the read brings, which sets the next timer.
 */
export function useReadingPoll(
  reading: number | null | undefined,
  read: () => void,
  seen: unknown,
) {
  const tries = useRef(0);
  const latest = useRef(read);
  useEffect(() => {
    latest.current = read;
  });
  const on = reading !== undefined;
  useEffect(() => {
    if (!on) {
      tries.current = 0;
      return;
    }
    const timer = window.setTimeout(
      () => {
        if (document.visibilityState === "hidden") return;
        tries.current += 1;
        latest.current();
      },
      pollDelay(tries.current, reading ?? null),
    );
    return () => window.clearTimeout(timer);
  }, [on, reading, seen]);
}
