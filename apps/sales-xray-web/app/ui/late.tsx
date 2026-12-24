"use client";

/**
 * A part of the app whose code loads apart from its page: a sheet, a dialog, a
 * view behind a tab. Drawn in the same moment when its code is here, and never
 * at the cost of the page around it (23 Dec 2026):
 *
 * - React keeps a part that suspends (next/dynamic, React.lazy) off the screen
 *   for at least 0.3 s, even with its code loaded: a day's first lead opened in
 *   415 ms, the second in 71.
 * - A part without a boundary of its own put the whole page back to its
 *   outline until it came, and lost the place in it.
 *
 * Nothing of it is drawn on the server, as with `ssr: false`. To have its code
 * here before the tap: ReadyParts (ready-parts.tsx).
 *
 * A big part drawn in the tap keeps the tap itself waiting on a slow phone: with
 * `paintFirst` its place is held for one frame, code here or not, and the part
 * follows as soon as that is on screen (24 Dec 2026).
 */
import {
  type ComponentType,
  type ReactElement,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";

type Now<Props> = { Part: ComponentType<Props> | null; cause: unknown };

export type Loads = { load: () => Promise<void> };
export type LatePart<Props> = ((props: Props) => ReactElement | null) & Loads;

/** Longest wait for a frame that doesn't come (the app out of sight). */
const FRAME_WAIT_MS = 250;

/** Runs once the next frame is on screen; the answer calls it off. */
function afterPaint(run: () => void): () => void {
  let timer = window.setTimeout(run, FRAME_WAIT_MS);
  const frame = window.requestAnimationFrame(() => {
    window.clearTimeout(timer);
    timer = window.setTimeout(run, 0);
  });
  return () => {
    window.cancelAnimationFrame(frame);
    window.clearTimeout(timer);
  };
}

export function late<Props extends object>(
  load: () => Promise<ComponentType<Props>>,
  /** What holds the part's place until its code is here; it gets the part's
   *  own props, so it can offer the same way back. */
  Waiting: ComponentType<Props> | null = null,
  /** Whether what holds its place is painted first, for the props it opens with. */
  paintFirst: (props: Props) => boolean = () => false,
): LatePart<Props> {
  const none: Now<Props> = { Part: null, cause: null };
  let now = none;
  let coming: Promise<void> | null = null;
  const shown = new Set<() => void>();
  const say = (next: Now<Props>) => {
    now = next;
    shown.forEach((draw) => draw());
  };
  /** Never fails: a part on screen says so, any other asks again when opened. */
  const begin = () =>
    (coming ??= load().then(
      (Part) => say({ Part, cause: null }),
      (cause: unknown) => {
        coming = null;
        if (shown.size) say({ Part: null, cause });
      },
    ));
  const listen = (draw: () => void) => {
    shown.add(draw);
    void begin();
    return () => {
      shown.delete(draw);
      if (!shown.size && now.cause) now = none;
    };
  };
  function Late(props: Props) {
    const { Part, cause } = useSyncExternalStore(
      listen,
      () => now,
      () => none,
    );
    const [holding, setHolding] = useState(
      () => !!Waiting && paintFirst(props),
    );
    useEffect(
      () => (holding ? afterPaint(() => setHolding(false)) : undefined),
      [holding],
    );
    // The page's own error screen says it, with Try again (try-screen-again.ts).
    if (cause) throw cause;
    if (Part && !holding) return <Part {...props} />;
    return Waiting ? <Waiting {...props} /> : null;
  }
  Late.load = begin;
  return Late;
}
