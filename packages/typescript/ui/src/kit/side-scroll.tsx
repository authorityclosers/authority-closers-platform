"use client";

/**
 * A row that scrolls sideways inside itself (owner bugs #43–#47, 27 Oct 2026:
 * on a phone the Connections bars stacked their labels, ran off the screen and
 * pushed every card past its edge). A scroller's automatic minimum width is 0,
 * so it never widens the page the way a bare segmented control in a grid did;
 * the chosen item comes into view; and the row fades at an edge only while
 * something sits past it.
 */

import { useEffect, useRef, useState, type ReactNode } from "react";

import styles from "./side-scroll.module.css";

/** The fades' class, for a row that scrolls on its own (the hub's tab row). */
export const sideScrollFades = styles.fades;

/**
 * Brings the item matching `selector` into view whenever `chosen` changes, and
 * gives the row's fades as data attributes while something is past an edge.
 */
export function useSideScroll<T extends HTMLElement>(
  selector: string,
  chosen: string,
) {
  const ref = useRef<T>(null);
  const [edges, setEdges] = useState({ less: false, more: false });
  useEffect(() => {
    const row = ref.current;
    if (!row) return;
    const bringIn = () => {
      const item = row.querySelector<HTMLElement>(selector);
      if (!item) return;
      const { offsetLeft: left, offsetWidth: width } = item;
      const room = row.clientWidth;
      // Past the edge: brought in with room to spare for the fade.
      if (left + width > room) row.scrollLeft = left + width - room + 32;
      // Before the edge, half out of view when it was tapped: back in the same way.
      else if (left < row.scrollLeft) row.scrollLeft = Math.max(0, left - 32);
    };
    const measure = () => {
      const less = row.scrollLeft > 1;
      const more = row.scrollLeft + row.clientWidth < row.scrollWidth - 1;
      setEdges((now) =>
        now.less === less && now.more === more ? now : { less, more },
      );
    };
    // With the frame that draws it: measured inside the tap, the row laid the
    // whole page out once more before anything showed.
    const frame = requestAnimationFrame(() => {
      bringIn();
      measure();
    });
    // The row and what it holds: its items grow with the text size and change
    // as counts arrive, which the row's own box never shows (Leads L1 judge,
    // 8 Nov 2026: at 130% "All Lea" was cut with no fade).
    const resize =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(measure);
    const watch = () => {
      resize?.disconnect();
      resize?.observe(row);
      for (const item of Array.from(row.children)) resize?.observe(item);
    };
    watch();
    const items =
      typeof MutationObserver === "undefined"
        ? null
        : new MutationObserver(() => {
            watch();
            measure();
          });
    items?.observe(row, { childList: true });
    row.addEventListener("scroll", measure, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      resize?.disconnect();
      items?.disconnect();
      row.removeEventListener("scroll", measure);
    };
  }, [selector, chosen]);
  return {
    ref,
    edges: {
      "data-less": edges.less ? "" : undefined,
      "data-more": edges.more ? "" : undefined,
    },
  };
}

/**
 * A segmented control (or any row of buttons) that keeps each label on one
 * line and scrolls inside itself where it doesn't fit; the pressed item
 * (`aria-pressed`) comes into view.
 */
export function SideScroll({
  chosen,
  className,
  children,
}: {
  /** The chosen item's key: when it changes, it comes into view. */
  chosen: string;
  className?: string;
  children: ReactNode;
}) {
  const { ref, edges } = useSideScroll<HTMLDivElement>(
    '[aria-pressed="true"]',
    chosen,
  );
  return (
    <div
      ref={ref}
      className={`${styles.row} ${styles.fades}${className ? ` ${className}` : ""}`}
      {...edges}
    >
      {children}
    </div>
  );
}
