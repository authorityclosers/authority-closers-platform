"use client";

/**
 * Depth as the leads scroll (owner, 15 Dec 2026: "the two or three leads in
 * front prominent and big, the ones above and below a little smaller, 3D,
 * sharp wherever I stop"). The list draws its rows by moving them, so a CSS
 * scroll timeline sees every row in one place; this reads where each row
 * really is on screen, once a frame while the page scrolls, and gives it a
 * scale and a tilt: full size and flat through the middle of the screen,
 * smaller and tilted back towards the top and bottom edges. Only scale and
 * tilt change, never opacity or blur, so a stopped list is crisp. Nothing
 * moves where motion is turned off.
 */
import { useEffect } from "react";

const ROWS = 'ul[class*="leadList"] > li[class*="leadLine"]';
/** The card in a row: what is drawn smaller, and the only thing told its size
 *  (styles.css registers it as its own, so nothing inside is styled again). */
const FACE = ':scope > [class*="leadFace"]';
/** Full size within this share of the screen's half-height from its middle. */
const FLAT = 0.45;
const SMALLEST = 0.94;
/** No tilt: a tilted row overlaps its neighbours as it nears the edge. */
const TILT = 0;

export function depthFor(offset: number): { scale: number; tilt: number } {
  const away = Math.min(1, Math.max(0, (Math.abs(offset) - FLAT) / (1 - FLAT)));
  const ease = away * away * (3 - 2 * away);
  return {
    scale: 1 - (1 - SMALLEST) * ease,
    tilt: (offset < 0 ? 1 : -1) * TILT * ease,
  };
}

export function useLeadDepth(on = true) {
  useEffect(() => {
    if (!on) return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    let frame = 0;
    // Where each row's edges were last frame, to see one cross the tab bar.
    const seen = new WeakMap<HTMLElement, number>();
    let lastKiss = 0;
    let kissSide = false;
    const paint = () => {
      frame = 0;
      const height = window.innerHeight || 1;
      const middle = height / 2;
      // The top of the tab bar's curved slab (it rises 10 px above the bar).
      const bar = document.querySelector<HTMLElement>(
        'nav[class*="bottomNav"]',
      );
      const edge = bar ? bar.getBoundingClientRect().top - 10 : null;
      // Every row is read before one is changed: reading after a change makes
      // the browser style and lay out the list again, row by row.
      const changed: [HTMLElement, string][] = [];
      let kissed = false;
      for (const row of document.querySelectorAll<HTMLElement>(ROWS)) {
        const box = row.getBoundingClientRect();
        if (edge !== null) {
          const before = seen.get(row);
          seen.set(row, box.bottom);
          const crossed =
            before !== undefined &&
            Math.abs(before - box.bottom) < 140 &&
            (before - edge) * (box.bottom - edge) < 0;
          const now = performance.now();
          if (crossed && bar && now - lastKiss > 140) {
            lastKiss = now;
            kissed = true;
          }
        }
        if (box.bottom < -40 || box.top > height + 40) continue;
        const offset = (box.top + box.height / 2 - middle) / middle;
        const scale = depthFor(offset).scale.toFixed(4);
        const face = row.querySelector<HTMLElement>(FACE);
        if (face && face.style.getPropertyValue("--lead-scale") !== scale)
          changed.push([face, scale]);
      }
      for (const [face, scale] of changed)
        face.style.setProperty("--lead-scale", scale);
      if (kissed && bar) {
        kissSide = !kissSide;
        bar.dataset.kiss = kissSide ? "a" : "b";
      }
    };
    const ask = () => {
      if (!frame) frame = window.requestAnimationFrame(paint);
    };
    ask();
    window.addEventListener("scroll", ask, { passive: true });
    window.addEventListener("resize", ask);
    // Rows that arrive (a new page, a filter) get their depth too.
    const watch =
      typeof MutationObserver === "undefined"
        ? null
        : new MutationObserver(ask);
    watch?.observe(document.body, { childList: true, subtree: true });
    return () => {
      window.removeEventListener("scroll", ask);
      window.removeEventListener("resize", ask);
      watch?.disconnect();
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [on]);
}

/** Degrees of tilt per px/ms of scroll speed, and the most it ever leans. */
// 10% more punch than first drawn (owner, 15 Dec 2026).
const TILT_PER_SPEED = 5.5;
const MOST_TILT = 10;

/**
 * The pinned head leans with the list's speed (owner, 15 Dec 2026: "tilt it
 * backwards into the screen around the card's middle, by the speed of the
 * leads moving up, as if the bottom is pulled in by a magnet"): as leads rush
 * up, its lower edge is drawn into the screen; the faster, the more (up to
 * 10 degrees); scrolling back leans it the other way; when the list stops it
 * springs back flat (up to 10 degrees after the owner's "10% more punch"). Writes `--head-tilt` on the head; phones read it in CSS.
 * Nothing moves where motion is turned off.
 */
export function useHeadTilt(
  head: { readonly current: HTMLElement | null },
  on = true,
) {
  useEffect(() => {
    if (!on) return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    // The head this effect tilts; cleanup resets that same node.
    const node = head.current;
    let lastY = window.scrollY;
    let lastT = performance.now();
    let target = 0;
    let tilt = 0;
    let frame = 0;
    const step = () => {
      frame = 0;
      // Friction: the pull fades once the list slows; the head follows the
      // pull on a soft spring.
      target *= 0.88;
      tilt += (target - tilt) * 0.2;
      if (Math.abs(tilt) < 0.02 && Math.abs(target) < 0.02) {
        tilt = 0;
        head.current?.style.setProperty("--head-tilt", "0deg");
        return;
      }
      head.current?.style.setProperty("--head-tilt", `${tilt.toFixed(2)}deg`);
      frame = window.requestAnimationFrame(step);
    };
    const onScroll = () => {
      const now = performance.now();
      const y = window.scrollY;
      const dt = Math.max(8, now - lastT);
      const speed = (y - lastY) / dt;
      lastY = y;
      lastT = now;
      const pull = Math.max(
        -MOST_TILT,
        Math.min(MOST_TILT, -speed * TILT_PER_SPEED),
      );
      // Keep the stronger pull of this frame and the one before.
      target = Math.abs(pull) > Math.abs(target) ? pull : target;
      if (!frame) frame = window.requestAnimationFrame(step);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      if (frame) window.cancelAnimationFrame(frame);
      node?.style.removeProperty("--head-tilt");
    };
  }, [head, on]);
}
