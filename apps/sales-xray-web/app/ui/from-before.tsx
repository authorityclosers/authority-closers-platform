"use client";

/**
 * Numbers or rows from an earlier visit whose new read failed: they stay, and
 * the screen says from when they are, with Try again.
 *
 * - A whole screen's: the "didn't load" card (didnt-load.tsx) with
 *   `beforeNote(at)` under its title.
 * - One part of a screen's: FromBefore, a line under the part.
 */
import styles from "./from-before.module.css";

const ZONE = { timeZone: "Asia/Kolkata" } as const;
const DAY = new Intl.DateTimeFormat("en-CA", ZONE);
const WEEKDAY = new Intl.DateTimeFormat("en-IN", { ...ZONE, weekday: "short" });
const CLOCK = new Intl.DateTimeFormat("en-IN", {
  ...ZONE,
  hour: "numeric",
  minute: "2-digit",
});
const A_DAY = 24 * 60 * 60 * 1000;

/** "today, 2:20 pm", "yesterday, 6:40 pm", or "Fri, 6:40 pm": what is kept is
 *  three days old at most (kept-data.ts), so a weekday names one day. */
export function whenWords(at: number, now = Date.now()): string {
  const day = DAY.format(at);
  const name =
    day === DAY.format(now)
      ? "today"
      : day === DAY.format(now - A_DAY)
        ? "yesterday"
        : WEEKDAY.format(at);
  // "4:20 am" never breaks over two lines.
  return `${name}, ${CLOCK.format(at).replace(/\s/g, "\u00a0")}`;
}

/** Under a "didn't load" title, while the last answer stays on screen. */
export const beforeNote = (at: number) =>
  `What you see is from ${whenWords(at)}.`;

export function FromBefore({
  at,
  busy = false,
  onRetry,
}: {
  at: number;
  /** It is being read again. */
  busy?: boolean;
  onRetry: () => void;
}) {
  return (
    <p className={styles.line} role="status" data-from-before="">
      <span>Not updated since {whenWords(at)}</span>{" "}
      <button
        data-sx-feature="ui_from_before_try_again"
        type="button"
        className={styles.again}
        disabled={busy}
        onClick={onRetry}
      >
        {busy ? "Trying again" : "Try again"}
      </button>
    </p>
  );
}
