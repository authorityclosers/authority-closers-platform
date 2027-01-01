"use client";

/**
 * Moving between screens (owner, 20 Oct: "this gap between loading should be
 * highly animated and made in such nice way … so that its smooth").
 *
 * A press on a tab or a rail icon answers at once: the frame swaps the page
 * area for the next screen's outline (route-loading.tsx) and slides it in a
 * little in the direction of travel (right for a place further along the
 * tabs or a step deeper, left for back; a rise on wide screens), while the
 * rail, bars and tab bar stay still and their highlight glides across
 * (useGlide). The router fetches the screen meanwhile; when it arrives it
 * takes the outline's place, and the content fills in.
 *
 * No view transition: its overlay takes every pointer event while it runs,
 * so a transition started on the press swallowed the click that followed
 * (the tap never navigated). The page area is animated directly instead;
 * while the outline stands in, the page underneath is hidden, so a moving
 * page area carries no fixed bars with it.
 *
 * Reduce motion gets a short dissolve and no slide. A tab that is already
 * here, and a move the app makes itself (router.push), come from their side
 * too, without the page's fixed bars (slidingParts); a step Back only fades,
 * for the phone moves the page itself.
 */
import { flushSync } from "react-dom";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";

import { giveStepPlace, keepStepPlaces, stepPlace } from "./step-place";
import { placeReady, restoreScroll } from "./tab-places";

export type ScreenMove = "forward" | "back";

/**
 * The places, left to right as the tab bar and rail list them. A page under
 * a place (a call under Calls, a person under Organisation) is a step
 * deeper; Settings' sections are one place.
 */
const PLACES = [
  "/dashboard",
  "/leads",
  "/chats",
  "/ask-dipak",
  "/analysis/new",
  "/analysis/calls",
  "/growth",
  "/reports",
  "/prospects",
  "/coaching",
  "/organisation/insights",
  "/organisation",
  "/review",
  "/settings",
  "/account",
] as const;

const SAME_PLACE: Readonly<Record<string, string>> = {
  "/": "/dashboard",
  "/analysis": "/analysis/calls",
  "/calls": "/analysis/calls",
};

type Place = { index: number; depth: number };

export function placeOf(pathname: string | null): Place | null {
  if (!pathname) return null;
  const trimmed = pathname.replace(/\/$/, "") || "/";
  const route = SAME_PLACE[trimmed] ?? trimmed;
  for (let index = 0; index < PLACES.length; index += 1) {
    const root = PLACES[index];
    if (route !== root && !route.startsWith(`${root}/`)) continue;
    const depth =
      root === "/settings"
        ? 0
        : route.slice(root.length).split("/").filter(Boolean).length;
    return { index, depth };
  }
  return null;
}

/** Which way the screen moves between two addresses; null: it stays. */
export function screenMove(
  from: string | null,
  to: string | null,
): ScreenMove | null {
  const a = placeOf(from);
  const b = placeOf(to);
  if (!a || !b) return null;
  if (a.index === b.index)
    return a.depth === b.depth ? null : b.depth > a.depth ? "forward" : "back";
  return b.index > a.index ? "forward" : "back";
}

/** Asks the frame to show the next screen's outline now. */
export const SCREEN_GOING_EVENT = "sx:screen-going";
/** Asks the frame to give the page back: a press that never became a tap. */
export const SCREEN_BACK_EVENT = "sx:screen-back";
/** Says a press became a tap: its click came. */
const SCREEN_TAKEN_EVENT = "sx:screen-taken";
/** Said once a screen's motion ends. Its fixed bars only reach their place
 *  then: while the page moves it holds them, so the corner cards measure the
 *  bars again (Redmi QA on production, 13 Nov 2026: "Finish setting up" sat
 *  over Leads' Call Next Lead instead of lifting over it). */
export const SCREEN_SETTLED_EVENT = "sx:screen-settled";

const settled = () => window.dispatchEvent(new Event(SCREEN_SETTLED_EVENT));

/** How long an outline may stand in before the old screen comes back. */
export const SCREEN_GIVE_UP_MS = 12_000;
/** A place that is already here (placeReady) opens as itself: its outline
 *  stands in only if it is still not drawn after this long. */
export const SCREEN_READY_WAIT_MS = 140;
/** A press shows its outline at once; with no click by then, it lets go. */
export const SCREEN_PRESS_HOLD_MS = 1_200;

type Going = { to: string; move: ScreenMove };

let asked = "";
/** The whole address of the link pressed last, its query included: a page with
 *  several screens (Ask Dipak) draws the outline of the one that opens. */
export const lastAsked = () => asked;
export function noteAsked(href: string) {
  asked = href;
}

const reducedMotion = () =>
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
const wide = () => window.matchMedia?.("(min-width: 900px)").matches === true;

