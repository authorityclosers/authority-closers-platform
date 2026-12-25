/**
 * What an address says after "#". The router keeps the "#..." a page was first
 * opened with and writes the next link's behind it: /chats#chat=<one>#chat=<two>.
 * Only what stands after the last "#" was asked for now, so everything that reads
 * a chat or a lead from the address reads it here.
 */

/** From the last "#" on; "" without one. */
export const lastHash = (hash: string): string =>
  hash.includes("#") ? hash.slice(hash.lastIndexOf("#")) : "";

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
