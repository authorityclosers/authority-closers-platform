"use client";

import { useEffect, useState } from "react";
import { readBadge, type Badge } from "../leads/badge-client";
import { readTasks, type TaskList } from "../leads/leads-client";
import { TASKS_CHANGED_EVENT } from "../leads/tasks-changed";
import { OLDER_CHANGED } from "../shell/calm/older/older-client";
import { useWorkspaceAccess } from "../workspace-access";

export function useFreshBadge(live: boolean, includeTasks: boolean) {
  const access = useWorkspaceAccess();
  const tenant = access?.context?.tenantId;
  const person = access?.context?.personId;
  const identity = live && tenant && person ? `${tenant}:${person}` : null;
  const [saved, setSaved] = useState<{
    identity: string;
    badge: Badge | null;
    tasks: TaskList["counts"] | null;
  } | null>(null);

  useEffect(() => {
    if (!identity) return;
    let request: AbortController | null = null;
    const refresh = () => {
      if (document.hidden) return;
      request?.abort();
      const controller = new AbortController();
      request = controller;
      const signal = controller.signal;
      const tasks = includeTasks
        ? readTasks("today", signal).then(
            (list) => list.counts,
            () => null,
          )
        : null;
      void Promise.all([readBadge(signal, true), tasks]).then(
        ([badge, counts]) => {
          if (signal.aborted) return;
          setSaved((previous) => ({
            identity,
            badge:
              badge && badge !== "off"
                ? badge
                : previous?.identity === identity
                  ? previous.badge
                  : null,
            tasks:
              counts ??
              (previous?.identity === identity ? previous.tasks : null),
          }));
        },
      );
    };
    refresh();
    const timer = window.setInterval(refresh, 120_000);
    window.addEventListener("focus", refresh);
    window.addEventListener(OLDER_CHANGED, refresh);
    if (includeTasks) window.addEventListener(TASKS_CHANGED_EVENT, refresh);
    return () => {
      request?.abort();
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      window.removeEventListener(OLDER_CHANGED, refresh);
      window.removeEventListener(TASKS_CHANGED_EVENT, refresh);
    };
  }, [identity, includeTasks]);

  const current = saved?.identity === identity ? saved : null;
  const late = current?.badge?.overdue ?? 0;
  return {
    late,
    due: Math.max(late, current?.badge?.to_call ?? 0),
    tasks: includeTasks ? (current?.tasks ?? null) : null,
  };
}