const EASE_OUT = "cubic-bezier(0.22, 1, 0.36, 1)";

/** An address path as the screens compare it (the phone apps' end in "/"). */
const samePath = (path: string) => path.replace(/(.)\/$/, "$1");

/** The page to its top at once, before the new screen paints. */
function toTop() {
  if (window.scrollY <= 0) return;
  window.scrollTo({ top: 0, left: 0, behavior: "instant" as ScrollBehavior });
}

/** The spring from the tokens where the browser takes linear() curves. */
function spring(element: HTMLElement) {
  return (
    getComputedStyle(element).getPropertyValue("--sx-spring").trim() || EASE_OUT
  );
}

function animate(
  element: HTMLElement,
  frames: Keyframe[],
  options: KeyframeAnimationOptions,
) {
  if (typeof element.animate !== "function") return;
  try {
    element.animate(frames, options).finished.then(settled, () => undefined);
  } catch {
    element
      .animate(frames, { ...options, easing: EASE_OUT })
      .finished.then(settled, () => undefined);
  }
}

/**
 * What of a page may slide: all of it, or, where it has bars of its own fixed
 * to the screen (the call player, Call next lead), everything beside them. A
 * page that slides carries what is fixed in it, and the bar would jump.
 */
export function slidingParts(page: HTMLElement): HTMLElement[] {
  const holds = new Set<Element>();
  const fixed = new Set<Element>();
  for (const one of page.querySelectorAll<HTMLElement>("*")) {
    // Only what is fixed, or not drawn at all, has no such parent.
    if (one.offsetParent !== null) continue;
    if (getComputedStyle(one).position !== "fixed") continue;
    fixed.add(one);
    for (
      let up = one.parentElement;
      up && up !== page && !holds.has(up);
      up = up.parentElement
    )
      holds.add(up);
  }
  if (!fixed.size) return [page];
  const parts: HTMLElement[] = [];
  const walk = (around: Element) => {
    for (const one of around.children) {
      if (fixed.has(one) || !(one instanceof HTMLElement)) continue;
      // A kept tab's box has no place of its own to move.
      if (holds.has(one) || one.hasAttribute("data-kept-tab")) walk(one);
      else {
        const { top, bottom, width } = one.getBoundingClientRect();
        if (width && bottom > 0 && top < window.innerHeight) parts.push(one);
      }
    }
  };
  walk(page);
  return parts;
}

/** A screen comes in: from the side it lies on, or rising on a computer. */
function slideFrom(move: ScreenMove): string {
  return wide()
    ? "translateY(10px)"
    : `translateX(${move === "back" ? -28 : 28}px)`;
}

/**
 * Moves to `to`: the frame shows its outline at once and `navigate` asks
 * the router for it. Returns false when the move has no direction (same
 * place, or a page outside the app frame): the caller navigates as usual.
 */
export function moveScreen(
  navigate: () => void,
  from: string,
  to: string,
): boolean {
  const move = screenMove(from, to);
  if (!move) return false;
  window.dispatchEvent(
    new CustomEvent<Going>(SCREEN_GOING_EVENT, { detail: { to, move } }),
  );
  navigate();
  return true;
}

let pressed: { to: string; timer: number; holds: boolean } | null = null;

/**
 * A press began on a link to `to` (pointer down): its outline shows now, so
 * nothing waits for the click, let alone the router (orchestrator's target:
 * under 100 ms). The click that follows navigates (takePress); a press that
 * ends without one gives the page back (releasePress).
 */
export function pressScreen(from: string, to: string): boolean {
  if (pressed?.to === to) return true;
  releasePress();
  if (!screenMove(from, to)) return false;
  // Noted before the frame draws: useScreenHeld answers from it.
  pressed = {
    to,
    timer: window.setTimeout(() => releasePress(to), SCREEN_PRESS_HOLD_MS),
    holds: wide(),
  };
  moveScreen(() => {}, from, to);
  return true;
}

/** The click arrived: true when its press already moved the screen. */
export function takePress(to: string): boolean {
  if (pressed?.to !== to) return false;
  window.clearTimeout(pressed.timer);
  pressed = null;
  window.dispatchEvent(new Event(SCREEN_TAKEN_EVENT));
  return true;
}

/** No click came (a long press, a drag away): give the page back. */
export function releasePress(to?: string) {
  if (!pressed || (to !== undefined && pressed.to !== to)) return;
  window.clearTimeout(pressed.timer);
  const back = pressed.to;
  pressed = null;
  window.dispatchEvent(
    new CustomEvent<string>(SCREEN_BACK_EVENT, { detail: back }),
  );
}

const onHeld = (change: () => void) => {
  const said = [SCREEN_GOING_EVENT, SCREEN_TAKEN_EVENT, SCREEN_BACK_EVENT];
  for (const name of said) window.addEventListener(name, change);
  return () => {
    for (const name of said) window.removeEventListener(name, change);
  };
};

