"use client";

/**
 * The deck on top of the team's Home: one big picture at a time (owner, 25 Dec
 * 2026: "sometimes this, sometimes that"). A finger swipes to the next one on a
 * phone, two small arrows and the arrow keys do it on a computer; the next one
 * is only seen while the finger moves. Three thin marks say which it is.
 *
 * Every picture is whole without 3D. The 3D stage (hero-stage.ts) is fetched
 * once the page stands, is one for the deck, and draws the front picture only.
 * With reduced motion, on a weak phone and without WebGL the flat drawings
 * stay. They also stand from the first moment on every return to Home and when
 * the browser takes the 3D back, until a new one is really drawn: the place of
 * a picture is never empty.
 */
import { ChevronLeft, ChevronRight } from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from "react";

import { screenOf, telemetry, track } from "../telemetry";
import { trackControlGesture } from "../telemetry-controls";
import { tick } from "../ui/haptics";
import {
  readPhone,
  rememberSlow,
  stillReason,
} from "../welcome/model/fallback";
import styles from "./hero-deck.module.css";
import type { StageEnd, StageHost } from "./hero-stage";
import type {
  HeroAct,
  HeroData,
  HeroKey,
  HeroPicture,
  HeroTheme,
} from "./hero-types";

/** On screen this long, a picture was seen. */
export const SEEN_MS = 2_000;
const GLIDE_MS = 340;
/** The browser took the drawing back: a new one is asked for after this long,
 *  so many times while Home is open. */
export const AGAIN_MS = 1_200;
const AGAIN = 3;
/** Sideways this far, a finger swipes; the page scrolls up and down as ever. */
const TURNS_PX = 9;

/** No 3D here: motion is off, the phone or its line is a weak one, or this
 *  visit already found it too slow (welcome/model/fallback.ts). */
export const staysFlat = (): boolean =>
  typeof ResizeObserver !== "function" ||
  typeof IntersectionObserver !== "function" ||
  stillReason(readPhone()) !== null;

/** What each is about, in a word, beside the way to it. */
const WORD: Record<HeroKey, string> = {
  month: "Month",
  closest: "Closest",
  late: "Late",
  week: "Week",
  fresh: "New",
  path: "Steps",
};

const themeNow = (): HeroTheme =>
  document.documentElement.dataset.theme === "dark" ? "dark" : "light";

/** What a scene is drawn from: not when it was read, nor the day's calls, which
 *  no picture draws and every read of Home changes. */
const drawnFrom = (data: HeroData) =>
  JSON.stringify({ ...data, now: 0, calls: null });

function useSeen(key: HeroKey | undefined, deck: HTMLElement | null) {
  const told = useRef(new Set<HeroKey>());
  useEffect(() => {
    if (!key || !deck || told.current.has(key)) return;
    if (typeof IntersectionObserver !== "function") return;
    let timer = 0;
    let here = false;
    const wait = () => {
      window.clearTimeout(timer);
      if (!here || document.hidden) return;
      timer = window.setTimeout(() => {
        told.current.add(key);
        if (telemetry.active())
          track("sx.feature_used", {
            feature: `home_hero_${key}_seen`,
            screen: screenOf(window.location.pathname, window.location.search),
            kind: "open",
          });
        stop();
      }, SEEN_MS);
    };
    const watch = new IntersectionObserver(
      (entries) => {
        here = entries.at(-1)?.isIntersecting ?? false;
        wait();
      },
      { threshold: 0.5 },
    );
    const stop = () => {
      window.clearTimeout(timer);
      watch.disconnect();
      document.removeEventListener("visibilitychange", wait);
    };
    watch.observe(deck);
    document.addEventListener("visibilitychange", wait);
    return stop;
  }, [key, deck]);
}

