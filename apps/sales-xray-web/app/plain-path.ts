/**
 * An address's path without its end slash. The phone app's own copy of the
 * pages ends every address with one ("/leads/?lead=…"), the website none:
 * whatever compares a path compares it through this.
 */
export function plainPath(path: string): string {
  return path.replace(/\/+$/, "") || "/";
}

/** The page this window is on, without the end slash. */
export function herePath(): string {
  return plainPath(window.location.pathname);
}
