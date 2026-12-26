"use client";

/**
 * Meta and Google side by side: money falls in at the top and what it became
 * comes out below, leads, then good leads, then sales. At each step the wider
 * stream is the platform that brought more, so a stream that starts wide and
 * ends thin is money that bought little. The numbers are written on it.
 */
import { useId, type ReactNode } from "react";

import { tick } from "../ui/haptics";
import {
  count,
  NAMES,
  rupees,
  type Money,
  type Platform,
  type PlatformView,
} from "./campaigns-client";
import { AdMark } from "./ad-mark";
import styles from "./campaigns.module.css";

/** The wider stream at each step: money, leads, good leads, sales. The other one
 *  is thinner by what it brought, but never thinner than the words on it. */
const WIDEST = [1, 0.9, 0.78, 0.66];
const WORDS = 0.48;
const NOTHING = 0.3;
/** Where each step stands in the 0-100 box: the top, then each row's middle. */
const AT = [0, 22, 55, 88];

const total = (item: PlatformView) =>
  item.spend.reduce((sum, money) => sum + money.amount, 0);

/** Each platform's width at each step, as a share of its half. */
export function widths(
  item: PlatformView,
  others: readonly PlatformView[],
): number[] {
  const currencies = new Set(
    others.flatMap((other) => other.spend.map((money) => money.currency)),
  );
  const steps: ((other: PlatformView) => number)[] = [
    // Two currencies can't be compared: both start whole.
    (other) => (currencies.size > 1 ? Number(total(other) > 0) : total(other)),
    (other) => other.leads,
    (other) => other.good,
    (other) => other.sales,
  ];
  return steps.map((of, index) => {
    const most = Math.max(...others.map(of));
    return most > 0 && of(item) > 0
      ? WORDS + (WIDEST[index] - WORDS) * (of(item) / most)
      : NOTHING;
  });
}

/** One stream's outline, its two edges mirrored and smooth between steps. */
export function outline(steps: readonly number[]): string {
  const side = (sign: 1 | -1) =>
    [...steps, steps[steps.length - 1]].map(
      (width, index) =>
        [50 + sign * width * 49, AT[index] ?? 100] as [number, number],
    );
  const curve = (points: [number, number][]) =>
    points
      .slice(1)
      .map(([x, y], index) => {
        const [px, py] = points[index];
        const middle = (py + y) / 2;
        return `C${px} ${middle} ${x} ${middle} ${x} ${y}`;
      })
      .join("");
  const right = side(1);
  const left = side(-1).reverse();
  return `M${right[0].join(" ")}${curve(right)}L${left[0].join(" ")}${curve(left)}Z`;
}

function Stream({ steps, empty }: { steps: number[]; empty?: boolean }) {
  const id = useId();
  const path = outline(steps);
  return (
    <svg
      className={styles.stream}
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
      aria-hidden="true"
      data-empty={empty ? "" : undefined}
    >
      <defs>
        <linearGradient id={`${id}fill`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" className={styles.from} />
          <stop offset="0.5" className={styles.through} />
          <stop offset="1" className={styles.into} />
        </linearGradient>
        <linearGradient id={`${id}shine`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" className={styles.lit} />
          <stop offset="0.3" className={styles.clear} />
          <stop offset="0.7" className={styles.clear} />
          <stop offset="1" className={styles.lit} />
        </linearGradient>
      </defs>
      <path d={path} fill={`url(#${id}fill)`} />
      <path d={path} fill={`url(#${id}shine)`} />
      <path
        d={path}
        className={styles.edge}
        fill="none"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

function Step({
  value,
  one,
  more,
  each,
  currency,
}: {
  value: number;
  one: string;
  more: string;
  each: number | null;
  currency: string | undefined;
}) {
  return (
    <li>
      <strong>{count(value)}</strong> <span>{value === 1 ? one : more}</span>
      {each !== null && currency ? (
        <small>{rupees({ currency, amount: each })} each</small>
      ) : null}
    </li>
  );
}

const spentWords = (spend: Money[]) =>
  spend.length ? spend.map((money) => rupees(money, true)).join(" + ") : "₹0";

export function Streams({
  platforms,
  connect,
}: {
  platforms: PlatformView[];
  /** The one button of a platform that isn't connected yet. */
  connect: (platform: Platform, state: PlatformView["state"]) => ReactNode;
}) {
  const on = platforms.filter((item) => item.state === "on");
  return (
    <div className={styles.streams}>
      {platforms.map((item) => {
        const currency = item.spend[0]?.currency;
        const live = item.state === "on";
        return (
          <section
            key={item.platform}
            className={styles.side}
            data-platform={item.platform}
            aria-label={NAMES[item.platform]}
          >
            <header>
              <AdMark platform={item.platform} size={30} />
              <h2>{NAMES[item.platform]}</h2>
            </header>
            {live ? (
              <p className={styles.spent}>
                <strong>{spentWords(item.spend)}</strong> <span>spent</span>
              </p>
            ) : null}
            <div className={styles.fall} data-live={live ? "" : undefined}>
              <Stream steps={live ? widths(item, on) : WIDEST} empty={!live} />
              {live ? (
                <ul>
                  <Step
                    value={item.leads}
                    one="lead"
                    more="leads"
                    each={item.perLead}
                    currency={currency}
                  />
                  <Step
                    value={item.good}
                    one="good lead"
                    more="good leads"
                    each={item.perGood}
                    currency={currency}
                  />
                  <Step
                    value={item.sales}
                    one="sale"
                    more="sales"
                    each={item.perSale}
                    currency={currency}
                  />
                </ul>
              ) : (
                <div className={styles.join} onClick={() => tick()}>
                  {connect(item.platform, item.state)}
                </div>
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}
