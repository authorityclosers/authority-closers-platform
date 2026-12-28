"use client";

/**
 * "42 calls in 7 days": the week as seven pillars, for a company whose month
 * has little to say yet (owner, 26 Dec 2026). Each is as high as that day's
 * calls, solid up to those picked up, and says its number.
 */
import { Users } from "lucide-react";
import { useMemo, type ReactNode } from "react";

import styles from "./hero-month.module.css";
import { OnStep, StairsScene, useDrawn } from "./hero-stairs";
import {
  heroAct,
  type HeroData,
  type HeroPicture,
  type HeroPictureProps,
} from "./hero-types";
import type { HeroDay } from "./hero-now";
import { dayName, weekStairs, weekSum } from "./hero-week-math";

const NO_WEEK: readonly HeroDay[] = [];
const COUNT = new Intl.NumberFormat("en-IN");
const some = (count: number, one: string, more: string) =>
  `${COUNT.format(count)} ${count === 1 ? one : more}`;

export function weekWords(data: HeroData) {
  const { calls, connected, won, leads } = weekSum(data.company?.week ?? []);
  return {
    head: some(calls, "call", "calls"),
    // What came of them, the best first; never a line of noughts.
    more: [
      won
        ? some(won, "sale", "sales")
        : connected
          ? `${COUNT.format(connected)} picked up`
          : null,
      leads ? some(leads, "new lead", "new leads") : null,
    ].filter((part): part is string => part !== null),
  };
}

/** Nobody new, near or late has a Call of their own on Home, and there are
 *  leads to call again: the way to them stands on the picture. */
export const weekCalls = ({ company, near, late }: HeroData) =>
  !near.length && !late && (company?.open ?? 0) > 0;

/** Seven days and their words: the company's here, one's own in hero-own.tsx. */
export function WeekPicture({
  week,
  head,
  more,
  href,
  beside = null,
  active,
  onAct,
  stage,
  live,
}: Omit<HeroPictureProps, "data" | "tell"> & {
  week: readonly HeroDay[];
  head: string;
  more: string;
  /** Where the words lead. */
  href: string;
  beside?: ReactNode;
}) {
  const stairs = useMemo(() => weekStairs(week), [week]);
  const [box, drawn] = useDrawn(stairs);
  if (!stairs) return null;
  return (
    <div className={styles.month} data-live={live ? "" : undefined}>
      <StairsScene box={box} drawn={drawn} stage={stage} />
      {drawn ? (
        <ol className={styles.steps} aria-label="Calls on each day">
          {week.map((day, index) => {
            const at = drawn.steps[index];
            return at ? (
              <OnStep key={day.day} at={at} over>
                <b>{day.calls ? COUNT.format(day.calls) : ""}</b>
              </OnStep>
            ) : null;
          })}
        </ol>
      ) : null}
      <button
        type="button"
        className={styles.head}
        tabIndex={active ? undefined : -1}
        {...heroAct("week", "open")}
        onClick={() => onAct({ kind: "go", href })}
      >
        <strong>{head}</strong>
        <span>{more}</span>
      </button>
      {beside}
      {drawn ? (
        <ol className={styles.days} aria-hidden="true">
          {week.map((day, index) => {
            const at = drawn.steps[index];
            return at ? (
              <li
                key={day.day}
                data-today={index === week.length - 1 ? "" : undefined}
                style={{ left: `${((at.left + at.right) / 2).toFixed(1)}px` }}
              >
                {dayName(day.day, index === week.length - 1)}
              </li>
            ) : null;
          })}
        </ol>
      ) : null}
    </div>
  );
}

function Picture({ data, ...rest }: HeroPictureProps) {
  const { active, onAct, stage, live } = rest;
  const words = weekWords(data);
  return (
    <WeekPicture
      {...{ active, onAct, stage, live }}
      week={data.company?.week ?? NO_WEEK}
      head={words.head}
      more={["in 7 days", ...words.more].join(", ")}
      href="/growth"
      beside={
        weekCalls(data) ? (
          <span className={styles.flag} data-beside="">
            <button
              type="button"
              className={styles.set}
              tabIndex={active ? undefined : -1}
              {...heroAct("week", "open")}
              onClick={() => onAct({ kind: "go", href: "/leads" })}
            >
              <Users size={19} strokeWidth={2.2} aria-hidden="true" />
              Open leads
            </button>
          </span>
        ) : null
      }
    />
  );
}

export const weekPicture: HeroPicture = {
  key: "week",
  title: "This week",
  has: ({ company }) => weekStairs(company?.week ?? []) !== null,
  Picture,
  scene: () => import("./hero-week-scene"),
};
