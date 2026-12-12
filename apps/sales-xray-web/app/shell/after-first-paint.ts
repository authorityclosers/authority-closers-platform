/**
 * Reads that can wait for the first screen (owner, 12 Dec 2026: a cold open
 * of Leads sent about twenty reads at once to one small API, and the list's
 * own read queued behind them). The shell's extras (Recents, badges, chats,
 * the logo, invitations, the app's config, telemetry) start once the page's
 * main content has drawn, or at the latest FIRST_PAINT_WAIT_MS after the page
 * started, whichever comes first; after that, everything runs at once.
 *
 * Only Leads holds them: it says when its first rows are on screen
 * (markFirstPaint). Every other page reads at once, as before this change, so
 * a call report opens exactly as it did (the phone call-report gate saw the
 * held reads land while its frames were taken, release 1.126.0, 12 Dec 2026).
 * Only a first read moves: a read asked after the first paint, a poll, a
 * refresh on focus, all go as before.
 *
 * Nothing here decides access or what is shown; it only orders reads.
 */
/** The longest a read waits for the first paint, from the page's start. */
export const FIRST_PAINT_WAIT_MS = 2500;
/** Once painted, how long the waiting reads give the browser to draw. */
const IDLE_WAIT_MS = 300;

type Waiting = {
  open: boolean;
  queue: Set<() => void>;
  timer: number | null;
  /** When the wait began: the page's start (0), or a test's own start. */
  from: number;
};
let state: Waiting | null = null;

const since = () =>
  typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : 0;

// Under test every case starts painted, whatever a case stubs later
// (resetFirstPaintForTests closes it for a case).
const UNDER_TEST = process.env.NODE_ENV === "test";

/** Whether a page at this address holds its first extra reads: Leads only. */
export function holdsFirstReads(pathname: string): boolean {
  return /(^|\/)leads(\/|$)/.test(pathname);
}

function waiting(): Waiting {
  if (state) return state;
  // On the server there is no paint to wait for; a page other than Leads
  // does not wait either.
  const open =
    typeof window === "undefined" ||
    UNDER_TEST ||
    !holdsFirstReads(window.location?.pathname ?? "");
  state = { open, queue: new Set(), timer: null, from: 0 };
  if (!open) arm(state);
  return state;
}

function arm(at: Waiting) {
  at.timer = window.setTimeout(
    markFirstPaint,
    Math.max(0, FIRST_PAINT_WAIT_MS - (since() - at.from)),
  );
}

/** After the browser has drawn: an idle moment, else the next frame. */
function whenIdle(run: () => void) {
  const idle = (
    window as Window & {
      requestIdleCallback?: (
        callback: () => void,
        options?: { timeout: number },
      ) => number;
    }
  ).requestIdleCallback;
  if (typeof idle === "function") idle(run, { timeout: IDLE_WAIT_MS });
  else if (typeof window.requestAnimationFrame === "function")
    window.requestAnimationFrame(() => window.setTimeout(run, 0));
  else window.setTimeout(run, 0);
}

/** The page's main content is on screen: the waiting reads may go. */
export function markFirstPaint() {
  const at = waiting();
  if (at.open) return;
  at.open = true;
  if (at.timer !== null) window.clearTimeout(at.timer);
  at.timer = null;
  const queued = [...at.queue];
  at.queue.clear();
  if (queued.length) whenIdle(() => queued.forEach((run) => run()));
}

/** Whether the first paint is behind us (reads go at once). */
export function firstPaintDone(): boolean {
  return waiting().open;
}

/**
 * Run `read` once the first paint is done: now if it already is. Returns a
 * cancel for an effect's cleanup (a read not started yet never starts).
 */
export function afterFirstPaint(read: () => void): () => void {
  const at = waiting();
  if (at.open) {
    read();
    return () => undefined;
  }
  let live = true;
  const run = () => {
    if (live) read();
  };
  at.queue.add(run);
  return () => {
    live = false;
    at.queue.delete(run);
  };
}

/** The same as a promise, for a chain (never rejects). */
export function firstPaint(): Promise<void> {
  return new Promise((resolve) => afterFirstPaint(resolve));
}

/** Tests: start over, painted (`open`) or waiting for the paint. */
export function resetFirstPaintForTests(
  open = true,
  wait = FIRST_PAINT_WAIT_MS,
) {
  if (state?.timer != null && typeof window !== "undefined")
    window.clearTimeout(state.timer);
  // `wait` longer than the default: only markFirstPaint opens it.
  state = {
    open,
    queue: new Set(),
    timer: null,
    from: since() - (FIRST_PAINT_WAIT_MS - wait),
  };
  if (!open && typeof window !== "undefined") arm(state);
}
