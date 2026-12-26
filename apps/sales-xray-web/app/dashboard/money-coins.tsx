"use client";

/**
 * Coins behind the glass of "Money in your leads" (owner, 26 Dec 2026, in place
 * of the fire). What may still come gathers on the right; what is slipping lies
 * on the left on what is left of the floor, over an ember light, and some of it
 * falls through. The coins that lie on the two sides stand in the ratio of the
 * two sums.
 *
 * It falls once a visit, when the card is on screen, and lies still within two
 * and a half seconds; after that nothing is drawn. Everywhere else, and
 * whenever the drawing can't be had, the same scene's picture stands there
 * (scripts/money-coins). Only a picture: nothing for a screen reader.
 */

import { useEffect, useRef, useState, type CSSProperties } from "react";

import { playsFor } from "../sounds/prefs";
import { openDrawing } from "../ui/drawings";
import styles from "./money-coins.module.css";
import type { CoinsScene, CoinsTheme } from "./money-coins-scene";
import {
  FALL_S,
  LIT_S,
  TAP_S,
  fallsFor,
  pilesFor,
  readFall,
} from "./money-coins-vessel";

const FILES = "/home-fx/coins-v1/";
const SOUND = "/home-fx/risk-fire-v1.mp3";
const SEEN = "sx-money-coins-seen";
const HEARD = "sx-money-coins-heard";
/** On screen this long and still nothing to let fall: then the end is shown. */
export const WAIT_MS = 2_500;
/** It falls once this much of the glass is on screen, its foot with it. */
const WHOLE = 0.85;
/** Half of it, for this long: it is being looked at, and gets no fuller. */
const HALF = 0.5;
const PATIENCE_MS = 900;
/** What the phone's own bar covers of the page's foot; a sheet lies over it. */
const BAR = 84;
/** Frames further apart than this, one after another, are a slow phone. */
const SLOW_MS = 45;
const SKIP = 2;
const MEASURE = 8;
/** A pause between two frames is not made up for: coins never jump. */
const STEP_S = 0.05;

const kept = {
  has(name: string) {
    try {
      return window.sessionStorage.getItem(name) !== null;
    } catch {
      return false;
    }
  },
  put(name: string) {
    try {
      window.sessionStorage.setItem(name, "1");
    } catch {
      // Not kept: it falls again when the card is opened again.
    }
  },
};

type Device = Navigator & {
  deviceMemory?: number;
  connection?: { saveData?: boolean };
};

/** False where the fall would cost more than it gives, and once it was seen. */
export function mayFall(): boolean {
  if (typeof window === "undefined" || kept.has(SEEN)) return false;
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches)
    return false;
  if (document.documentElement.dataset.sxGlass === "lite") return false;
  const { deviceMemory = 8, connection } = navigator as Device;
  return deviceMemory > 2 && !connection?.saveData;
}

const themeNow = (): CoinsTheme =>
  document.documentElement.dataset.theme === "dark" ? "dark" : "light";

/** The ember's crackle: on the first tap of a visit. Quiet for a person who
 *  picked no sound for a new lead, the app's loudest moment. */
function crackle() {
  try {
    if (playsFor("sx.new_lead") === "none" || kept.has(HEARD)) return;
    kept.put(HEARD);
    const audio = new Audio(SOUND);
    audio.volume = 0.4;
    void audio.play()?.catch(() => undefined);
  } catch {
    // No sound here: the light is enough.
  }
}

const picture = (name: string) =>
  ({
    "--dark": `url(${FILES}${name}-dark.webp)`,
    "--light": `url(${FILES}${name}-light.webp)`,
  }) as CSSProperties;

function Still({
  left,
  right,
  when,
}: {
  left: string;
  right: string;
  when: "wait" | "rest";
}) {
  return (
    <span className={styles.still} data-when={when}>
      <i style={picture(right)} />
      <i style={picture(left)} />
    </span>
  );
}

