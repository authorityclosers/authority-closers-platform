"use client";

/**
 * Inbound | Cold swaps the leads with a flourish and never shifts the layout
 * (owner, live bench, 15 Dec 2026: "the layout must not change, but the
 * leads should swap nicely"; then "too much blur and delay, make it smooth").
 * The list stays crisp while the other side loads; the moment its leads are
 * in, the cards on screen slide in quickly from the side you switched
 * toward, a few milliseconds apart. Only the cards' faces move (never the rows,
 * which the list places), so nothing jumps. Nothing moves where motion is off.
 */
import { useEffect, useRef } from "react";

const ROOT = '[class*="leads-module"][class*="__root"]';
const LIST = 'ul[class*="leadList"]';
const FACES = ':scope > li [class*="leadFace"]';

const ORDER = ["all", "inbound", "cold"];

function firstWords(root: Element | null): string {
  return root?.querySelector(LIST)?.textContent?.slice(0, 240) ?? "";
}

/** `side` null: no side is known yet; the first one is drawn, not swapped to.
 *  `order`: the company's lists as its switch has them, Sales first (the side
 *  shown stands for it), so a change of list slides the same way. */
export function useSideSwap(
  side: string | null,
  order: readonly string[] = [],
) {
  const last = useRef(side);
  const along = useRef(order);
  useEffect(() => {
    along.current = order;
  });
  useEffect(() => {
    if (last.current === side || side === null) return;
    const from = last.current;
    last.current = side;
    if (from === null) return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const root = document.querySelector(ROOT);
    if (!root) return;
    // All | Inbound | Cold: going right along them, cards come from the right;
    // going back, from the left.
    const at = (one: string) =>
      ORDER.includes(one)
        ? ORDER.indexOf(one)
        : ORDER.length + along.current.indexOf(one);
    const dir = at(side) > at(from) ? 1 : -1;
    const before = firstWords(root);
    let done = false;
    const play = () => {
      if (done) return;
      done = true;
      watch.disconnect();
      window.clearTimeout(timer);
      const now = root.querySelector(LIST);
      if (!now) return;
      const height = window.innerHeight;
      const faces = [...now.querySelectorAll<HTMLElement>(FACES)]
        .filter((face) => {
          const box = face.getBoundingClientRect();
          return box.bottom > 0 && box.top < height;
        })
        .slice(0, 8);
      faces.forEach((face, index) => {
        face.animate(
          [
            {
              opacity: 0,
              translate: `${dir * 36}px 0`,
            },
            {
              opacity: 1,
              translate: "0 0",
            },
          ],
          {
            duration: 320,
            delay: index * 30,
            easing: "cubic-bezier(0.22, 1, 0.36, 1)",
            fill: "backwards",
          },
        );
      });
    };
    const watch = new MutationObserver(() => {
      if (firstWords(root) !== before) play();
    });
    watch.observe(root, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    // The same leads on both sides, or a slow network: play anyway.
    const timer = window.setTimeout(play, 2500);
    return () => {
      watch.disconnect();
      window.clearTimeout(timer);
    };
  }, [side]);
}
