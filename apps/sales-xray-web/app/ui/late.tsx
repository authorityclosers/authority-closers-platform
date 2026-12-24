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
 */
import {
  type ComponentType,
  type ReactElement,
  useSyncExternalStore,
} from "react";

type Now<Props> = { Part: ComponentType<Props> | null; cause: unknown };

export type Loads = { load: () => Promise<void> };
export type LatePart<Props> = ((props: Props) => ReactElement | null) & Loads;

export function late<Props extends object>(
  load: () => Promise<ComponentType<Props>>,
  /** What holds the part's place until its code is here; it gets the part's
   *  own props, so it can offer the same way back. */
  Waiting: ComponentType<Props> | null = null,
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
    // The page's own error screen says it, with Try again (try-screen-again.ts).
    if (cause) throw cause;
    if (Part) return <Part {...props} />;
    return Waiting ? <Waiting {...props} /> : null;
  }
  Late.load = begin;
  return Late;
}
