"use client";

/**
 * "₹9.1 L to go in 7 days": the month as stairs, one step a day (owner, 25 Dec
 * 2026: "the month climbs"). With few sales each of them is a step with its own
 * amount (26 Dec 2026: "on a small scale that would look just empty"). Solid green is money that came, bright glass can
 * still come, orange is slipping away. The three figures stand under their own
 * part of the stairs and open what they are made of. The flat drawing stands
 * where the 3D will (hero-month-math.ts), so nothing moves when it comes.
 */
import { Check, Target } from "lucide-react";
import { useLayoutEffect, useMemo, useRef } from "react";

import { displayName } from "../display-name";
import { firstName } from "./hero-closest-rule";
import { monthSays, monthStairs, saleStairs } from "./hero-month-math";
import styles from "./hero-month.module.css";
import { OnStep, StairsScene, useDrawn } from "./hero-stairs";
import {
  heroAct,
  type HeroData,
  type HeroPicture,
  type HeroPictureProps,
} from "./hero-types";
import { amount, figureOf } from "./money-math";
import { noneWord } from "./money-sum";
import { inr, monthName } from "./revenue-client";

export type MonthWords = { head: string; more: string; reached: boolean };

/** The month's few sales, each of them a step; none where its days are. */
export const fewSales = (data: HeroData) => {
  const sales = data.company?.sales ?? [];
  return data.month && saleStairs(sales, data.month, data.money) ? sales : [];
};

/** The bar's own words (revenue-bar.tsx), larger. */
export function monthWords(data: HeroData): MonthWords | null {
  const { month } = data;
  if (!month) return null;
  const { target, won, left } = month;
  const few = fewSales(data).length;
  if (few && (target === null || won < target))
    return {
      head: few === 1 ? "1 sale" : `${few} sales`,
      more:
        target === null
          ? `${inr(won)} won in ${monthName(month.month)}`
          : `${inr(won)} won, ${inr(target - won)} to go`,
      reached: false,
    };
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
  const parts = useRef<HTMLUListElement>(null);
  const flag = useRef<HTMLSpanElement>(null);
  const { month, money } = data;
  const stairs = useMemo(() => monthStairs(data), [data]);
  const [box, drawn] = useDrawn(stairs);
  const few = fewSales(data);
  // The figures move under their parts before anything is painted.
  useLayoutEffect(() => {
    const list = parts.current;
    if (!list || !drawn) return;
    const place = () => {
      const items = [...list.children] as HTMLElement[];
      // The page's own margin: the stairs run past it, the words don't.
      const side = (drawn.width - (list.parentElement?.clientWidth ?? 0)) / 2;
      const want = items.map((item) =>
        item.dataset.part === "coming"
          ? (drawn.places.coming ?? drawn.width * 0.5)
          : item.dataset.part === "slipping"
            ? (drawn.places.slipping ?? drawn.width)
            : side,
      );
      const at = standAt(
        want,
        items.map((item) => item.offsetWidth),
        side,
        drawn.width - side,
        drawn.wide ? 28 : 12,
      );
      items.forEach((item, index) => {
        item.style.transform = `translateX(${at[index]}px)`;
      });
      const mark = flag.current;
      if (mark) {
        const half = mark.offsetWidth / 2;
        const x = Math.min(drawn.width - 16 - half, drawn.places.top.x);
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
        ? figureOf(money[half])
        : noneWord(half, money);
  // The target's flag stands on the last step only where it takes one there.
  const nextReaches =
    (month.salesToGo ?? 99) <= (stairs?.steps.length ?? 0) - few.length;
  const coming = figure("coming");
  const slipping = figure("slipping");
  return (
    <div className={styles.month} data-live={live ? "" : undefined}>
      <StairsScene box={box} drawn={drawn} stage={stage} />
      {drawn && few.length ? (
        <ol className={styles.steps} aria-label="Sales this month">
          {few.map((sale, index) => {
            const at = drawn.steps[index];
            const name = displayName(sale.name);
            return at ? (
              <OnStep key={sale.lead_id} at={at} kind="won">
                <b>{amount(sale.amount)}</b>
                {/* Six side by side have room for the amount alone. */}
                {few.length < 5 && firstName(name) ? (
                  <span>{firstName(name)}</span>
                ) : null}
              </OnStep>
            ) : null;
          })}
          {drawn.steps[few.length] && few.length < 5 ? (
            <OnStep at={drawn.steps[few.length]} kind="next">
              <span>Next</span>
            </OnStep>
          ) : null}
        </ol>
      ) : null}
      {drawn ? (
        month.target !== null ? (
          words.reached || (few.length && !nextReaches) ? null : (
            <span ref={flag} className={styles.flag}>
              <b>{inr(month.target)}</b>
            </span>
          )
        ) : month.sets ? (
          <span
            ref={few.length ? undefined : flag}
            className={styles.flag}
            // Few steps are wide: it stands beside the head, not over them.
            data-beside={few.length ? "" : undefined}
          >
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
        {month.target === null || words.reached || few.length ? null : (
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
