"use client";

/**
 * Words a computer's screen cuts slide to their end while the pointer rests on
 * them, or the keyboard stands there, and back when it leaves (owner, 25 Oct
 * 2026: "the Pipeline, Owner and Source cells were cut"). Once for the whole
 * app, sheets and menus included, so no list does it by itself. A cell, a row
 * or a card moves as one. A touch screen has no resting pointer: long names
 * there slide by themselves (use-slide.ts).
 */
import { useEffect } from "react";

/** What the pointer rests on: everything cut inside it slides together. */
const THING =
  "td, th, li, article, a, button, label, [role='button'], [role='option']";
/** A pointer crosses many rows on its way: only a rest counts. */
const REST_MS = 350;
const BACK_MS = 220;
/** Far more than a card holds, so a whole page is never searched. */
const MOST = 80;
/** The soft edge where words go on, in px. */
const EDGE = 14;

type Cut = { words: HTMLElement; by: number };

/** Whether these are plain words on one line that end in "…" or in a soft
 *  edge (`--cut-end`, set by the list's own styles). A row of boxes is not. */
function endsCut(words: HTMLElement): boolean {
  const look = getComputedStyle(words);
  if (look.whiteSpace !== "nowrap" || /flex|grid/.test(look.display))
    return false;
  if (
    look.textOverflow !== "ellipsis" &&
    !look.getPropertyValue("--cut-end").trim()
  )
    return false;
  for (const inside of words.getElementsByTagName("*")) {
    if (!(inside instanceof HTMLElement)) continue;
    const own = getComputedStyle(inside);
    if (own.display !== "inline" && !/absolute|fixed/.test(own.position))
      return false;
  }
  return true;
}

/** The words cut inside `thing`, each with how far its end is away. */
export function cutWords(thing: HTMLElement): Cut[] {
  const inside = thing.getElementsByTagName("*");
  if (inside.length > MOST) return [];
  const found: Cut[] = [];
  for (const words of [thing, ...inside]) {
    // Words only a screen reader hears stand in a box one pixel wide.
    if (!(words instanceof HTMLElement) || words.clientWidth < 8) continue;
    const by = words.scrollWidth - words.clientWidth;
    if (by > 1 && endsCut(words)) found.push({ words, by });
  }
  // Of a box and the words in it, the words.
  return found.filter(
    ({ words }) =>
      !found.some(
        (other) => other.words !== words && words.contains(other.words),
      ),
  );
}

/** One movement for the words and their soft edge: it stands at their end
 *  first, and at their start once they have moved. */
function slide(words: HTMLElement, by: number, ms: number): Animation | null {
  if (!words.animate) return null;
  words.style.textOverflow = "clip";
  const edge = {
    maskImage: `linear-gradient(to right, transparent, black ${EDGE}px, black calc(100% - ${EDGE}px), transparent)`,
    maskRepeat: "no-repeat",
    maskSize: `calc(100% + ${EDGE}px) 100%`,
  };
  return words.animate(
    [
      { ...edge, maskPosition: `-${EDGE}px 0`, textIndent: "0px" },
      { ...edge, maskPosition: "0px 0", textIndent: `${-by}px` },
    ],
    { duration: ms, easing: "cubic-bezier(0.4, 0, 0.3, 1)", fill: "both" },
  );
}

export function useCutWords() {
  useEffect(() => {
    if (!window.matchMedia?.("(hover: hover)").matches) return;
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)");
    let on: HTMLElement | null = null;
    let timer = 0;
    let moving: { words: HTMLElement; run: Animation }[] = [];
    const back = () => {
      window.clearTimeout(timer);
      for (const { words, run } of moving) {
        const gone = Number(run.currentTime) || 0;
        const rest = () => {
          run.cancel();
          words.style.removeProperty("text-overflow");
        };
        if (calm.matches || gone < 1) {
          rest();
          continue;
        }
        run.onfinish = rest;
        run.playbackRate = -Math.max(1, gone / BACK_MS);
        run.play();
      }
      moving = [];
      on = null;
    };
    const rest = (target: EventTarget | null) => {
      const thing =
        target instanceof Element ? target.closest<HTMLElement>(THING) : null;
      if (thing === on) return;
      back();
      if (!thing) return;
      on = thing;
      timer = window.setTimeout(() => {
        const cut = cutWords(thing);
        const most = Math.max(0, ...cut.map(({ by }) => by));
        const ms = calm.matches ? 0 : Math.min(2400, Math.max(500, most * 12));
        moving = cut.flatMap(({ words, by }) => {
          const run = slide(words, by, ms);
          return run ? [{ words, run }] : [];
        });
      }, REST_MS);
    };
    // A press or a drag keeps everything where it is.
    const over = (event: PointerEvent) => {
      if (event.pointerType === "mouse" && !event.buttons) rest(event.target);
    };
    const focus = (event: FocusEvent) => {
      if (event.target instanceof Element)
        if (event.target.matches(":focus-visible")) rest(event.target);
    };
    const page = document.documentElement;
    document.addEventListener("pointerover", over, { passive: true });
    page.addEventListener("pointerleave", back);
    document.addEventListener("focusin", focus);
    document.addEventListener("focusout", back);
    return () => {
      back();
      document.removeEventListener("pointerover", over);
      page.removeEventListener("pointerleave", back);
      document.removeEventListener("focusin", focus);
      document.removeEventListener("focusout", back);
    };
  }, []);
}