export function HeroDeck({
  pictures,
  data,
  onAct,
  onFront,
}: {
  /** Front first; only those with something to say. */
  pictures: readonly HeroPicture[];
  data: HeroData;
  onAct: (act: HeroAct) => void;
  /** Another one came to the front. */
  onFront?: (key: HeroKey) => void;
}) {
  const [deck, setDeck] = useState<HTMLElement | null>(null);
  const [chosen, setChosen] = useState<HeroKey | null>(null);
  const at = Math.max(
    0,
    pictures.findIndex(({ key }) => key === chosen),
  );
  const front = pictures[at];
  const count = pictures.length;
  useSeen(front?.key, deck);

  /* ---------- 3D ---------- */
  const boxes = useRef(new Map<HeroKey, HTMLElement>());
  const words = useRef(new Map<HeroKey, number>());
  const host = useRef<StageHost | null>(null);
  const [stage, setStage] = useState<StageHost | null>(null);
  const [theme, setTheme] = useState<HeroTheme>("dark");
  const [live, setLive] = useState<HeroKey | null>(null);
  const entered = useRef(new Set<HeroKey>());
  const running = useRef<HeroKey | null>(null);
  const source = useMemo(() => drawnFrom(data), [data]);

  useEffect(() => {
    const root = document.documentElement;
    const read = () => setTheme(themeNow());
    read();
    const watch = new MutationObserver(read);
    watch.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
    return () => watch.disconnect();
  }, []);

  useEffect(() => {
    if (staysFlat()) return;
    let gone = false;
    let losses = 0;
    let timer = 0;
    let idle: number | null = null;
    const flat = () => {
      host.current = null;
      running.current = null;
      setLive(null);
      setStage(null);
    };
    const ended = (why: StageEnd) => {
      flat();
      if (why === "weak") return rememberSlow();
      losses += 1;
      if (losses <= AGAIN) timer = window.setTimeout(begin, AGAIN_MS);
    };
    const start = async () => {
      const { openStage } = await import("./hero-stage");
      if (gone) return;
      host.current = openStage(ended);
      setStage(host.current);
    };
    /** In the background the browser would only take it back again. */
    const begin = () => {
      document.removeEventListener("visibilitychange", begin);
      if (gone) return;
      if (document.hidden) document.addEventListener("visibilitychange", begin);
      else void start().catch(() => undefined);
    };
    // The page first: this waits until the phone has nothing else to do.
    if (typeof window.requestIdleCallback === "function")
      idle = window.requestIdleCallback(begin, { timeout: 1_500 });
    else timer = window.setTimeout(begin, 400);
    // Home stays mounted while another tab is open (shell/kept-tabs.tsx) and
    // comes back as it was left: without this, saying that the 3D stands.
    return () => {
      gone = true;
      if (idle !== null) window.cancelIdleCallback(idle);
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", begin);
      host.current?.close();
      flat();
    };
  }, []);

  const latest = useRef(data);
  useLayoutEffect(() => {
    latest.current = data;
  }, [data]);

  const key = front?.key;
  const load = front?.scene;
  useEffect(() => {
    if (!stage || !key || !load) return;
    let gone = false;
    void (async () => {
      const { build } = await load();
      const box = boxes.current.get(key);
      if (gone || !box) return;
      // The one stage leaves the picture it was in.
      if (running.current !== key) setLive(null);
      const stands = await stage.put(box, build, latest.current, {
        theme,
        wide: window.matchMedia("(min-width: 900px)").matches,
        enter: !entered.current.has(key),
        word: words.current.get(key),
      });
      if (gone) return;
      if (!stands) return setLive(null);
      entered.current.add(key);
      running.current = key;
      // Told while it was being built.
      const word = words.current.get(key);
      if (word !== undefined) stage.tell(word);
      setLive(key);
    })().catch(() => {
      if (!gone) setLive(null);
    });
    return () => {
      gone = true;
    };
  }, [stage, key, load, theme, source]);

  /* ---------- From one to the next ---------- */
  const slides = useRef(new Map<HeroKey, HTMLElement>());
  const hold = useRef<{
    id: number;
    x: number;
    y: number;
    at: number;
    by: number;
    speed: number;
    turning: boolean;
  } | null>(null);
  const dragged = useRef(false);
  const settling = useRef(0);

  /** Every picture's place, `by` pixels off its own. */
  const place = useCallback(
    (by: number, glide: boolean) => {
      const width = deck?.clientWidth ?? 0;
      // The mark under the pictures goes with the finger, on the same clock.
      deck?.style.setProperty(
        "--turn",
        width ? (at - by / (width + 24)).toFixed(3) : String(at),
      );
      deck?.toggleAttribute("data-glide", glide);
      pictures.forEach((picture, index) => {
        const slide = slides.current.get(picture.key);
        if (!slide) return;
        const off = (index - at) * (width + 24) + by;
        const near = Math.abs(off) < width;
        slide.style.transition = glide
          ? `transform ${GLIDE_MS}ms cubic-bezier(0.22, 1, 0.36, 1)`
          : "none";
        // The one that leaves steps back, the one that comes steps forward.
        const back = width ? Math.min(1, Math.abs(off) / (width + 24)) : 0;
        slide.style.transform = off
          ? `translate3d(${off}px, 0, 0) scale(${(1 - back * 0.1).toFixed(3)})`
          : "";
        slide.toggleAttribute("data-near", near || (glide && by !== 0));
      });
    },
    [at, deck, pictures],
  );

  const go = useCallback(
    (to: number, from = 0) => {
      const next = pictures[Math.min(count - 1, Math.max(0, to))];
      window.clearTimeout(settling.current);
      const still = window.matchMedia?.(
        "(prefers-reduced-motion: reduce)",
      ).matches;
      if (!next || next.key === front?.key) {
        place(0, from !== 0 && !still);
        settling.current = window.setTimeout(() => place(0, false), GLIDE_MS);
        return;
      }
      tick();
      const width = (deck?.clientWidth ?? 0) + 24;
      const land = () => {
        slides.current.forEach((slide) => {
          slide.style.transition = "none";
          slide.style.transform = "";
          slide.removeAttribute("data-near");
        });
        setChosen(next.key);
        onFront?.(next.key);
      };
      if (still) return land();
      // Shown at its side first, then both glide.
      place(from, false);
      const step = pictures.indexOf(next) - at;
      slides.current.get(next.key)?.toggleAttribute("data-near", true);
      void deck?.offsetWidth;
      place(-step * width, true);
      settling.current = window.setTimeout(land, GLIDE_MS);
    },
    [at, count, deck, front?.key, onFront, pictures, place],
  );
  useEffect(() => () => window.clearTimeout(settling.current), []);

  useLayoutEffect(() => {
    deck?.removeAttribute("data-glide");
    deck?.style.setProperty("--turn", String(at));
  }, [deck, at]);

  const onPointerDown = (event: PointerEvent) => {
    dragged.current = false;
    if (count < 2 || !event.isPrimary || event.pointerType === "mouse") return;
    hold.current = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      at: event.timeStamp,
      by: 0,
      speed: 0,
      turning: false,
    };
  };
  const onPointerMove = (event: PointerEvent) => {
    const held = hold.current;
    if (!held || held.id !== event.pointerId) return;
    const x = event.clientX - held.x;
    if (!held.turning) {
      if (Math.abs(event.clientY - held.y) > Math.abs(x) + 4) {
        hold.current = null;
        return;
      }
      if (Math.abs(x) < TURNS_PX) return;
      held.turning = true;
      dragged.current = true;
      held.x += Math.sign(x) * TURNS_PX;
      window.clearTimeout(settling.current);
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // The moves still come while the finger is over the deck.
      }
    }
    const raw = event.clientX - held.x;
    const end = (at === 0 && raw > 0) || (at === count - 1 && raw < 0);
    const by = end ? raw * 0.28 : raw;
    held.speed =
      (by - held.by) / Math.max(1, event.timeStamp - held.at) || held.speed;
    held.by = by;
    held.at = event.timeStamp;
    place(by, false);
  };
  const onPointerUp = (event: PointerEvent) => {
    const held = hold.current;
    if (!held || held.id !== event.pointerId) return;
    hold.current = null;
    if (!held.turning) return;
    // Only this swipe's own click is dropped. The next tap may start on a card
    // that keeps its touch to itself, so the deck must not wait to see it.
    window.setTimeout(() => {
      dragged.current = false;
    }, 60);
    const width = deck?.clientWidth ?? 1;
    const speed = event.timeStamp - held.at > 90 ? 0 : held.speed;
    const far = held.by + speed * 160;
    const step =
      event.type === "pointercancel" || Math.abs(far) < width * 0.24
        ? 0
        : far < 0
          ? 1
          : -1;
    const to = at + step;
    if (step && to >= 0 && to < count)
      trackControlGesture("home_hero_swipe", {
        kind: "swipe",
        value: step > 0 ? "left" : "right",
        action: step > 0 ? "next" : "previous",
      });
    go(to, held.by);
  };
  const onClickCapture = (event: MouseEvent) => {
    if (!dragged.current) return;
    dragged.current = false;
    event.preventDefault();
    event.stopPropagation();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const step =
      event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!step || count < 2 || event.altKey || event.metaKey || event.ctrlKey)
      return;
    event.preventDefault();
    go(at + step);
  };

  if (!front) return null;
  return (
    <section
      ref={setDeck}
      className={styles.deck}
      aria-roledescription="carousel"
      aria-label="What matters now"
      data-hero-deck=""
      data-front={front.key}
      onKeyDown={onKeyDown}
    >
      <div
        className={styles.window}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onClickCapture={onClickCapture}
      >
        {pictures.map(({ key: name, title, Picture }) => {
          const active = name === front.key;
          return (
            <div
              key={name}
              ref={(slide) => {
                if (slide) slides.current.set(name, slide);
                else slides.current.delete(name);
              }}
              className={styles.slide}
              role="group"
              aria-roledescription="slide"
              aria-label={title}
              data-front={active ? "" : undefined}
              inert={!active}
            >
              <Picture
                data={data}
                active={active}
                onAct={onAct}
                live={active && live === name}
                tell={(word) => {
                  words.current.set(name, word);
                  if (running.current === name && active)
                    host.current?.tell(word);
                }}
                stage={
                  <div
                    ref={(box) => {
                      if (box) boxes.current.set(name, box);
                      else boxes.current.delete(name);
                    }}
                    className={styles.stage}
                    data-live={active && live === name ? "" : undefined}
                    aria-hidden="true"
                  />
                }
              />
            </div>
          );
        })}
      </div>
      {count > 1 ? (
        <div className={styles.foot}>
          <button
            type="button"
            className={styles.arrow}
            aria-label="Previous"
            data-sx-feature="home_hero_arrow"
            data-sx-value="previous"
            disabled={at === 0}
            onClick={() => go(at - 1)}
          >
            <ChevronLeft size={18} strokeWidth={2.4} aria-hidden="true" />
            <span>{at > 0 ? WORD[pictures[at - 1].key] : null}</span>
          </button>
          <div className={styles.marks}>
            {pictures.map(({ key: name, title }, index) => (
              <button
                key={name}
                type="button"
                className={styles.mark}
                aria-label={title}
                aria-current={index === at ? "true" : undefined}
                data-sx-feature="home_hero_pick"
                onClick={() => go(index)}
              >
                <i aria-hidden="true" />
              </button>
            ))}
          </div>
          <button
            type="button"
            className={styles.arrow}
            aria-label="Next"
            data-sx-feature="home_hero_arrow"
            data-sx-value="next"
            disabled={at === count - 1}
            onClick={() => go(at + 1)}
          >
            <span>{at < count - 1 ? WORD[pictures[at + 1].key] : null}</span>
            <ChevronRight size={18} strokeWidth={2.4} aria-hidden="true" />
          </button>
        </div>
      ) : null}
    </section>
  );
}
