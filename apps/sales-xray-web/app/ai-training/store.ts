"use client";

/**
 * The training as it was last read, one for all its screens: the hub under
 * the flow shows what was just answered without a read of its own.
 */
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

import { useWorkspaceAccess } from "../workspace-access";
import { LeadsError } from "../leads/leads-client";
import { readTraining, type TrainingView } from "./client";

let kept: { who: string; view: TrainingView } | null = null;
const listeners = new Set<() => void>();

const subscribe = (tell: () => void) => {
  listeners.add(tell);
  return () => void listeners.delete(tell);
};

export function keepTraining(who: string, view: TrainingView) {
  kept = { who, view };
  listeners.forEach((tell) => tell());
}
/** For the tests: nothing was read yet. */
export function forgetTraining() {
  kept = null;
}

export type Training = Readonly<{
  view: TrainingView | null;
  failed: boolean;
  /** This person may not see it: trying again changes nothing. */
  denied: boolean;
  retry: () => void;
  /** A write answered with the newest state. */
  set: (view: TrainingView) => void;
  read: () => Promise<TrainingView | null>;
}>;

export function useTraining(): Training {
  const context = useWorkspaceAccess()?.context;
  const who = context ? `${context.personId}:${context.tenantId}` : "";
  const view = useSyncExternalStore(
    subscribe,
    () => (kept?.who === who ? kept.view : null),
    () => null,
  );
  const [failed, setFailed] = useState(false);
  const [denied, setDenied] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    readTraining(controller.signal)
      .then((found) => {
        if (controller.signal.aborted) return;
        setFailed(false);
        setDenied(false);
        keepTraining(who, found);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setDenied(error instanceof LeadsError && error.status === 403);
        setFailed(true);
      });
    return () => controller.abort();
  }, [who, attempt]);
  const set = useCallback(
    (next: TrainingView) => keepTraining(who, next),
    [who],
  );
  const read = useCallback(async () => {
    const found = await readTraining().catch(() => null);
    if (found) keepTraining(who, found);
    return found;
  }, [who]);
  return {
    view,
    // What is on the screen stays there on a weak connection.
    failed: failed && !view,
    denied,
    retry: useCallback(() => {
      setFailed(false);
      setAttempt((value) => value + 1);
    }, []),
    set,
    read,
  };
}
