/** Bounded, cancellable GETs for report screens. Never use this for writes. */
export const REPORT_READ_TIMEOUT_MS = 15_000;

export function reportStatus(error: unknown): number | null {
  return error instanceof Error &&
    "status" in error &&
    typeof error.status === "number"
    ? error.status
    : null;
}

export function reportReadMessage(error: unknown): string {
  const status = reportStatus(error);
  if (status === 401) return "Sign in again to see your reports.";
  if (status === 403)
    return "You don't have access to this report in this workspace.";
  return "The report couldn't load. Check your connection and try again.";
}

async function attempt<T>(
  read: (signal: AbortSignal) => Promise<T>,
  signal: AbortSignal,
  wait: number,
): Promise<T> {
  const cancelled = () =>
    new DOMException("The report read was cancelled.", "AbortError");
  if (signal.aborted) throw cancelled();
  const controller = new AbortController();
  let stop!: (error: unknown) => void;
  const stopped = new Promise<never>((_, reject) => {
    stop = reject;
  });
  const cancel = () => {
    stop(cancelled());
    controller.abort();
  };
  const timer = setTimeout(() => {
    stop(new DOMException("The report read timed out.", "TimeoutError"));
    controller.abort();
  }, wait);
  signal.addEventListener("abort", cancel, { once: true });
  try {
    // Bound readers backed by a shared early read too, even if it ignores abort.
    return await Promise.race([
      Promise.resolve().then(() => {
        if (controller.signal.aborted) throw cancelled();
        return read(controller.signal);
      }),
      stopped,
    ]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
  }
}

/**
 * One retry for a dropped connection, timeout or server failure; no auth retry.
 * A report over a whole period may say that it takes longer (`wait`). When its
 * first answer was slow to fail, it is not asked for again by itself: the
 * server would count the same period twice.
 */
export async function readReport<T>(
  read: (signal: AbortSignal) => Promise<T>,
  signal: AbortSignal,
  wait = REPORT_READ_TIMEOUT_MS,
): Promise<T> {
  for (let tries = 0; ; tries++) {
    const began = Date.now();
    try {
      return await attempt(read, signal, wait);
    } catch (error) {
      if (signal.aborted) throw error;
      const status = reportStatus(error);
      const transient =
        error instanceof TypeError ||
        (error instanceof DOMException && error.name === "TimeoutError") ||
        status === 0 ||
        status === 408 ||
        (status !== null && status >= 500);
      const slow =
        wait > REPORT_READ_TIMEOUT_MS &&
        Date.now() - began >= REPORT_READ_TIMEOUT_MS;
      if (tries || slow || !transient) throw error;
    }
  }
}
