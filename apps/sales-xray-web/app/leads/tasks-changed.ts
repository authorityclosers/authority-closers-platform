"use client";

/**
 * "The tasks changed": every task list on screen reads again at once (owner,
 * bug reports 218 and 219, 15 Nov 2026: a task added from the header's + "isn't
 * showing up here until refresh", on Home and on Tasks). The Add task sheet
 * says it whichever screen opened it, and so does an Undo, tapped on whichever
 * screen the person is by then; Home's and Tasks' lists listen.
 */

import { useEffect, useRef } from "react";

import type { ListedTask } from "./leads-client";

/** What happened to a task in the meantime, by how it stands now. */
const MEANWHILE: Record<ListedTask["status"], string> = {
  open: "changed",
  done: "finished",
  cancelled: "removed",
};

/** Why the server left a task as it is: somebody got to it first. */
export const changedElsewhere = (after: Pick<ListedTask, "status">): string =>
  `This task was ${MEANWHILE[after.status]} elsewhere.`;

export const TASKS_CHANGED_EVENT = "sx:tasks-changed";

/** Tell the task lists on screen to read again. */
export function tasksChanged(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(TASKS_CHANGED_EVENT));
}

/** Run `reread` whenever a task is added, or brought back, anywhere in the
 *  app. */
export function useTasksChanged(reread: () => void): void {
  const latest = useRef(reread);
  useEffect(() => {
    latest.current = reread;
  });
  useEffect(() => {
    const listen = () => latest.current();
    window.addEventListener(TASKS_CHANGED_EVENT, listen);
    return () => window.removeEventListener(TASKS_CHANGED_EVENT, listen);
  }, []);
}

/** Away for longer than this, what is on screen may be old (Home's rule,
 *  dashboard/home-load.ts). */
const AWAY = 60_000;
/** Into the new day by this much, so the server's day has turned as well. */
const TURNED = 5_000;

/** The next midnight on this device, just past it. */
const nextDay = (now: number) =>
  new Date(now - TURNED).setHours(24, 0, 0, 0) + TURNED;

/** A list left open keeps up: it reads again on coming back to the app after
 *  more than a minute away, when a new day starts, and once the connection is
 *  back. */
export function useTasksFresh(): void {
  useEffect(() => {
    let timer: number | undefined;
    // From when what is on screen counts as old.
    let old = nextDay(Date.now());
    const look = () => {
      const now = Date.now();
      if (document.visibilityState !== "visible") {
        old = Math.min(old, now + AWAY);
        return;
      }
      const stale = now >= old;
      old = nextDay(now);
      window.clearTimeout(timer);
      timer = window.setTimeout(look, old - now);
      if (stale) tasksChanged();
    };
    look();
    document.addEventListener("visibilitychange", look);
    window.addEventListener("online", tasksChanged);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", look);
      window.removeEventListener("online", tasksChanged);
    };
  }, []);
}
