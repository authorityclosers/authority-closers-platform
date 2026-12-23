/**
 * Back, the app's own: one step in the history while the step before it is a
 * page of this app, so a list comes back with its place and filters; else one
 * step up. A page opened from a notification or a link has nothing behind it,
 * and there Back used to do nothing or leave the app.
 */

type HistoryEntry = { url?: string | null; key?: string };
type AppNavigation = {
  currentEntry?: { index: number; key?: string } | null;
  entries?: () => HistoryEntry[];
};

/** Signing in is not a place to go back to. */
const NOT_A_PLACE = /^\/(login|auth|welcome|account-closed)(\/|$)/;
/** This page's step in the app, on its history entry (older phones). */
export const STEP_KEY = "sxStep";

/** A tap that follows a link here, not one that opens it elsewhere. */
export const plainTap = (event: {
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}) =>
  event.button === 0 &&
  !event.metaKey &&
  !event.ctrlKey &&
  !event.shiftKey &&
  !event.altKey;

let step = 0;

/**
 * The history entries this tab has shown a page of the app on, by the
 * browser's own key for each. After a full load (a refresh, a new version)
 * the browser lists the step before without its address; its key still tells.
 */
const SHOWN = "sx-shown-steps";
const shownSteps = (): unknown[] => {
  try {
    const kept: unknown = JSON.parse(sessionStorage.getItem(SHOWN) ?? "[]");
    return Array.isArray(kept) ? kept : [];
  } catch {
    return [];
  }
};
function keepShown() {
  const { navigation } = window as Window & { navigation?: AppNavigation };
  const key = navigation?.currentEntry?.key;
  const kept = shownSteps();
  if (!key || kept.includes(key)) return;
  try {
    sessionStorage.setItem(SHOWN, JSON.stringify([...kept.slice(-49), key]));
  } catch {
    // Storage is off: Back goes one step up instead.
  }
}

const stateOf = (): Record<string, unknown> => {
  const state: unknown = window.history.state;
  return state && typeof state === "object"
    ? (state as Record<string, unknown>)
    : {};
};

/**
 * Counts the pages opened in this visit on their own history entries, for
 * phones whose browser cannot list its history. Called as each page shows.
 * `same`: the page took its own entry's place, so it stays the same step.
 */
export function markStep(same = false) {
  keepShown();
  const known = stateOf()[STEP_KEY];
  if (typeof known === "number") {
    step = known;
    return;
  }
  if (!same) step += 1;
  window.history.replaceState({ ...stateOf(), [STEP_KEY]: step }, "");
}

/** This page's step, by a name that outlives a refresh; null: it has none. */
export function stepName(): string | null {
  const { navigation } = window as Window & { navigation?: AppNavigation };
  const key = navigation?.currentEntry?.key;
  if (key) return key;
  const own = stateOf()[STEP_KEY];
  return typeof own === "number" ? String(own) : null;
}

/** Tests only: a new visit. */
export function resetStepsForTests() {
  step = 0;
}

/** Whether the step before this page is a page of this app. */
export function cameFromTheApp(): boolean {
  const { navigation } = window as Window & { navigation?: AppNavigation };
  if (navigation?.entries) {
    const index = navigation.currentEntry?.index ?? -1;
    const before = index > 0 ? navigation.entries()[index - 1] : null;
    if (!before) return false;
    if (!before.url) return !!before.key && shownSteps().includes(before.key);
    try {
      const url = new URL(before.url);
      return (
        url.origin === window.location.origin && !NOT_A_PLACE.test(url.pathname)
      );
    } catch {
      return false;
    }
  }
  const here = stateOf()[STEP_KEY];
  return typeof here === "number" && here > 1;
}

/** One step back, or up when this page is the visit's first. */
export function stepBack(
  up: string,
  router: { replace: (href: string) => void } | null | undefined,
) {
  if (cameFromTheApp()) {
    window.history.back();
    return;
  }
  // The page one step up takes this one's entry, so it is the same step.
  step = Math.max(0, step - 1);
  if (router) router.replace(up);
  else window.location.assign(up);
}