/**
 * On a computer, true from the press on a link until its click (or until the
 * press is let go). The sidebar's list changes with the area, so it waits for
 * the click: a row that left the list under the pointer took the click with
 * it, and the page never opened.
 */
export function useScreenHeld(): boolean {
  return useSyncExternalStore(
    onHeld,
    () => pressed?.holds === true,
    () => false,
  );
}

/**
 * The frame's half. Returns the address whose outline stands in for the
 * page right now (null: the page itself shows). The outline goes as soon
 * as the router draws any new address; a move that never arrives gives up
 * after SCREEN_GIVE_UP_MS. Moves made without a tap (router.push, Back)
 * fade the page area in.
 */
export function useScreenMotion(
  pageRef: RefObject<HTMLElement | null>,
  pathname: string | null,
): string | null {
  const [going, setGoing] = useState<{ to: string; from: string } | null>(null);
  // The address a tap moved away from: its arrival needs no second motion.
  const tappedFrom = useRef<string | null>(null);
  // A tapped place that is already here: its outline waits for this timer.
  const readyWait = useRef<number | null>(null);
  // Where the page was when an outline came over it: hiding the page moves
  // the document to its top, so a page given back gets its place back too.
  const leftAt = useRef<{ from: string; top: number } | null>(null);
  useEffect(() => {
    const clearWait = () => {
      if (readyWait.current !== null) window.clearTimeout(readyWait.current);
      readyWait.current = null;
    };
    const standIn = (detail: Going) => {
      const from = window.location.pathname;
      tappedFrom.current = from;
      leftAt.current ??= { from, top: window.scrollY };
      // The outline is on screen before this returns...
      flushSync(() => setGoing({ to: detail.to, from }));
      // ...and slides in; the page underneath is hidden meanwhile.
      const page = pageRef.current;
      if (!page) return;
      if (reducedMotion()) {
        animate(page, [{ opacity: 0 }, { opacity: 1 }], {
          duration: 160,
          easing: "linear",
        });
        return;
      }
      const start = wide()
        ? { opacity: 0, transform: "translateY(10px) scale(0.995)" }
        : {
            opacity: 0,
            transform: `translateX(${detail.move === "back" ? -28 : 28}px)`,
          };
      animate(page, [start, { opacity: 1, transform: "none" }], {
        duration: 280,
        easing: EASE_OUT,
      });
    };
    const onGoing = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail as Going | null;
      if (!detail || typeof detail.to !== "string") return;
      clearWait();
      // Already here: the screen itself comes next, never a flash of its
      // outline first. The tab lights at once either way (useTappedPlace).
      if (placeReady(detail.to)) {
        const from = window.location.pathname;
        readyWait.current = window.setTimeout(() => {
          readyWait.current = null;
          if (window.location.pathname === from) standIn(detail);
        }, SCREEN_READY_WAIT_MS);
        return;
      }
      standIn(detail);
    };
    // A press that never became a tap: the page comes back.
    const onBack = (event: Event) => {
      const to = (event as CustomEvent<unknown>).detail;
      clearWait();
      tappedFrom.current = null;
      setGoing((current) => (current && current.to === to ? null : current));
    };
    window.addEventListener(SCREEN_GOING_EVENT, onGoing);
    window.addEventListener(SCREEN_BACK_EVENT, onBack);
    return () => {
      clearWait();
      window.removeEventListener(SCREEN_GOING_EVENT, onGoing);
      window.removeEventListener(SCREEN_BACK_EVENT, onBack);
    };
  }, [pageRef]);
  // Any new address ends the stand-in, wherever the router went.
  if (going !== null && going.from !== pathname) setGoing(null);
  const standing = going !== null && going.from === pathname ? going.to : null;
  // No outline any more: a new screen has its own place, the page that was
  // there (no tap came, or the router never arrived) its old one.
  useLayoutEffect(() => {
    if (standing) return;
    const left = leftAt.current;
    leftAt.current = null;
    if (left && left.from === pathname && window.scrollY !== left.top)
      window.scrollTo({ top: left.top, left: 0, behavior: "instant" });
  }, [standing, pathname]);
  useEffect(() => {
    if (!standing) return;
    const timer = window.setTimeout(() => {
      tappedFrom.current = null;
      setGoing(null);
    }, SCREEN_GIVE_UP_MS);
    return () => window.clearTimeout(timer);
  }, [standing]);

  // A step back through history (the phone's Back, a Back arrow) keeps the
  // place the browser and the page put back; any other move opens a new screen.
  // The address it went to: a sheet closed with Back stays on its page, so the
  // screen opened next is still a new one.
  const popped = useRef<{ path: string; top: number } | null>(null);
  useEffect(() => {
    const onPop = () => {
      popped.current = {
        path: samePath(window.location.pathname),
        top: stepPlace(),
      };
    };
    // Before the router's own: it draws the page it goes back to at once.
    window.addEventListener("popstate", onPop, { capture: true });
    return () =>
      window.removeEventListener("popstate", onPop, { capture: true });
  }, []);

  // Each page's place, for the Back that comes after a refresh. Under an
  // outline the page is hidden, so the scroll is not its own.
  useEffect(() => keepStepPlaces(() => leftAt.current !== null), []);

  const shown = useRef(pathname);
  const stopGiving = useRef<(() => void) | null>(null);
  useEffect(() => () => stopGiving.current?.(), []);
  useLayoutEffect(() => {
    const from = shown.current;
    shown.current = pathname;
    if (from === pathname) return;
    const step = popped.current;
    const back = pathname !== null && step?.path === samePath(pathname);
    popped.current = null;
    stopGiving.current?.();
    stopGiving.current = null;
    // A new screen opens at its top (tester report 216, production 1.58, 14
    // Nov 2026: Selling, opened from the account sheet with Growth scrolled
    // down, showed its title, back arrow and intro scrolled off). The outline
    // or the new page is shorter than the old one, so the browser only cuts
    // the old scroll down to the new page's end, and the router doesn't move
    // a page whose top is still on screen, under the bar. A tab that was
    // kept (kept-tabs.tsx) opens where it was left instead.
    if (!restoreScroll(back)) {
      if (back) stopGiving.current = giveStepPlace(step?.top ?? 0);
      else toTop();
    }
    // The outline already moved the screen; the page simply takes its place.
    if (tappedFrom.current === from) {
      tappedFrom.current = null;
      return;
    }
    const page = pageRef.current;
    const move = screenMove(from, pathname);
    if (!page || !move) return;
    if (!step && !reducedMotion() && typeof page.animate === "function")
      for (const part of slidingParts(page))
        animate(part, [{ transform: slideFrom(move) }, { transform: "none" }], {
          duration: 280,
          easing: EASE_OUT,
        });
    animate(page, [{ opacity: 0 }, { opacity: 1 }], {
      duration: reducedMotion() ? 120 : 220,
      easing: EASE_OUT,
    });
  }, [pageRef, pathname]);
  return standing;
}

