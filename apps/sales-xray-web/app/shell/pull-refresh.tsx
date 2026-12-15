"use client";

/**
 * Pull a page down at its top to refresh, for any screen (owner, 24 Oct 2026:
 * "replace the ugly pull-to-refresh spinner with a subtle brand-B refresh,
 * plus a haptic"). The mark is the brand's own, small: five bars whose middle
 * one is an i (brand B, Insight). The bars rise with the pull; the phone ticks
 * once when letting go would refresh; while the page reads again the bars
 * breathe, then the mark folds away. Reduced motion: it only fades.
 *
 * The page moves down with the finger and the mark sits in the gap above it,
 * never over the page's own chips (Redmi sweep, 24 Oct 2026). Moves are
 * written straight to the styles, so a pull never re-renders
 * React. Only fingers count, at the very top of the page's scroller; a
 * sideways start, a scrolled page or an open dialog leave it alone.
 */

import { useCallback, useEffect, useRef, type RefObject } from "react";

import { buzz, inPhoneApp } from "../leads/native-phone";
import { trackControlGesture } from "../telemetry-controls";
import styles from "./pull-refresh.module.css";

const PULL_TRIGGER = 64;
const PULL_MAX = 96;
/** How far above the page the mark waits (its height and a little more). */
const MARK_HIDDEN = 40;
/** Half the mark's height, to centre it in the gap. */
const MARK_HALF = 14;

/** The pull-to-refresh distance for a finger moved `dy` down (half speed, capped). */
export function pullDistance(dy: number): number {
  return dy <= 0 ? 0 : Math.min(PULL_MAX, dy * 0.5);
}

export const PULL_READY = PULL_TRIGGER;

/**
 * Returns a callback ref for the area that listens (it can appear after a
 * skeleton) and a ref for the mark (PullMark) that drops in from the top.
 */
