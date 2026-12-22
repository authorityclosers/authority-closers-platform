/**
 * The one action of a screen that failed. The first tap draws the screen
 * again in place; if it fails again soon, the next tap starts the app afresh,
 * so nobody has to choose between "try again" and "reload".
 */
export const TRY_AGAIN_MS = 60_000;

let triedAt = -Infinity;

export function tryScreenAgain(
  reset: () => void,
  reload: () => void = () => window.location.reload(),
  now = Date.now(),
): void {
  if (now - triedAt < TRY_AGAIN_MS) {
    triedAt = -Infinity;
    reload();
    return;
  }
  triedAt = now;
  reset();
}
