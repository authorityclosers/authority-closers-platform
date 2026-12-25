/**
 * The way in and out of the training screens. Every question is a step of the
 * browser's history, so Back is one question; leaving takes all those steps
 * away again, so Back from Settings never lands in the middle of a question.
 */
export const HUB = "/settings/ai-replies";

const KEY = "sx:ai-training-from-hub";
type Way = { sxTrainDepth?: number; sxTrainHub?: boolean } | null;
const wayOf = () => window.history.state as Way;

/** How many questions deep this visit is. */
export const depthOf = () => wayOf()?.sxTrainDepth ?? 0;

/** A tap in the hub: the hub is the entry before this screen. */
export function comesFromHub() {
  try {
    window.sessionStorage.setItem(KEY, "1");
  } catch {
    // Not known: the hub is opened new instead.
  }
}

/** On opening a screen: what the tap before it said is kept on its entry. */
export function markWay() {
  try {
    if (!window.sessionStorage.getItem(KEY)) return;
    window.sessionStorage.removeItem(KEY);
    window.history.replaceState({ ...wayOf(), sxTrainHub: true }, "");
  } catch {
    // The same as above.
  }
}

/** Leaves for `href` and takes this visit's own steps out of the history. */
export function leaveFor(href: string, replace: (href: string) => void) {
  const way = wayOf();
  const depth = depthOf();
  if (href === HUB && way?.sxTrainHub) return window.history.go(-depth - 1);
  if (!depth) return replace(href);
  let gone = false;
  const on = () => {
    if (gone) return;
    gone = true;
    replace(href);
  };
  window.addEventListener("popstate", on, { once: true });
  // A browser that dropped those entries says nothing: leave all the same.
  window.setTimeout(on, 500);
  window.history.go(-depth);
}

/** What was asked in "Try it" by itself, asked again once its answer is
 *  changed. It stays in memory: nobody's words go into an address. */
let carried: string | null = null;
export const carry = (asked: string | null) => {
  carried = asked;
};
export const carriedAsk = () => carried;
