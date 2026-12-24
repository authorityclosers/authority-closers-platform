/**
 * A menu that floats over the page uses the browser's top layer (popover). A
 * WebView from before Chrome 114 has none: the menu then stood inside its own
 * row, under the rows after it, and a moving row carried it out of its place.
 * There it is drawn at the end of the page, or of the sheet it is in.
 */

/** Where such a menu is drawn; null where the browser has popovers. */
export function topPlace(from: Element | null): Element | null {
  if (!from || typeof CSS === "undefined" || !CSS.supports) return null;
  if (CSS.supports("selector(:popover-open)")) return null;
  return from.closest("dialog") ?? document.body;
}

/** Over the bars and the corner's cards, as the top layer is. */
export const TOP_PLACE_LAYER = "1200";
