/**
 * What an address says after "#". The router keeps the "#..." a page was first
 * opened with and writes the next link's behind it: /chats#chat=<one>#chat=<two>.
 * Only what stands after the last "#" was asked for now, so everything that reads
 * a chat or a lead from the address reads it here.
 */

import { herePath, plainPath } from "./plain-path";

/** From the last "#" on; "" without one. */
export const lastHash = (hash: string): string =>
  hash.includes("#") ? hash.slice(hash.lastIndexOf("#")) : "";

/** What stood behind the "#" when this page was loaded: the one the router
 *  writes behind every plain link to the same address from then on. */
let loaded = typeof window === "undefined" ? "" : window.location.hash;

/** A test's page is loaded again. */
export const loadedWith = (hash: string) => {
  loaded = hash;
};

/** The link pressed last, until a page has read where it led. */
let pressed: { hash: string; pathname: string } | null = null;
if (typeof document !== "undefined")
  document.addEventListener(
    "click",
    (event) => {
      const link = (event.target as Element | null)?.closest?.("a");
      pressed = link ? { hash: link.hash, pathname: link.pathname } : null;
    },
    true,
  );

/**
 * A plain link came here and the router put the first "#..." behind it again:
 * nobody asked for that chat now. Only a pressed link without a "#" of its own
 * says so: an alert or a lead's page that names the same chat gets it. An entry
 * a page has made its own (`mine`) is where the person has been, so Back and a
 * reload keep theirs.
 */
export const isLeftOver = (mine: boolean): boolean => {
  const link = pressed;
  pressed = null;
  return (
    !mine &&
    !!loaded &&
    window.location.hash === loaded &&
    !!link &&
    !link.hash &&
    plainPath(link.pathname) === herePath()
  );
};

/** Its words, by name; the "#" itself may be missing. */
export const hashWords = (hash: string): URLSearchParams =>
  new URLSearchParams(hash.slice(hash.lastIndexOf("#") + 1));

/** The page's own "#...", put right in the address too, on the same entry. */
export function tidyHash(): string {
  const { hash, pathname, search } = window.location;
  const clean = lastHash(hash);
  if (clean !== hash)
    window.history.replaceState(
      window.history.state,
      "",
      pathname + search + clean,
    );
  return clean;
}