export function usePullToRefresh(
  onRefresh: () => Promise<unknown> | void,
  feature?: string,
) {
  const spinner = useRef<HTMLDivElement>(null);
  const latest = useRef({ onRefresh, feature });
  const detach = useRef<(() => void) | null>(null);
  useEffect(() => {
    latest.current = { onRefresh, feature };
  });
  useEffect(() => () => detach.current?.(), []);

  const area = useCallback((host: HTMLDivElement | null) => {
    detach.current?.();
    detach.current = null;
    if (!host) return;
    let start: { x: number; y: number; scroller: Element | null } | null = null;
    let pull = 0;
    let busy = false;
    let ready = false;
    // What moves with the finger: the page's own blocks, its pinned ones too
    // (a pull starts at the page's top, where they sit in their place), never
    // a bar fixed to the window.
    let moving: HTMLElement[] = [];
    // The screen's dusk and light (owner, 15 Dec 2026: "the screen goes dark
    // at the top as you pull, then bursts with light to refresh"): one layer
    // over the window, kept outside the page so nothing moves it.
    const dusk = document.createElement("div");
    dusk.className = styles.dusk;
    dusk.setAttribute("aria-hidden", "true");
    dusk.dataset.mode = "idle";
    document.body.appendChild(dusk);
    // A slim light around the whole screen that runs down from the burst.
    const edge = document.createElement("div");
    edge.className = styles.edge;
    edge.setAttribute("aria-hidden", "true");
    edge.dataset.mode = "idle";
    document.body.appendChild(edge);

    const still = () =>
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

    const show = (distance: number, mode: "pull" | "busy" | "idle") => {
      const node = spinner.current;
      if (!node) return;
      for (const block of moving) {
        block.style.transition =
          mode === "pull" || still()
            ? "none"
            : "transform var(--lx-dur-move) var(--lx-ease-move)";
        block.style.transform =
          distance > 0 ? `translate3d(0, ${distance}px, 0)` : "";
      }
      if (mode === "idle") moving = [];
      node.dataset.mode = mode;
      node.style.transition = mode === "pull" ? "none" : "";
      // In the middle of the gap the page leaves above itself.
      node.style.transform =
        mode === "idle"
          ? `translate3d(-50%, ${-MARK_HIDDEN}px, 0)`
          : `translate3d(-50%, ${distance / 2 - MARK_HALF}px, 0)`;
      node.style.opacity =
        mode === "idle" ? "0" : String(Math.min(1, distance / PULL_TRIGGER));
      node.style.setProperty(
        "--pull",
        mode === "idle" ? "0" : String(Math.min(1, distance / PULL_TRIGGER)),
      );
      dusk.dataset.mode = mode;
      edge.dataset.mode = mode;
      dusk.style.setProperty(
        "--pull",
        mode === "pull" ? String(Math.min(1, distance / PULL_TRIGGER)) : "0",
      );
    };

    const scrollerOf = (target: EventTarget | null): Element | null => {
      for (
        let node = target as Element | null;
        node && node !== document.body;
        node = node.parentElement
      ) {
        const style = getComputedStyle(node);
        if (
          /(auto|scroll)/.test(style.overflowY) &&
          node.scrollHeight > node.clientHeight
        )
          return node;
      }
      return document.scrollingElement;
    };

    // The phone's top bar starts a pull too, reading the page's own scroller:
    // the top of the screen is where a finger reaches for it (owner, 10 Nov
    // 2026, his OnePlus: "Refresh isn't well done"; bug 180: "the refresh is
    // not working from the top bar").
    const bar = document.querySelector<HTMLElement>("[data-pull-bar]");
    const onStart = (event: TouchEvent) => {
      if (busy || event.touches.length !== 1) return;
      if ((event.target as Element | null)?.closest?.("dialog")) return;
      const scroller =
        bar && bar.contains(event.target as Node)
          ? scrollerOf(host)
          : scrollerOf(event.target);
      if (!scroller || scroller.scrollTop > 0) return;
      const touch = event.touches[0];
      start = { x: touch.clientX, y: touch.clientY, scroller };
      // Leads' work tabs are pinned under Inbound | Cold: held still, the
      // switch slid down under them and was lost while the finger held (Redmi
      // QA batch 8, 13 Nov 2026). Everything drops together.
      moving = Array.from(host.children).filter(
        (child): child is HTMLElement =>
          child instanceof HTMLElement &&
          child !== spinner.current &&
          // Rows that must not slide alone (owner 15 Nov: only Team | Me moved on a pull).
          !child.hasAttribute("data-pull-still") &&
          getComputedStyle(child).position !== "fixed",
      );
      pull = 0;
      ready = false;
    };
    const onMove = (event: TouchEvent) => {
      if (!start) return;
      const touch = event.touches[0];
      const dx = touch.clientX - start.x;
      const dy = touch.clientY - start.y;
      if (
        (start.scroller?.scrollTop ?? 0) > 0 ||
        (pull === 0 && Math.abs(dx) > Math.abs(dy))
      ) {
        start = null;
        show(0, "idle");
        return;
      }
      pull = pullDistance(dy);
      if (pull > 0) show(pull, "pull");
      const nowReady = pull >= PULL_TRIGGER;
      if (nowReady !== ready) {
        ready = nowReady;
        // The phone app's haptic; a browser only buzzes on letting go.
        if (ready && inPhoneApp()) buzz("tick");
      }
    };
    const onEnd = () => {
      if (!start) return;
      start = null;
      if (!ready) {
        show(0, "idle");
        return;
      }
      if (!inPhoneApp()) buzz("tick");
      busy = true;
      const name = latest.current.feature;
      if (name) trackControlGesture(name, { kind: "refresh" });
      show(PULL_TRIGGER, "busy");
      void Promise.resolve(latest.current.onRefresh())
        .catch(() => undefined)
        .finally(() => {
          busy = false;
          show(0, "idle");
        });
    };
    const listeners = [host, ...(bar ? [bar] : [])];
    for (const node of listeners) {
      node.addEventListener("touchstart", onStart, { passive: true });
      node.addEventListener("touchmove", onMove, { passive: true });
      node.addEventListener("touchend", onEnd, { passive: true });
      node.addEventListener("touchcancel", onEnd, { passive: true });
    }
    detach.current = () => {
      dusk.remove();
      edge.remove();
      for (const node of listeners) {
        node.removeEventListener("touchstart", onStart);
        node.removeEventListener("touchmove", onMove);
        node.removeEventListener("touchend", onEnd);
        node.removeEventListener("touchcancel", onEnd);
      }
    };
  }, []);

  return { area, spinner };
}

/** The mark that drops in from the top: the first child of the pulled area. */
export function PullMark({ mark }: { mark: RefObject<HTMLDivElement | null> }) {
  return (
    <div ref={mark} className={styles.mark} data-mode="idle" aria-hidden="true">
      <i />
      <i />
      <i data-dot="" />
      <i />
      <i />
    </div>
  );
}
