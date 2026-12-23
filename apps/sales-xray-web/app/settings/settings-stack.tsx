"use client";

/**
 * Moving through Settings on a phone, as iPhone Settings does (owner, 18 Dec
 * 2026: "the move to a page, its transition and animation, is bad and feels
 * unsmooth on every screen").
 *
 * Each Settings screen is a layer. A tap slides the next layer in from the
 * right over the one you are on, which shifts left and dims; Back, the phone's
 * own Back and a swipe from the left edge do the reverse. 350 ms, transform
 * and opacity only.
 *
 * Why it is smooth:
 * - A tap never waits for the router: the address changes with
 *   history.pushState (Next.js keeps its own hooks in step with it) and the
 *   next screen is drawn at once from code already here (settings-screens).
 * - The screen you left stays mounted but asleep (<Activity>), so Back shows
 *   it as it was, at the same scroll place, and its reads run again quietly.
 * - A screen opened before wakes with what it last showed: no outline flashes
 *   over data that is already here.
 *
 * Every address still works on its own: opened directly, reloaded or shared.
 * On a computer there is one layer and nothing moves.
 */
import { usePathname } from "next/navigation";
import {
  Activity,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type TouchEvent as ReactTouchEvent,
} from "react";
import { flushSync } from "react-dom";

import { startEarlyReads } from "../early-reads";
import { STEP_KEY } from "../shell/step-back";
import { OVERLAY_DEPTH_KEY } from "../ui/back-close";
import { useDesk } from "../ui/desk";
import { SettingsScreen, hasScreen, loadSections } from "./settings-screens";
import {
  SETTINGS_ROOT,
  aim,
  moveTo,
  oneScreen,
  plain,
  settle,
  top,
  type Entry,
  type Stack,
} from "./settings-stack-state";
import kit from "./phone-kit.module.css";
import styles from "./settings-stack.module.css";

export const PUSH_MS = 350;
export const PUSH_EASE = "cubic-bezier(0.32, 0.72, 0, 1)";
/** How far the screen underneath shifts, and how much it dims. */
const UNDER_SHIFT = 28;
/** A swipe starts this close to the left edge. */
const EDGE = 24;

/** Our own mark on a history entry: the screen it was opened from. */
const FROM = "sxSettingsFrom";

const here = () => window.location.pathname.replace(/\/$/, "") || "/";
/** Something is open on this screen: Back closes that first. */
const layerOpen = () =>
  Number(
    (window.history.state as Record<string, unknown> | null)?.[
      OVERLAY_DEPTH_KEY
    ],
  ) > 0;
const reducedMotion = () =>
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

type InAppHistory = {
  entries?: () => { url?: string | null }[];
  currentEntry?: { index: number } | null;
};

/** The step before this one is a screen of this app, not a sign-in page. */
function cameFromTheApp(): boolean {
  const history = (window as Window & { navigation?: InAppHistory }).navigation;
  const index = history?.currentEntry?.index ?? -1;
  const before = index > 0 ? history?.entries?.()[index - 1]?.url : null;
  if (!before) return false;
  try {
    const url = new URL(before);
    return (
      url.origin === window.location.origin &&
      !/^\/(login|auth|welcome)(\/|$)/.test(url.pathname)
    );
  } catch {
    return false;
  }
}

/**
 * A screen waking up would play its entrance again (an animation restarts when
 * its element is shown): what was on it is simply there.
 */
function asItWas(layer: HTMLElement | undefined) {
  for (const animation of layer?.getAnimations?.({ subtree: true }) ?? []) {
    const end = animation.effect?.getComputedTiming().endTime;
    if (animation instanceof CSSAnimation && Number.isFinite(Number(end)))
      animation.finish();
  }
}

type Moving = {
  /** 1: the top layer is off to the right; 0: it covers the screen. */
  off: () => number;
  stop: () => void;
};

