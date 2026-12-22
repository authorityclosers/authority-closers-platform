/**
 * Answering a size change that changes the page.
 *
 * A ResizeObserver tells its news inside the frame being drawn. An answer that
 * moves the page there and then (a bar's room, a row's height) changes other
 * watched sizes in the same frame, and the browser says "ResizeObserver loop
 * completed with undelivered notifications". So such an answer waits for the
 * next frame, once, however many sizes changed.
 */

export type SizeWatch = Pick<
  ResizeObserver,
  "observe" | "unobserve" | "disconnect"
>;

/** `answer` once in the next frame, however often it is asked for. */
export function inNextFrame(answer: () => void): {
  ask: () => void;
  cancel: () => void;
} {
  let frame: number | null = null;
  return {
    ask: () => {
      frame ??= requestAnimationFrame(() => {
        frame = null;
        answer();
      });
    },
    cancel: () => {
      if (frame !== null) cancelAnimationFrame(frame);
      frame = null;
    },
  };
}

/** Watches sizes and answers in the next frame; null where sizes can't be
 *  watched. Disconnecting also drops an answer still to come. */
export function watchSizes(answer: () => void): SizeWatch | null {
  if (typeof ResizeObserver === "undefined") return null;
  const next = inNextFrame(answer);
  const observer = new ResizeObserver(next.ask);
  return {
    observe: (target, options) => observer.observe(target, options),
    unobserve: (target) => observer.unobserve(target),
    disconnect: () => {
      next.cancel();
      observer.disconnect();
    },
  };
}

/** The browser's own note about sizes, not a fault of the page: nothing is
 *  lost, the rest is told in the next frame. */
export function isResizeNote(message: unknown): boolean {
  return typeof message === "string" && message.startsWith("ResizeObserver");
}
