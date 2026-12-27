"use client";

/**
 * One pattern for a read that failed or hangs (v1.96 device polish, lane P:
 * on a backend 502, Plan showed three "Loading…" lines for ever, Leads swapped
 * shells and Home said it twice). The screen keeps its header and whatever it
 * already shows; one amber card says what didn't load, with Try again. A read
 * still loading after 8 seconds counts as failed (useLoadDeadline), so no
 * screen says "Loading…" for ever.
 */
import { CloudOff, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";

import styles from "./didnt-load.module.css";

export const LOAD_DEADLINE_MS = 8_000;

/** True once `loading` has stayed true for 8 s; false again as soon as it stops,
 *  or as another `attempt` starts (Try again pressed while the first still
 *  hangs: without it the press showed nothing). */
export function useLoadDeadline(
  loading: boolean,
  ms: number = LOAD_DEADLINE_MS,
  attempt = 0,
): boolean {
  const [late, setLate] = useState<number | null>(null);
  if (!loading && late !== null) setLate(null);
  useEffect(() => {
    if (!loading) return;
    const timer = window.setTimeout(() => setLate(attempt), ms);
    return () => window.clearTimeout(timer);
  }, [loading, ms, attempt]);
  return loading && late === attempt;
}

export function DidntLoad({
  what,
  note = "What's already on screen is safe.",
  busy = false,
  onRetry,
}: {
  /** What didn't load, as the card's title says it: "Your plan". */
  what: string;
  note?: string;
  /** It is being read again: the card stays until that has answered. */
  busy?: boolean;
  onRetry?: () => void;
}) {
  return (
    <section className={styles.card} role="alert" data-didnt-load="">
      <span className={styles.icon} aria-hidden="true">
        <CloudOff size={18} />
      </span>
      <div className={styles.copy}>
        <b>{what} didn&apos;t load</b>
        <p>{note}</p>
      </div>
      {onRetry ? (
        <button
          data-sx-feature="ui_didnt_load_try_again"
          type="button"
          className={styles.retry}
          disabled={busy}
          onClick={onRetry}
        >
          <RefreshCw size={15} aria-hidden="true" />{" "}
          {busy ? "Trying again" : "Try again"}
        </button>
      ) : null}
    </section>
  );
}
