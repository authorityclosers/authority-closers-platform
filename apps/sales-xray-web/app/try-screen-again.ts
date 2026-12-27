/**
 * The one action of a screen that failed. The first tap draws the screen
 * again in place; if it fails again soon, the next tap starts the app afresh,
 * so nobody has to choose between "try again" and "reload".
 */
export const TRY_AGAIN_MS = 60_000;

let triedAt = -Infinity;

/** A release replaced the files this screen was still to load. */
export const filesReplaced = (error: unknown) =>
  error instanceof Error &&
  (error.name === "ChunkLoadError" ||
    /load(ing)? (css )?chunk|dynamically imported module|importing a module script/i.test(
      error.message,
    ));

export function tryScreenAgain(
  reset: () => void,
  error?: unknown,
  reload: () => void = () => window.location.reload(),
  now = Date.now(),
): void {
  // Drawing again would ask for the same files: only the new version has them.
  if (now - triedAt < TRY_AGAIN_MS || filesReplaced(error)) {
    triedAt = -Infinity;
    reload();
    return;
  }
  triedAt = now;
  reset();
}
