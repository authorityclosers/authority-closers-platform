"use client";

/**
 * Everything under Home's picture, one thing at a time (26 Dec 2026): on a
 * phone the plates stand side by side and slide under the finger, their names
 * above them; on a computer the same plates stand beside each other. A plate
 * with nothing on it has no name and takes no room. The names, the light
 * behind them and the page's height all follow the one scroll position, so
 * nothing runs on a clock of its own, and the place is kept: another tab, a
 * lead opened and closed, or the app left and opened again come back to it.
 */
import type { LucideIcon } from "lucide-react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";

import { trackControlGesture } from "../telemetry-controls";
import { tick } from "../ui/haptics";
import styles from "./home-rail.module.css";

export type RailPlate = {
  key: string;
  name: string;
  icon: LucideIcon;
  body: ReactNode;
  /** What stands on it are plates themselves. */
  bare?: boolean;
};

export type PlateCount = { count: number; late?: boolean } | null;

const Tell = createContext<(count: PlateCount) => void>(() => {});

/** How many things wait on a plate, said beside its name. */
export function usePlateCount(count: number, late = false) {
  const tell = useContext(Tell);
  useEffect(() => {
    tell(count > 0 ? { count, late } : null);
    return () => tell(null);
  }, [count, late, tell]);
}

const kept = {
  read(id: string): string | null {
    try {
      return window.sessionStorage.getItem(`sx:home-rail:${id}`);
    } catch {
      return null;
    }
  },
  write(id: string, key: string) {
    try {
      window.sessionStorage.setItem(`sx:home-rail:${id}`, key);
    } catch {
      // Not kept: it opens on the first plate next time.
    }
  },
};

const useIsoLayoutEffect =
  typeof window === "undefined" ? useEffect : useLayoutEffect;

function Plate({
  plate,
  onFilled,
  onCount,
  onSize,
  there,
}: {
  plate: RailPlate;
  onFilled: (key: string, filled: boolean) => void;
  onCount: (key: string, count: PlateCount) => void;
  onSize: () => void;
  /** Something is on it. */
  there: boolean;
}) {
  const body = useRef<HTMLDivElement>(null);
  const { key } = plate;
  useIsoLayoutEffect(() => {
    const at = body.current;
    if (!at) return;
    const read = () => onFilled(key, at.childElementCount > 0);
    read();
    const watch = new MutationObserver(read);
    watch.observe(at, { childList: true });
    const sized =
      typeof ResizeObserver === "function" ? new ResizeObserver(onSize) : null;
    sized?.observe(at);
    return () => {
      watch.disconnect();
      sized?.disconnect();
    };
  }, [key, onFilled, onSize]);
  const tell = useCallback(
    (count: PlateCount) => onCount(key, count),
    [key, onCount],
  );
  return (
    <section
      className={styles.plate}
      data-plate={key}
      hidden={!there}
      aria-label={plate.name}
    >
      <div
        ref={body}
        className={styles.body}
        data-bare={plate.bare ? "" : undefined}
      >
        <Tell.Provider value={tell}>{plate.body}</Tell.Provider>
      </div>
    </section>
  );
}

