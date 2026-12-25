"use client";

/**
 * "₹9.1 L to go in 7 days": the month as stairs, one step a day (owner, 25 Dec
 * 2026: "the month climbs"). Solid green is money that came, bright glass can
 * still come, orange is slipping away. The three figures stand under their own
 * part of the stairs and open what they are made of. The flat drawing stands
 * where the 3D will (hero-month-math.ts), so nothing moves when it comes.
 */
import { Check, Target } from "lucide-react";
import {
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";

import {
  facesOf,
  monthSays,
  placesOf,
  stairsOf,
  viewOf,
} from "./hero-month-math";
import styles from "./hero-month.module.css";
import {
  heroAct,
  type HeroData,
  type HeroPicture,
  type HeroPictureProps,
} from "./hero-types";
import { amount } from "./money-math";
import { noneWord } from "./money-sum";
import { inr, monthName } from "./revenue-client";

export type MonthWords = { head: string; more: string; reached: boolean };

/** The bar's own words (revenue-bar.tsx), larger. */
export function monthWords(data: HeroData): MonthWords | null {
  const { month } = data;
  if (!month) return null;
  const { target, won, left } = month;
  if (target === null)
    return {
      head: inr(won),
      more: `won in ${monthName(month.month)}`,
      reached: false,
    };
  if (won >= target)
    return { head: inr(won), more: "won, target reached", reached: true };
  return {
    head: inr(target - won),
    more: left <= 1 ? "to go, last day" : `to go in ${left} days`,
    reached: false,
  };
}

function useSize() {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(
    null,
  );
  useLayoutEffect(() => {
    const node = box.current;
    if (!node) return;
    const read = () => {
      const { clientWidth: width, clientHeight: height } = node;
      if (width && height)
        setSize((was) =>
          was?.width === width && was.height === height
            ? was
            : { width, height },
        );
    };
    read();
    if (typeof ResizeObserver !== "function") return;
    const watch = new ResizeObserver(read);
    watch.observe(node);
    return () => watch.disconnect();
  }, []);
  return [box, size] as const;
}

/** The three figures side by side: each under its own part, never over the
 *  one before it, never past the edge. */
export function standAt(
  want: readonly number[],
  widths: readonly number[],
  from: number,
  to: number,
  gap: number,
): number[] {
  const at = [...want];
  let least = from;
  at.forEach((x, index) => {
    at[index] = Math.max(x, least);
    least = at[index] + widths[index] + gap;
  });
  let most = to;
  for (let index = at.length - 1; index >= 0; index -= 1) {
    at[index] = Math.max(from, Math.min(at[index], most - widths[index]));
    most = at[index] - gap;
  }
  return at.map(Math.round);
}

function Picture({ data, active, onAct, stage, live }: HeroPictureProps) {
  const id = useId().replace(/\W/g, "");
  const [box, size] = useSize();
  const parts = useRef<HTMLUListElement>(null);
  const flag = useRef<HTMLSpanElement>(null);
  const { month, money } = data;
  const stairs = useMemo(
    () => (month ? stairsOf(month, money) : null),
    [month, money],
  );
  const drawn = useMemo(() => {
    if (!stairs || !size) return null;
    const { width, height } = size;
    // The wide deck is a computer's (hero-deck.module.css).
    const wide = width >= 700;
    const view = viewOf(stairs.steps.length, width, height, wide, stairs.past);
    return {
      wide,
      faces: facesOf(stairs, view, width, height),
      places: placesOf(stairs, view, width, height),
    };
  }, [stairs, size]);
  // The figures move under their parts before anything is painted.
  useLayoutEffect(() => {
    const list = parts.current;
    if (!list || !drawn || !size) return;
    const place = () => {
      const items = [...list.children] as HTMLElement[];
      // The page's own margin: the stairs run past it, the words don't.
      const side = (size.width - (list.parentElement?.clientWidth ?? 0)) / 2;
      const want = items.map((item) =>
        item.dataset.part === "coming"
          ? (drawn.places.coming ?? size.width * 0.5)
          : item.dataset.part === "slipping"
            ? (drawn.places.slipping ?? size.width)
            : side,
      );
      const at = standAt(
        want,
        items.map((item) => item.offsetWidth),
        side,
        size.width - side,
        drawn.wide ? 28 : 12,
      );
      items.forEach((item, index) => {
        item.style.transform = `translateX(${at[index]}px)`;
      });
      const mark = flag.current;
      if (mark) {
        const half = mark.offsetWidth / 2;
        const x = Math.min(size.width - 16 - half, drawn.places.top.x);
        mark.style.transform = `translate(${Math.round(x - half)}px, ${Math.round(Math.max(0, drawn.places.top.y - mark.offsetHeight - 6))}px)`;
      }
    };
    place();
    let gone = false;
    void document.fonts?.ready.then(() => {
      if (!gone) place();
    });
    return () => {
      gone = true;
    };
  });
  const words = monthWords(data);
  if (!month || !words) return null;
  const still = active ? undefined : -1;
  const figure = (half: "coming" | "slipping") =>
    !money
      ? null
      : money[half].leads
        ? amount(money[half].worth)
        : noneWord(half, money);
  const coming = figure("coming");
  const slipping = figure("slipping");
  return (
    <div className={styles.month} data-live={live ? "" : undefined}>
      <div ref={box} className={styles.scene} aria-hidden="true">
        <div className={styles.fade}>
          {drawn && size ? (
            <svg
              className={styles.flat}
              width={size.width}
              height={size.height}
              viewBox={`0 0 ${size.width} ${size.height}`}
            >
              <defs>
                {(["won", "coming", "slipping", "open"] as const).map(
                  (kind) => (
                    <linearGradient
                      key={kind}
                      id={`${id}-${kind}`}
                      x1="0"
                      y1="0"
                      x2="0"
                      y2="1"
                      data-kind={kind}
                    >
                      <stop offset="0" data-stop="lit" />
                      <stop offset="0.42" data-stop="body" />
                      <stop offset="1" data-stop="low" />
                    </linearGradient>
                  ),
                )}
              </defs>
              {drawn.faces.map((face) => (
                <polygon
                  key={face.key}
                  points={face.points}
                  data-kind={face.kind}
                  data-side={face.side}
                  fill={
                    face.side === "front"
                      ? `url(#${id}-${face.kind})`
                      : undefined
                  }
                  style={{ "--along": face.along.toFixed(2) } as CSSProperties}
                />
              ))}
            </svg>
          ) : null}
          {stage}
        </div>
      </div>
      {drawn ? (
        month.target !== null ? (
          words.reached ? null : (
            <span ref={flag} className={styles.flag}>
              <b>{inr(month.target)}</b>
            </span>
          )
        ) : month.sets ? (
          <span ref={flag} className={styles.flag}>
            <button
              type="button"
              className={styles.set}
              tabIndex={still}
              {...heroAct("month", "target")}
              onClick={() => onAct({ kind: "target" })}
            >
              <Target size={19} strokeWidth={2.2} aria-hidden="true" />
              Set target
            </button>
          </span>
        ) : null
      ) : null}
      <button
        type="button"
        className={styles.head}
        tabIndex={still}
        disabled={month.target === null}
        aria-haspopup={month.target === null ? undefined : "dialog"}
        {...heroAct("month", "open")}
        onClick={() => onAct({ kind: "takes" })}
      >
        <strong>{words.head}</strong>
        <span data-reached={words.reached ? "" : undefined}>
          {words.reached ? (
            <Check size={20} strokeWidth={3} aria-hidden="true" />
          ) : null}
          {words.more}
        </span>
      </button>
      <ul ref={parts} className={styles.parts}>
        {month.target === null || words.reached ? null : (
          <li data-part="won">
            <button
              type="button"
              tabIndex={still}
              aria-haspopup="dialog"
              {...heroAct("month", "open")}
              onClick={() => onAct({ kind: "takes" })}
            >
              <b>{inr(month.won)}</b>
              <span>Won</span>
            </button>
          </li>
        )}
        {coming ? (
          <li data-part="coming">
            <button
              type="button"
              tabIndex={still}
              aria-haspopup="dialog"
              {...heroAct("month", "open")}
              onClick={() => onAct({ kind: "money", half: "coming" })}
            >
              <b>{coming}</b>
              <span>Can still come</span>
            </button>
          </li>
        ) : null}
        {slipping && money?.slipping.leads ? (
          <li data-part="slipping">
            <button
              type="button"
              tabIndex={still}
              aria-haspopup="dialog"
              {...heroAct("month", "open")}
              onClick={() => onAct({ kind: "money", half: "slipping" })}
            >
              <b>{slipping}</b>
              <span>Slipping away</span>
            </button>
          </li>
        ) : null}
      </ul>
    </div>
  );
}

export const monthPicture: HeroPicture = {
  key: "month",
  title: "The month",
  has: monthSays,
  Picture,
  scene: () => import("./hero-month-scene"),
};
