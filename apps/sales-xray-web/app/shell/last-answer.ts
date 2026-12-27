"use client";

/**
 * A screen's last answer in four lines, for any screen that reads one:
 *
 *   const kept = useLastAnswer<Page>("notes", isPage);
 *   const shown = fresh ?? kept.last;       // at once, never an outline over it
 *   read().then((page) => { kept.keep(page); setFresh(page); },
 *               (error) => { kept.refused(error); … });
 *
 * - The same store, limits and forgetting as every other screen (kept-data.ts):
 *   whole for this visit, without full numbers on the device.
 * - `is` says whether what came from the device can be drawn. If not, it is
 *   let go and the screen opens as if nothing were kept.
 * - `last` stays what the screen opened with, unless the server says it is not
 *   theirs (`refused`): then it is gone from the screen too. `keep` and
 *   `refused` belong to the person and name of the moment the read began.
 * - `at` is when `last` was read: a screen whose new read fails says so
 *   (ui/from-before.tsx).
 * - A customer's words and the team (WAITS) stand only once the server has
 *   said in this start who is here; the screen's own outline stands until then.
 */
import { useCallback, useEffect, useState } from "react";

import { identityOf } from "../calls-cache";
import { useWorkspaceAccess } from "../workspace-access";
import { forgetName, keepAnswer, refusedKept, useKeptSince } from "./kept-data";

/** Chats, notes and the team. Call reports wait the same way on their own
 *  (analysis/calls/[callId]/saved-report.tsx). */
const WAITS =
  /^(?:chats:|chat:|notes$|settings:(?:organisation|members|activity)$)/;

export type LastAnswer<T> = {
  last: T | null;
  /** When `last` was read; null without one. */
  at: number | null;
  keep: (value: T) => void;
  /** True when it was let go: no longer theirs, or gone. */
  refused: (error: unknown) => boolean;
  /** Whose it is; null where nothing is kept. */
  owner: string | null;
};

const anything = (value: unknown): boolean => value !== null;

/** Whether `value` can be drawn; what throws while looking can not. */
export function drawable(
  is: (value: unknown) => boolean,
  value: unknown,
): boolean {
  try {
    return is(value);
  } catch {
    return false;
  }
}

export function useLastAnswer<T>(
  /** Null: nothing to keep here now (a search, a shared link). */
  name: string | null,
  is: (value: unknown) => boolean = anything,
): LastAnswer<T> {
  const access = useWorkspaceAccess();
  const who = identityOf(access?.context);
  const owner = name === null ? null : who;
  const confirmed = access?.confirmed !== false;
  const since = useKeptSince<T>(owner, name ?? "");
  const kept = since?.value ?? null;
  const good = kept !== null && drawable(is, kept);
  const damaged = kept !== null && !good;
  useEffect(() => {
    if (damaged && name !== null) forgetName(owner, name);
  }, [damaged, owner, name]);
  const keep = useCallback(
    (value: T) => {
      if (name !== null) keepAnswer(owner, name, value);
    },
    [owner, name],
  );
  // Let go while it stands here: off the screen as well.
  const [gone, setGone] = useState<{
    owner: string | null;
    name: string | null;
  } | null>(null);
  const refused = useCallback(
    (error: unknown) => {
      if (name === null || !refusedKept(owner, name, error)) return false;
      setGone({ owner, name });
      return true;
    },
    [owner, name],
  );
  const stands =
    good &&
    !(gone?.owner === owner && gone.name === name) &&
    (confirmed || !WAITS.test(name ?? ""));
  return {
    last: stands ? kept : null,
    at: stands ? since!.at : null,
    keep,
    refused,
    owner,
  };
}