export function HomeRail({
  id,
  label,
  plates,
}: {
  /** Whose place is kept. */
  id: string;
  label: string;
  plates: readonly RailPlate[];
}) {
  const box = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const [filled, setFilled] = useState<Readonly<Record<string, boolean>>>({});
  const [counts, setCounts] = useState<Readonly<Record<string, PlateCount>>>(
    {},
  );
  const [front, setFront] = useState<string | null>(null);
  const shown = plates.filter(({ key }) => filled[key] !== false);
  const names = shown.map(({ key }) => key).join();
  const wanted = useRef<string | null>(null);
  /** The strip was slid with a finger, not from a name. */
  const touched = useRef(false);
  /** The names in their order, for the scroll's own handler. */
  const order = useRef<string[]>([]);

  const onFilled = useCallback(
    (key: string, is: boolean) =>
      setFilled((now) => (now[key] === is ? now : { ...now, [key]: is })),
    [],
  );
  const onCount = useCallback(
    (key: string, count: PlateCount) =>
      setCounts((now) =>
        now[key]?.count === count?.count && now[key]?.late === count?.late
          ? now
          : { ...now, [key]: count },
      ),
    [],
  );

  /** Everything that follows the finger, from where the strip stands. */
  const follow = useCallback(() => {
    const at = strip.current;
    const around = box.current;
    if (!at || !around || !at.clientWidth) return;
    const slides = [...at.children].filter(
      (one): one is HTMLElement =>
        one instanceof HTMLElement && one.offsetWidth > 0,
    );
    const last = slides.length - 1;
    if (last < 0) return;
    const step = last > 0 ? slides[1].offsetLeft - slides[0].offsetLeft : 0;
    const place = step ? Math.min(last, Math.max(0, at.scrollLeft / step)) : 0;
    around.style.setProperty("--at", place.toFixed(4));
    const from = Math.floor(place);
    const tall = (index: number) =>
      slides[Math.min(last, index)].firstElementChild?.clientHeight ?? 0;
    const height = tall(from) + (tall(from + 1) - tall(from)) * (place - from);
    if (height) at.style.setProperty("--tall", `${height.toFixed(1)}px`);
    slides.forEach((slide, index) =>
      slide.style.setProperty(
        "--off",
        Math.max(-1, Math.min(1, index - place)).toFixed(3),
      ),
    );
    return order.current[Math.round(place)];
  }, []);

  const onScroll = () => {
    const now = follow();
    if (!now || now === wanted.current) return;
    const names = order.current;
    const on = names.indexOf(now) > names.indexOf(wanted.current ?? "");
    wanted.current = now;
    setFront(now);
    kept.write(id, now);
    tick();
    if (!touched.current) return;
    touched.current = false;
    trackControlGesture("home_rail_swipe", {
      kind: "swipe",
      value: on ? "left" : "right",
      action: on ? "next" : "previous",
    });
  };

  // Its place: the one kept, and the same one when a plate before it comes or
  // goes, or the page comes back from being out of sight.
  useIsoLayoutEffect(() => {
    order.current = names ? names.split(",") : [];
    const at = strip.current;
    if (!at || !order.current.length) return;
    wanted.current ??= kept.read(id);
    const index = Math.max(0, order.current.indexOf(wanted.current ?? ""));
    const slide = [...at.children].filter(
      (one) => (one as HTMLElement).offsetWidth > 0,
    )[index] as HTMLElement | undefined;
    if (slide)
      at.scrollLeft =
        slide.offsetLeft - (at.firstElementChild as HTMLElement).offsetLeft;
    // The kept place is only known in the browser, before it paints.
    setFront(order.current[index]);
    follow();
  }, [names, id, follow]);

  const go = (key: string) => {
    const at = strip.current;
    const index = order.current.indexOf(key);
    if (!at || index < 0) return;
    const slides = [...at.children].filter(
      (one) => (one as HTMLElement).offsetWidth > 0,
    ) as HTMLElement[];
    const slide = slides[index];
    if (!slide) return;
    touched.current = false;
    const still = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    at.scrollTo?.({
      left: slide.offsetLeft - slides[0].offsetLeft,
      behavior: still ? "auto" : "smooth",
    });
  };

  const now = shown.some(({ key }) => key === front) ? front : shown[0]?.key;
  return (
    <div
      ref={box}
      className={styles.rail}
      data-home-rail={now ?? ""}
      data-rail={id}
      data-empty={shown.length ? undefined : ""}
      data-one={shown.length === 1 ? "" : undefined}
      style={{ "--of": Math.max(1, shown.length) } as CSSProperties}
    >
      {shown.length > 1 ? (
        <nav className={styles.names} aria-label={label}>
          <i className={styles.lens} aria-hidden="true" />
          {shown.map(({ key, name, icon: Icon }) => {
            const count = counts[key];
            return (
              <button
                key={key}
                type="button"
                aria-current={key === now ? "true" : undefined}
                data-sx-feature="home_rail_pick"
                onClick={() => go(key)}
              >
                <span className={styles.sign}>
                  <Icon size={19} strokeWidth={2.1} aria-hidden="true" />
                  {count ? (
                    <b data-late={count.late ? "" : undefined}>
                      {count.count > 99 ? "99+" : count.count}
                    </b>
                  ) : null}
                </span>
                <span className={styles.word}>{name}</span>
              </button>
            );
          })}
        </nav>
      ) : null}
      <div
        ref={strip}
        className={styles.strip}
        onScroll={onScroll}
        onTouchStart={() => {
          touched.current = true;
        }}
      >
        {plates.map((plate) => (
          <Plate
            key={plate.key}
            plate={plate}
            there={filled[plate.key] !== false}
            onFilled={onFilled}
            onCount={onCount}
            onSize={follow}
          />
        ))}
      </div>
    </div>
  );
}
