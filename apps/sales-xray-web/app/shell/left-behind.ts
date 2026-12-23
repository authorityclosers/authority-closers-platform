"use client";

import { useLayoutEffect, type RefObject } from "react";

/**
 * Marks a layer drawn straight into the page's body (a lead's page, the bar of
 * a selection) while the tab it belongs to is left. A kept tab's own box leaves
 * the document (kept-tabs.tsx); such a layer stays in it, unseen, and a rule
 * that asks "is a lead open?" has to know it apart. An attribute of its own, not
 * the style React hides it with: a rule that asks for [style] inside :has()
 * styles the whole page again on every frame of a scroll.
 */
export function useLeftBehind(
  layer: RefObject<HTMLElement | null>,
  open = true,
) {
  useLayoutEffect(() => {
    const node = layer.current;
    if (!open || !node) return;
    node.removeAttribute("data-left-behind");
    // React stops a left tab's effects and starts them when it is back.
    return () => node.setAttribute("data-left-behind", "");
  }, [layer, open]);
}