export function SettingsStack({
  children,
  routePath,
  frame,
}: {
  /** What the router drew, for `routePath`. */
  children: ReactNode;
  /** Absent (an outline, a preview, a test): `children` is always the screen. */
  routePath?: string | null;
  /** A screen's title row and its content. */
  frame: (path: string, content: ReactNode, onTop: boolean) => ReactNode;
}) {
  const pathname = plain(usePathname());
  const desk = useDesk();
  const own = routePath != null;
  const [stack, setStack] = useState<Stack>(() => oneScreen(pathname));
  const live = useRef(stack);
  const root = useRef<HTMLDivElement>(null);
  const scrim = useRef<HTMLDivElement>(null);
  const layers = useRef(new Map<number, HTMLElement>());
  /** Where each screen was scrolled to, and how far down the page it starts. */
  const places = useRef(new Map<number, { y: number; lead: number }>());
  const moving = useRef<Moving | null>(null);
  /** The next layer starts this far off to the right (a move cut short). */
  const startAt = useRef<number | null>(null);
  /** A finger is moving the screen: where it is, from 0 to 1. */
  const drag = useRef<number | null>(null);
  /** Back was asked for and drawn already: the address catches up. */
  const ahead = useRef<string | null>(null);
  /** No slide (reduced motion, the phone's own): the place to show at once. */
  const scrollOnce = useRef<number | null>(null);
  const focusOn = useRef<"title" | { row: string } | null>(null);
  const stacked = own && !desk;

  const commit = useCallback((next: Stack, now = true) => {
    live.current = next;
    if (now) flushSync(() => setStack(next));
    else setStack(next);
  }, []);

  /** Remembers where the screen on top is, before anything moves. */
  const remember = useCallback(() => {
    const entry = top(live.current);
    const layer = layers.current.get(entry.key);
    if (!layer || live.current.motion) return;
    const y = window.scrollY;
    places.current.set(entry.key, {
      y,
      lead: Math.max(0, layer.getBoundingClientRect().top + y),
    });
  }, []);

  const finish = useCallback(() => {
    moving.current?.stop();
    moving.current = null;
    drag.current = null;
    if (live.current.motion) commit(settle(live.current));
  }, [commit]);

  /** Shows `path`, sliding in the direction it lies. */
  const go = useCallback(
    (path: string, how: { instant?: boolean; now?: boolean } = {}) => {
      const now = how.now ?? true;
      if (aim(live.current).path === path) return;
      remember();
      const still =
        how.instant ||
        reducedMotion() ||
        typeof root.current?.animate !== "function";
      const off = moving.current?.off() ?? null;
      moving.current?.stop();
      moving.current = null;
      const leaving = top(live.current);
      const next = moveTo(live.current, path, {
        // A sheet left open must not be waiting when you come back.
        forget: document.querySelector("dialog[open]") !== null,
      });
      startAt.current = top(next).key === leaving.key ? off : null;
      focusOn.current =
        next.motion?.kind === "pop" ? { row: leaving.path } : "title";
      if (next.motion?.kind === "push")
        places.current.set(top(next).key, { y: 0, lead: 0 });
      if (!still) {
        commit(next, now);
        return;
      }
      const rest = settle(next);
      scrollOnce.current = places.current.get(top(rest).key)?.y ?? 0;
      commit(rest, now);
    },
    [commit, remember],
  );

  /** Puts the two layers at `off` and runs them to `to`. */
  const run = useCallback(
    (from: number, to: 0 | 1, ms: number) => {
      const { entries } = live.current;
      const over = layers.current.get(top(live.current).key);
      const under = layers.current.get(entries[entries.length - 2]?.key ?? -1);
      if (!over || !under || !scrim.current) return finish();
      const frames = (shift: (off: number) => Keyframe) => [
        shift(from),
        shift(to),
      ];
      const timing: KeyframeAnimationOptions = {
        duration: Math.max(1, ms),
        easing: PUSH_EASE,
        fill: "both",
      };
      const back = (off: number) => ({
        transform: `translate3d(${-UNDER_SHIFT * (1 - off)}%, 0, 0)`,
      });
      const bar = document.querySelector<HTMLElement>("[data-pull-bar]");
      const animations = [
        over.animate(
          frames((off) => ({
            transform: `translate3d(${off * 100}%, 0, 0)`,
          })),
          timing,
        ),
        under.animate(frames(back), timing),
        scrim.current.animate(
          frames((off) => ({ opacity: 1 - off })),
          timing,
        ),
        // The app's bar belongs to the first screen: it goes along with it.
        ...(bar && entries[entries.length - 2].path === SETTINGS_ROOT
          ? [bar.animate(frames(back), timing)]
          : []),
      ];
      const run: Moving = {
        off: () => {
          const done = animations[0].effect?.getComputedTiming().progress;
          return from + (to - from) * (done ?? 1);
        },
        stop: () => {
          window.clearTimeout(late);
          animations.forEach((animation) => animation.cancel());
        },
      };
      // A page drawn in the background gets no frames: the move still ends.
      const late = window.setTimeout(
        () => animations.forEach((animation) => animation.finish()),
        ms + 300,
      );
      moving.current = run;
      animations[0].finished.then(
        () => {
          if (moving.current !== run) return;
          // A swipe let go too early: the screen stays, nothing is left.
          if (to === 0 && live.current.motion?.kind === "pop") {
            commit({ ...live.current, motion: null });
            run.stop();
            moving.current = null;
            return;
          }
          const ended = moving.current;
          moving.current = null;
          commit(settle(live.current));
          ended?.stop();
        },
        () => undefined,
      );
    },
    [commit, finish],
  );

  /** The layers exactly under the finger: no easing while it moves. */
  const paint = useCallback((off: number | null) => {
    const { entries } = live.current;
    const shift =
      off === null ? "" : `translate3d(${-UNDER_SHIFT * (1 - off)}%, 0, 0)`;
    const set = (node: HTMLElement | null | undefined, transform: string) => {
      if (node) node.style.transform = transform;
    };
    set(
      layers.current.get(top(live.current).key),
      off === null ? "" : `translate3d(${off * 100}%, 0, 0)`,
    );
    set(layers.current.get(entries[entries.length - 2]?.key ?? -1), shift);
    set(document.querySelector<HTMLElement>("[data-pull-bar]"), shift);
    if (scrim.current)
      scrim.current.style.opacity = off === null ? "" : String(1 - off);
  }, []);

  // Both layers are in place before the first frame: the one that stays is in
  // the page, at its own scroll; the other holds still where it was.
  const motion = stacked ? stack.motion : null;
  useLayoutEffect(() => {
    if (!motion) return;
    const { entries } = live.current;
    const over = top(live.current);
    const under = entries[entries.length - 2];
    const [stays, goes] =
      motion.kind === "push" ? [over, under] : [under, over];
    asItWas(layers.current.get(stays.key));
    const held = goes ? layers.current.get(goes.key) : undefined;
    const place = goes ? places.current.get(goes.key) : undefined;
    if (held) {
      held.style.setProperty("--settings-lead", `${place?.lead ?? 0}px`);
      held.scrollTop = place?.y ?? 0;
    }
    window.scrollTo({
      top: motion.kind === "push" ? 0 : (places.current.get(stays.key)?.y ?? 0),
      behavior: "instant",
    });
    if (drag.current !== null) {
      paint(drag.current);
      return;
    }
    const to = motion.kind === "push" ? 0 : 1;
    const from = startAt.current ?? (to === 0 ? 1 : 0);
    startAt.current = null;
    run(from, to, PUSH_MS * Math.max(0.4, Math.abs(to - from)));
  }, [motion, paint, run]);

  useLayoutEffect(() => {
    if (scrollOnce.current === null) return;
    window.scrollTo({ top: scrollOnce.current, behavior: "instant" });
    scrollOnce.current = null;
  }, [stack]);

  // Readers and keyboards follow: to the new screen's title, or back to the
  // row that opened the screen you left.
  useEffect(() => {
    const target = focusOn.current;
    if (!stacked || !target) return;
    focusOn.current = null;
    const layer = layers.current.get(aim(stack).key);
    const element =
      target === "title"
        ? layer?.querySelector<HTMLElement>("h1")
        : layer?.querySelector<HTMLElement>(
            // The phone app's own copy ends its addresses with a slash.
            `a[href="${target.row}"], a[href="${target.row}/"]`,
          );
    element?.focus({ preventScroll: true });
  }, [stack, stacked]);

  // The router moved by itself (a link from elsewhere, router.push, the
  // Settings tab): the stack follows, sliding the same way.
  useLayoutEffect(() => {
    if (desk) {
      const next = oneScreen(pathname);
      if (
        live.current.entries.length !== 1 ||
        top(live.current).path !== pathname
      )
        commit(next, false);
      return;
    }
    if (!own || pathname !== here()) return;
    if (ahead.current === pathname) ahead.current = null;
    go(pathname, { now: false });
  }, [commit, desk, go, own, pathname]);

  // Back and Forward, the phone's own gesture and button included.
  useEffect(() => {
    if (!stacked) return;
    const onPop = (event: PopStateEvent) => {
      const path = here();
      if (path !== SETTINGS_ROOT && !hasScreen(path)) return;
      if (ahead.current === path) {
        ahead.current = null;
        return;
      }
      // The phone already slid the page under the finger: don't do it twice.
      const drawn = (
        event as PopStateEvent & { hasUAVisualTransition?: boolean }
      ).hasUAVisualTransition;
      go(path, { instant: drawn === true });
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [go, stacked]);

  // The other screens' code, once this one has settled.
  useEffect(() => {
    if (!stacked) return;
    const win = window as Window & {
      requestIdleCallback?: (
        run: () => void,
        how: { timeout: number },
      ) => number;
    };
    const timer = window.setTimeout(() => {
      if (win.requestIdleCallback)
        win.requestIdleCallback(() => void loadSections(), { timeout: 1_500 });
      else void loadSections();
    }, 250);
    return () => window.clearTimeout(timer);
  }, [stacked]);

  /** One step back; `up` is where the chevron leads without one. */
  const back = useCallback(
    (up: string) => {
      if (live.current.motion?.kind === "pop") return;
      if (layerOpen()) {
        window.history.back();
        return;
      }
      const from = (window.history.state as Record<string, unknown> | null)?.[
        FROM
      ];
      const { entries } = live.current;
      const under = entries[entries.length - 2];
      if (typeof from === "string" && under?.path === from) {
        // The screen answers at once; the address follows a moment later.
        ahead.current = from;
        go(from);
        window.history.back();
      } else if (typeof from === "string" || cameFromTheApp()) {
        window.history.back();
      } else {
        const path = hasScreen(up) ? up : SETTINGS_ROOT;
        // The same step of the visit (step-back.ts), and nothing else of the
        // entry: with the router's own mark on it the router would not follow.
        const { [STEP_KEY]: step } = (window.history.state ?? {}) as Record<
          string,
          unknown
        >;
        window.history.replaceState({ [STEP_KEY]: step }, "", path);
        go(path);
      }
    },
    [go],
  );

  /** The Settings link under a plain tap, or null. */
  const linkOf = (event: { target: EventTarget | null }) => {
    const link = (event.target as Element | null)?.closest?.("a[href]");
    if (!(link instanceof HTMLAnchorElement)) return null;
    if ((link.target && link.target !== "_self") || link.download) return null;
    const url = new URL(link.href, window.location.href);
    if (url.origin !== window.location.origin || url.hash) return null;
    const path = url.pathname.replace(/\/$/, "") || "/";
    return { link, path, href: path + url.search };
  };

  const onClick = (event: ReactMouseEvent) => {
    if (
      !stacked ||
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    const found = linkOf(event);
    if (!found) return;
    if (found.link.hasAttribute("data-settings-back")) {
      event.preventDefault();
      back(found.path);
      return;
    }
    if (found.path !== SETTINGS_ROOT && !hasScreen(found.path)) return;
    if (found.path === here()) return;
    event.preventDefault();
    void loadSections();
    const from = here();
    remember();
    window.history.pushState({ [FROM]: from }, "", found.href);
    go(found.path);
  };

  /** A finger landed on a row: its code and first reads start now. */
  const onPointerDown = (event: ReactPointerEvent) => {
    if (!stacked || event.button !== 0) return;
    const found = linkOf(event);
    if (!found || !hasScreen(found.path)) return;
    void loadSections();
    startEarlyReads(found.path);
  };

  // A swipe from the left edge takes the screen with the finger.
  const touch = useRef<{
    x: number;
    y: number;
    last: number;
    at: number;
    speed: number;
    on: boolean;
  } | null>(null);

  const onTouchStart = (event: ReactTouchEvent) => {
    touch.current = null;
    if (!stacked || event.touches.length !== 1 || live.current.motion) return;
    const { clientX: x, clientY: y } = event.touches[0];
    const { entries } = live.current;
    const under = entries[entries.length - 2];
    const from = (window.history.state as Record<string, unknown> | null)?.[
      FROM
    ];
    if (x > EDGE || !under || under.path !== from || reducedMotion()) return;
    if (layerOpen()) return;
    touch.current = { x, y, last: x, at: event.timeStamp, speed: 0, on: false };
  };

  // React listens passively; the page must not scroll under the swipe.
  useEffect(() => {
    const element = root.current;
    if (!element || !stacked) return;
    const onMove = (event: TouchEvent) => {
      const state = touch.current;
      const finger = event.touches[0];
      if (!state || !finger) return;
      const dx = finger.clientX - state.x;
      const dy = finger.clientY - state.y;
      if (!state.on) {
        if (Math.abs(dy) > 10 && Math.abs(dy) > dx) {
          touch.current = null;
          return;
        }
        if (dx < 8) return;
        const { entries } = live.current;
        state.on = true;
        drag.current = 0;
        remember();
        commit(moveTo(live.current, entries[entries.length - 2].path));
      }
      if (event.cancelable) event.preventDefault();
      const ms = Math.max(1, event.timeStamp - state.at);
      state.speed = (finger.clientX - state.last) / ms;
      state.last = finger.clientX;
      state.at = event.timeStamp;
      const off = Math.min(1, Math.max(0, dx / window.innerWidth));
      drag.current = off;
      paint(off);
    };
    const onEnd = (event: TouchEvent) => {
      const state = touch.current;
      touch.current = null;
      if (!state?.on) return;
      const off = drag.current ?? 0;
      const away =
        event.type === "touchend" &&
        (state.speed > 0.35 || (off > 0.42 && state.speed > -0.2));
      drag.current = null;
      const { entries } = live.current;
      const under = entries[entries.length - 2];
      if (away && under) {
        ahead.current = under.path;
        focusOn.current = { row: top(live.current).path };
      }
      run(off, away ? 1 : 0, PUSH_MS * Math.max(0.35, away ? 1 - off : off));
      paint(null);
      if (away) window.history.back();
    };
    element.addEventListener("touchmove", onMove, { passive: false });
    element.addEventListener("touchend", onEnd);
    element.addEventListener("touchcancel", onEnd);
    return () => {
      element.removeEventListener("touchmove", onMove);
      element.removeEventListener("touchend", onEnd);
      element.removeEventListener("touchcancel", onEnd);
    };
  }, [commit, paint, remember, run, stacked]);

  useEffect(
    () => () => {
      moving.current?.stop();
      moving.current = null;
    },
    [],
  );

  const shown: Stack = stacked ? stack : oneScreen(pathname);
  const target = aim(shown);
  const above = top(shown);
  const below = shown.entries[shown.entries.length - 2];
  const drawn: Entry[] = [...shown.entries, ...shown.kept];
  return (
    <div
      ref={root}
      className={styles.stack}
      data-settings-stack=""
      data-at={target.path === SETTINGS_ROOT ? "index" : "inner"}
      data-motion={shown.motion?.kind}
      // The app's bar stays for the first screen while it slides away.
      data-bar={
        shown.motion?.kind === "push" && below?.path === SETTINGS_ROOT
          ? "leaving"
          : undefined
      }
      onClickCapture={onClick}
      onPointerDownCapture={onPointerDown}
      onTouchStart={onTouchStart}
    >
      {drawn.map((entry) => {
        const awake =
          entry === target ||
          (shown.motion !== null && (entry === above || entry === below));
        const place =
          shown.motion === null ? "rest" : entry === target ? "stays" : "goes";
        // The router's own drawing while it is for this address; after that
        // (and for every screen opened from here) the same screen, from the
        // same code.
        const content =
          !own || desk || (!entry.own && entry.path === routePath) ? (
            children
          ) : (
            <SettingsScreen path={entry.path} />
          );
        return (
          <Activity key={entry.key} mode={awake ? "visible" : "hidden"}>
            <div
              ref={(node) => {
                if (node) layers.current.set(entry.key, node);
                else layers.current.delete(entry.key);
              }}
              className={`${styles.layer} ${kit.kit}`}
              data-settings-layer=""
              data-section={entry.path.split("/")[2] ?? "index"}
              data-place={place}
              data-over={
                shown.motion !== null && entry === above ? "" : undefined
              }
              inert={place === "goes"}
            >
              {frame(entry.path, content, entry === target)}
            </div>
          </Activity>
        );
      })}
      <div ref={scrim} className={styles.scrim} aria-hidden="true" />
    </div>
  );
}
