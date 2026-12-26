"use client";

/**
 * One part of Growth that reads on its own (the hours, how sales are going,
 * the money won): what it showed last stands at once while it is read again.
 * When that read fails the old numbers stay, and say from when they are
 * (PartBefore), with Try again.
 *
 * The page's own numbers are the same, in performance-view.tsx. When they
 * failed too, the page's card says it once for everything as old as they are,
 * and its Try again reads every part again.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";

import { noLongerTheirs } from "../shell/kept-safe";
import { useLastAnswer } from "../shell/last-answer";
import { FromBefore } from "../ui/from-before";

/** `round`: the page's Try again. `from`: what the page's own card says its
 *  numbers are from, or null when they are fresh. */
export const GrowthReads = createContext<{
  round: number;
  from: number | null;
}>({ round: 0, from: null });

export type KeptRead<T> = {
  value: T | null;
  /** Its last read failed; `value` is from before then, or null. */
  failed: boolean;
  /** From when the numbers on screen are, once their new read failed. */
  before: number | null;
  busy: boolean;
  again: () => void;
};

export function useKeptRead<T>(
  /** What it is kept under, which names all that is asked; null: not asked. */
  name: string | null,
  is: (value: unknown) => boolean,
  read: (signal: AbortSignal) => Promise<T>,
): KeptRead<T> {
  const { last, at, keep, refused } = useLastAnswer<T>(name, is);
  const page = useContext(GrowthReads);
  const [mine, setMine] = useState(0);
  const round = page.round + mine;
  const [got, setGot] = useState<{
    name: string;
    round: number;
    value: T | null;
    at: number;
    failed: boolean;
  } | null>(null);
  const reader = useRef(read);
  useEffect(() => {
    reader.current = read;
  });
  useEffect(() => {
    if (name === null) return;
    const controller = new AbortController();
    reader.current(controller.signal).then(
      (value) => {
        if (controller.signal.aborted) return;
        keep(value);
        setGot({ name, round, value, at: Date.now(), failed: false });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        refused(error);
        // Numbers already read here stay when reading them again fails.
        setGot((now) => {
          const stays = now?.name === name && !noLongerTheirs(error);
          return {
            name,
            round,
            value: stays ? now.value : null,
            at: stays ? now.at : 0,
            failed: true,
          };
        });
      },
    );
    return () => controller.abort();
  }, [name, round, keep, refused]);
  const answer = got?.name === name ? got : null;
  const fresh = answer?.value ?? null;
  const value = fresh ?? last;
  const failed = answer?.failed ?? false;
  return {
    value,
    failed,
    before:
      failed && value !== null ? (fresh === null ? at : answer!.at) : null,
    busy: failed && answer!.round !== round,
    again: useCallback(() => setMine((count) => count + 1), []),
  };
}

/** As old as the page's own numbers, whose card has said it: read moments
 *  before or after them. */
const SAME_VISIT_MS = 10 * 60_000;

/** "Not updated since yesterday, 6:40 pm. Try again" */
export function PartBefore({
  read,
}: {
  read: Pick<KeptRead<unknown>, "before" | "busy" | "again">;
}) {
  const { from } = useContext(GrowthReads);
  if (read.before === null) return null;
  if (from !== null && read.before > from - SAME_VISIT_MS) return null;
  return <FromBefore at={read.before} busy={read.busy} onRetry={read.again} />;
}
