/**
 * The new version comes the normal way, by itself (owner, 24 Dec 2026): the
 * next time the person was away for some minutes, and never in the middle of
 * anything (calm.ts).
 *
 * - The website, the iPhone app and an Android app that swaps its own pages:
 *   on coming back, before the first touch.
 * - An Android app that can only close: while it is out of sight. Its next
 *   opening is then the app's own fresh start, with its signed copy, its start
 *   check and its way back to the version before, all as on every start.
 *
 * Android freezes an app it has put aside, and lets its timers run on when the
 * person opens it again: closing then would shut the app in their face. So it
 * closes only when the timer has kept its beat, twice in a row, all the while
 * out of sight.
 */
import type { Way } from "./update-state";

/** Away this long, the app may close itself out of sight. */
export const AWAY_CLOSE_MS = 2 * 60_000;
/** Away this long, the pages may load again on coming back. */
export const AWAY_RETURN_MS = 5 * 60_000;
/** A tap that led out of the app (a call, a sign-in, a file, WhatsApp): the
 *  person comes back to what they were doing, so it waits much longer. */
export const AWAY_AFTER_TAP_MS = 30 * 60_000;
const TAP_LED_OUT_MS = 3_000;
export const BEAT_MS = 15_000;
/** A page out of sight may be woken only once a minute. */
const LATE_BEAT_MS = 75_000;

export type Taker = {
  way: () => Way;
  /** Reads again what waits; `net` asks the server too. */
  reread: (net: boolean) => Promise<void>;
  waiting: () => boolean;
  busy: () => boolean;
  take: () => Promise<boolean>;
  lastTap: () => number;
  lastTouch: () => number;
  /** A new version waited, and this return could not take it. */
  missed: () => void;
};

export function takeByItself(taker: Taker): () => void {
  let awayFrom: number | null = null;
  let need = 0;
  let lastBeat = 0;
  let steady = 0;
  let trying = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  const hidden = () => document.visibilityState === "hidden";
  const stopBeat = () => {
    if (timer !== null) clearInterval(timer);
    timer = null;
  };

  const beat = async () => {
    const now = Date.now();
    steady = now - lastBeat <= LATE_BEAT_MS ? steady + 1 : 0;
    lastBeat = now;
    if (trying || steady < 2 || awayFrom === null || !hidden()) return;
    if (taker.way() !== "close") return;
    if (now - awayFrom < Math.max(AWAY_CLOSE_MS, need)) return;
    trying = true;
    try {
      const asked = Date.now();
      await taker.reread(false);
      // Frozen while asking: the person may be opening the app right now.
      if (Date.now() - asked > BEAT_MS) {
        steady = 0;
        return;
      }
      if (hidden() && awayFrom !== null && taker.waiting() && !taker.busy())
        if (await taker.take()) stopBeat();
    } finally {
      trying = false;
    }
  };

  const leave = () => {
    if (awayFrom !== null) return;
    awayFrom = Date.now();
    lastBeat = awayFrom;
    steady = 0;
    need = awayFrom - taker.lastTap() < TAP_LED_OUT_MS ? AWAY_AFTER_TAP_MS : 0;
    stopBeat();
    timer = setInterval(() => void beat(), BEAT_MS);
  };

  const comeBack = async () => {
    stopBeat();
    if (awayFrom === null) return;
    const back = Date.now();
    const away = back - awayFrom;
    awayFrom = null;
    if (trying || away < Math.max(AWAY_RETURN_MS, need)) return;
    trying = true;
    try {
      const way = taker.way();
      await taker.reread(way === "reload");
      if (!taker.waiting() || hidden()) return;
      if (
        way === "close" ||
        way === "hand" ||
        taker.lastTouch() >= back ||
        taker.busy()
      ) {
        taker.missed();
        return;
      }
      await taker.take();
    } finally {
      trying = false;
    }
  };

  const change = () => (hidden() ? leave() : void comeBack());
  document.addEventListener("visibilitychange", change);
  if (hidden()) leave();
  return () => {
    document.removeEventListener("visibilitychange", change);
    stopBeat();
  };
}
