"use client";

/** A box of words that is cut says so with a soft edge below, since phones show
 *  no scroll bar: the frame around it (`data-edge`) gets `data-more` while more
 *  follows. */

import { useEffect, useLayoutEffect, type RefObject } from "react";

/** The room under the last line, and part pixels. */
const REST_PX = 12;

export function markMore(box: HTMLElement | null) {
  box
    ?.closest("[data-edge]")
    ?.toggleAttribute(
      "data-more",
      box.scrollHeight - box.scrollTop - box.clientHeight > REST_PX,
    );
}

/** Looked at again when its words or its size change; scrolling calls markMore. */
export function useMore(box: RefObject<HTMLElement | null>, words: string) {
  useLayoutEffect(() => markMore(box.current), [box, words]);
  useEffect(() => {
    const node = box.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(() => markMore(node));
    watch.observe(node);
    return () => watch.disconnect();
  }, [box]);
}
