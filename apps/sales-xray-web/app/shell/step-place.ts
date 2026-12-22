import { stepName } from "./step-back";

/**
 * How far down each page of this visit stood, by its step in the history. The
 * browser puts a page back at its place only while it is as long as it was;
 * after a refresh nothing of it is in memory and its list arrives later, so
 * Back opened it at its top. This waits for the list.
 */
const KEPT = "sx-step-places";
const STEPS = 50;
/** How long a page may take to be as long as it was. */
export const PLACE_WAIT_MS = 10_000;

let places: Map<string, number> | null = null;

function known(): Map<string, number> {
  if (places) return places;
  places = new Map();
  try {
    const kept = JSON.parse(sessionStorage.getItem(KEPT) ?? "[]") as unknown[];
    for (const step of kept)
      if (
        Array.isArray(step) &&
        typeof step[0] === "string" &&
        typeof step[1] === "number"
      )
        places.set(step[0], step[1]);
  } catch {
    // Storage is off: after a refresh pages open at their top.
  }
  return places;
}

/** The place kept for the step the browser is on now; 0: its top. */
export function stepPlace(): number {
  const name = stepName();
  return (name !== null && known().get(name)) || 0;
}

/** Keeps the place of each step as its page scrolls, over a refresh too.
 *  `covered`: something else stands in for the page, so the scroll isn't its
 *  own. */
export function keepStepPlaces(covered: () => boolean): () => void {
  const onScroll = () => {
    const name = covered() ? null : stepName();
    if (name !== null) known().set(name, Math.round(window.scrollY));
  };
  const onLeave = () => {
    try {
      const steps = [...known()].slice(-STEPS);
      sessionStorage.setItem(KEPT, JSON.stringify(steps));
    } catch {
      // As above.
    }
  };
  window.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("pagehide", onLeave);
  return () => {
    window.removeEventListener("scroll", onScroll);
    window.removeEventListener("pagehide", onLeave);
  };
}

/** A list a row or two shorter than it was is long enough. */
const NEAR_PX = 240;

/** What a person moves the page with: from then on its place is theirs. */
const HANDS = ["pointerdown", "touchstart", "wheel", "keydown"] as const;

/** Puts the page at `top` as soon as it is long enough, and again if it gets
 *  shorter while it still fills. Ends at the person's first touch, wheel or
 *  key, or when the page goes to a place of its own (the row that was open). */
export function giveStepPlace(top: number): () => void {
  if (top <= 0) return () => undefined;
  const room = () => document.documentElement.scrollHeight - window.innerHeight;
  let first = 0;
  let given = false;
  const give = () => {
    const to = Math.min(top, room());
    if (to < top - NEAR_PX || Math.abs(window.scrollY - to) < 1) return;
    given = true;
    window.scrollTo({ top: to, left: 0, behavior: "instant" });
  };
  const onScroll = () => {
    const now = window.scrollY;
    // Cut short with the page, or this one's own.
    if (Math.abs(now - top) < 1 || now >= room() - 1) return;
    if (given || now > first) end();
  };
  const watch =
    typeof ResizeObserver === "undefined" ? null : new ResizeObserver(give);
  const timer = window.setTimeout(() => end(), PLACE_WAIT_MS);
  // The browser's own step to the place it kept comes first (tab-places.ts).
  const frame = window.requestAnimationFrame(() => {
    give();
    first = window.scrollY;
    window.addEventListener("scroll", onScroll, { passive: true });
  });
  function end() {
    window.clearTimeout(timer);
    window.cancelAnimationFrame(frame);
    watch?.disconnect();
    window.removeEventListener("scroll", onScroll);
    for (const hand of HANDS) window.removeEventListener(hand, end, true);
  }
  for (const hand of HANDS)
    window.addEventListener(hand, end, { capture: true, passive: true });
  give();
  watch?.observe(document.body);
  return end;
}

/** Tests: a refresh. What was written down stays. */
export function forgetStepPlacesForTests() {
  places = null;
}