export function MoneyCoins({
  slipping,
  coming,
  calm = false,
}: {
  /** The two amounts, as the card shows them. */
  slipping: number;
  coming: number;
  /** Only the picture: nothing falls. */
  calm?: boolean;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [plays] = useState(() => !calm && mayFall());
  const piles = pilesFor(slipping, coming);
  const { stay, go, right } = piles;
  useEffect(() => {
    const host = ref.current;
    const card = host?.closest<HTMLElement>("[data-money]");
    if (!host || !card) return;
    const rest = () => {
      host.dataset.rest = "";
    };
    if (calm || !mayFall() || typeof IntersectionObserver === "undefined")
      return rest();
    delete host.dataset.rest;

    // A canvas of its own each time: Home stays drawn while another tab is
    // open (shell/kept-tabs.tsx), and one that was given up never draws again.
    const canvas = document.createElement("canvas");
    host.append(canvas);
    let scene: CoinsScene | null = null;
    let asked = false;
    let gone = false;
    let ready = false;
    let visible = false;
    let whole = false;
    let started = false;
    let frame = 0;
    let before = 0;
    let at = 0;
    let since: { left: number | null; right: number | null } = {
      left: null,
      right: null,
    };
    let gaps = 0;
    let slow = 0;
    let wait = 0;
    let leaving = 0;
    let away: () => void = () => undefined;
    let left: () => void = () => undefined;

    const stop = () => {
      cancelAnimationFrame(frame);
      frame = 0;
    };
    /** The still takes over, for good: until the card is opened again. */
    const end = (soft = false) => {
      if (gone) return;
      gone = true;
      stop();
      clearTimeout(wait);
      rest();
      // Under the drawing first, so that it is there when the drawing goes.
      if (soft) void host.offsetWidth;
      delete host.dataset.live;
      const last = scene;
      scene = null;
      away = () => {
        clearTimeout(leaving);
        canvas.remove();
        last?.end();
        left();
        away = () => undefined;
      };
      if (soft && last) leaving = window.setTimeout(away, 360);
      else away();
    };
    const draw = () => {
      if (!scene?.draw(at, since.left, since.right)) return end();
      if (!host.dataset.live) {
        host.dataset.live = "";
        // From here on, whatever ends the drawing leaves the last picture.
        rest();
      }
    };
    const step = (now: number) => {
      frame = 0;
      if (gone || !scene) return;
      const gap = now - before;
      before = now;
      if (at < FALL_S && (gaps += 1) > SKIP && gaps <= SKIP + MEASURE) {
        // One long pause is another tab, not a slow phone.
        slow += Math.min(150, gap);
        if (gaps === SKIP + MEASURE && slow > SLOW_MS * MEASURE)
          return end(true);
      }
      const by = Math.min(STEP_S, Math.max(0, gap / 1000));
      at = Math.min(FALL_S, at + by);
      if (since.left !== null && (since.left += by) >= TAP_S) since.left = null;
      if (since.right !== null && (since.right += by) >= LIT_S)
        since.right = null;
      draw();
      run();
    };
    const run = () => {
      if (gone || frame || !started) return;
      if (at >= FALL_S && since.left === null && since.right === null) return;
      if (!visible) return;
      frame = requestAnimationFrame((now) => {
        before = before || now;
        step(now);
      });
    };
    /** Draws what stands now again: another size, another theme. */
    const again = () => {
      if (gone || !ready || !measure()) return;
      draw();
    };
    const measure = () => {
      const { clientWidth, clientHeight } = host;
      if (!scene || !clientWidth || !clientHeight) return false;
      scene.size(
        clientWidth,
        clientHeight,
        Math.min(2, window.devicePixelRatio || 1),
      );
      return true;
    };
    const start = () => {
      if (gone || started || !ready) return;
      started = true;
      clearTimeout(wait);
      kept.put(SEEN);
      before = 0;
      run();
    };
    const load = async () => {
      if (asked) return;
      asked = true;
      const names = fallsFor(piles);
      const read = async (name: string | null) => {
        if (!name) return null;
        const file = await fetch(`${FILES}${name}.json`);
        if (!file.ok) throw new Error(`${name}: ${file.status}`);
        return readFall(Int16Array.from(await file.json()).buffer);
      };
      try {
        const [made, ledges, through, pile] = await Promise.all([
          import("./money-coins-scene"),
          read(names.ledges),
          read(names.through),
          read(names.pile),
        ]);
        if (gone) return;
        scene = new made.CoinsScene(
          canvas,
          { ledges, through, pile, go },
          themeNow(),
        );
        left = openDrawing(() => end());
        if (!measure()) return end();
        await scene.ready();
        if (gone || !scene) return;
        ready = true;
        // The empty box, as the still shows it: nothing is seen to change.
        measure();
        draw();
        if (whole) start();
      } catch {
        end();
      }
    };

    const near = new IntersectionObserver(
      (entries) => {
        if (entries.at(-1)?.isIntersecting) void load();
      },
      { rootMargin: "320px 0px" },
    );
    near.observe(host);
    // The phone's own bar lies over the foot of the page: above it is seen.
    const seen = new IntersectionObserver(
      (entries) => {
        const last = entries.at(-1);
        visible = !!last?.isIntersecting;
        const part = visible ? last!.intersectionRatio : 0;
        whole = part >= WHOLE - 0.01;
        clearTimeout(wait);
        if (whole && !started) {
          if (ready) start();
          // Never an empty box for long.
          else wait = window.setTimeout(() => end(), WAIT_MS);
        } else if (part >= HALF - 0.01 && !started)
          // Nor for one who stops where its foot is not all on screen.
          wait = window.setTimeout(() => {
            whole = true;
            if (ready) start();
            else wait = window.setTimeout(() => end(), WAIT_MS - PATIENCE_MS);
          }, PATIENCE_MS);
        if (visible) return run();
        // Gone from the screen while they fall: they lie when it is back.
        stop();
        before = 0;
        since = { left: null, right: null };
        if (started && at < FALL_S) {
          at = FALL_S;
          again();
        }
      },
      {
        threshold: [0, HALF, WHOLE],
        rootMargin: `0px 0px ${window.innerWidth < 900 && !host.closest("dialog") ? -BAR : 0}px`,
      },
    );
    seen.observe(host);
    const sizes = new ResizeObserver(again);
    sizes.observe(host);
    const theme = new MutationObserver(() => {
      if (gone || !scene) return;
      scene.theme(themeNow());
      again();
    });
    theme.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    // The browser takes the drawing back when it runs short.
    const lost = (event: Event) => {
      event.preventDefault();
      end();
    };
    canvas.addEventListener("webglcontextlost", lost);
    // Back from another app or page: drawn once more, or the still where the
    // browser took it without a word.
    const back = () => {
      if (!document.hidden) again();
    };
    document.addEventListener("visibilitychange", back);
    window.addEventListener("pageshow", back);
    const tap = (event: Event) => {
      const half =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>("button[data-half]")
          : null;
      // Only what opens a sum, and only over coins that lie.
      if (
        !half ||
        half.getAttribute("aria-expanded") === "true" ||
        gone ||
        !started ||
        at < FALL_S
      )
        return;
      if (half.dataset.half === "slipping") {
        if (!stay || since.left !== null) return;
        since.left = 0;
        crackle();
      } else {
        if (!right || since.right !== null) return;
        since.right = 0;
      }
      if (!frame) before = 0;
      run();
    };
    card.addEventListener("click", tap);
    return () => {
      near.disconnect();
      seen.disconnect();
      sizes.disconnect();
      theme.disconnect();
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("pageshow", back);
      card.removeEventListener("click", tap);
      canvas.removeEventListener("webglcontextlost", lost);
      end();
      // It may still be fading.
      away();
    };
    // The same coins need no new scene.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [calm, stay, go, right]);
  return (
    <span
      ref={ref}
      className={styles.coins}
      data-rest={plays ? undefined : ""}
      aria-hidden="true"
    >
      {plays ? (
        <Still
          when="wait"
          left={stay ? "left-open" : "left-none"}
          right={right ? "right-open" : "right-none"}
        />
      ) : null}
      <Still
        when="rest"
        left={stay ? `left-${stay}` : "left-none"}
        right={right ? `right-${right}` : "right-none"}
      />
    </span>
  );
}