/**
 * The place just pressed, until the router draws a new address (null: none):
 * its tab lights with the press, also when no outline stands in.
 */
export function useTappedPlace(pathname: string | null): string | null {
  const [tapped, setTapped] = useState<{ to: string; from: string } | null>(
    null,
  );
  useEffect(() => {
    const onGoing = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail as Going | null;
      if (!detail || typeof detail.to !== "string") return;
      setTapped({ to: detail.to, from: window.location.pathname });
    };
    const onBack = (event: Event) => {
      const to = (event as CustomEvent<unknown>).detail;
      setTapped((current) => (current && current.to === to ? null : current));
    };
    window.addEventListener(SCREEN_GOING_EVENT, onGoing);
    window.addEventListener(SCREEN_BACK_EVENT, onBack);
    return () => {
      window.removeEventListener(SCREEN_GOING_EVENT, onGoing);
      window.removeEventListener(SCREEN_BACK_EVENT, onBack);
    };
  }, []);
  if (tapped !== null && tapped.from !== pathname) setTapped(null);
  const to = tapped !== null && tapped.from === pathname ? tapped.to : null;
  useEffect(() => {
    if (!to) return;
    const timer = window.setTimeout(() => setTapped(null), SCREEN_GIVE_UP_MS);
    return () => window.clearTimeout(timer);
  }, [to]);
  return to;
}

/**
 * The selected tab's (or rail icon's) capsule glides from where it was to
 * where it is now, on the spring, whenever `selected` changes: a tap, Back,
 * or a move the app made. Measured, not a view transition, so it never
 * blocks a pointer. `selector` finds the visible capsule inside `container`.
 */
export function useGlide(
  container: RefObject<HTMLElement | null>,
  selector: string,
  selected: unknown,
) {
  const last = useRef<DOMRect | null>(null);
  useLayoutEffect(() => {
    const pill = container.current?.querySelector<HTMLElement>(selector);
    const now = pill?.getBoundingClientRect() ?? null;
    const before = last.current;
    last.current = now && now.width > 0 ? now : null;
    if (!pill || !now || !before || now.width === 0 || reducedMotion()) return;
    const dx = before.left - now.left;
    const dy = before.top - now.top;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
    animate(
      pill,
      [
        {
          opacity: 1,
          transform: `translate(${dx}px, ${dy}px) scale(${before.width / now.width}, ${before.height / now.height})`,
        },
        { opacity: 1, transform: "none" },
      ],
      { duration: 420, easing: spring(pill) },
    );
  }, [container, selector, selected]);
}
