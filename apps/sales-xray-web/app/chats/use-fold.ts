import { useLayoutEffect, useRef } from "react";

const FOLD_MS = 260;

/** A row that comes and goes with what it holds: its room opens and closes in one
 *  short movement, so the words above it never jump. */
export function useFold() {
  const row = useRef<HTMLDivElement>(null);
  const tall = useRef<number | null>(null);
  useLayoutEffect(() => {
    const box = row.current;
    // What stands in it is measured, not the row: that one may be moving.
    const now = box?.firstElementChild
      ? (box.firstElementChild as HTMLElement).offsetHeight
      : 0;
    const was = tall.current;
    tall.current = box ? now : null;
    if (
      !box?.animate ||
      was === null ||
      was === now ||
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    )
      return;
    box.animate(
      [
        { height: `${was}px`, overflow: "clip" },
        { height: `${now}px`, overflow: "clip" },
      ],
      { duration: FOLD_MS, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
    );
  });
  return row;
}
