"use client";

/**
 * The picture while a report is made: the call as two sheets of silk that run
 * through a ring of glass. The flat drawing stands first and shows the same
 * thing; where the phone can carry it the 3D one takes its place. With reduced
 * motion, on a weak phone or with data saving the flat one stays.
 */
import { useEffect, useId, useMemo, useRef, useState } from "react";

import { useThemeNow } from "../market/theme-now";
import {
  readPhone,
  rememberSlow,
  stillReason,
} from "../welcome/model/fallback";
import { soft, type Reading } from "./reading-land";
import type { ReadingScene } from "./reading-scene";
import styles from "./reading-stage.module.css";

/** The page paints and its words settle before the 3D is fetched. */
const FETCH_AFTER_MS = 250;

export function ReadingStage({
  reading,
  label,
  still = false,
}: {
  reading: Reading;
  /** Said to a screen reader in place of the picture. */
  label: string;
  /** Never the 3D (a check of the flat drawing). */
  still?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const scene = useRef<ReadingScene | null>(null);
  const [live, setLive] = useState(false);
  const [gone, setGone] = useState(false);
  const theme = useThemeNow();
  const latest = useRef(reading);
  useEffect(() => {
    latest.current = reading;
    scene.current?.set(reading);
  }, [reading]);

  useEffect(() => {
    const element = box.current;
    if (!element || gone || still || stillReason(readPhone())) return;
    let over = false;
    const giveUp = () => {
      scene.current = null;
      if (over) return;
      rememberSlow();
      setLive(false);
      setGone(true);
    };
    const timer = window.setTimeout(() => {
      import("./reading-scene").then(
        ({ startReading }) => {
          if (over) return;
          scene.current = startReading({
            box: element,
            theme,
            reading: latest.current,
            onReady: () => setLive(true),
            onGiveUp: giveUp,
          });
        },
        () => undefined,
      );
    }, FETCH_AFTER_MS);
    return () => {
      over = true;
      window.clearTimeout(timer);
      scene.current?.stop();
      scene.current = null;
      setLive(false);
    };
  }, [theme, gone, still]);

  return (
    <div
      className={styles.stage}
      role="img"
      aria-label={label}
      data-live={live || undefined}
      data-step={reading.step}
    >
      <FlatReading reading={reading} />
      <div ref={box} className={styles.live} />
    </div>
  );
}

const WIDE = 360;
const MID = 100;
const CALM = 0.14;
/** One voice as an even line; `part`: which of its threads. */
export function thread(
  row: readonly number[] | null,
  side: 1 | -1,
  part: number,
): string {
  const points = Array.from({ length: 49 }, (_, n) => {
    const at = n / 48;
    const tall = row ? (row[Math.round(at * (row.length - 1))] ?? 0) : CALM;
    const ends = Math.min(1, at * 14, (1 - at) * 14);
    const sway = Math.sin(at * 9 + part * 2) * 3 * (1 - part);
    const y = MID - side * (3 + tall * 78 * part * ends) + sway;
    return [at * WIDE, y] as const;
  });
  return points
    .map(([x, y], n) => {
      if (!n) return `M${x.toFixed(1)} ${y.toFixed(1)}`;
      const [px, py] = points[n - 1];
      const half = (px + x) / 2;
      return `C${half.toFixed(1)} ${py.toFixed(1)} ${half.toFixed(1)} ${y.toFixed(1)} ${x.toFixed(1)} ${y.toFixed(1)}`;
    })
    .join("");
}

const THREADS = [1, 0.8, 0.62, 0.45, 0.3, 0.16];
const ROWS = [58, 84, 76, 82, 60, 86, 70];

function FlatReading({ reading }: { reading: Reading }) {
  const id = useId();
  const writing = reading.step === "writing";
  const now = reading.said.at(-1);
  // The whole call in a phone's width: calmer than the part the 3D shows.
  const rows = useMemo(
    () =>
      reading.voices && {
        seller: soft(reading.voices.seller, 14),
        customer: soft(reading.voices.customer, 14),
      },
    [reading.voices],
  );
  const at = writing ? 0.32 : (now?.at ?? 0.5);
  return (
    <div className={styles.flat} aria-hidden="true">
      <svg
        className={styles.silk}
        viewBox={`0 0 ${WIDE} ${MID * 2}`}
        preserveAspectRatio="none"
      >
        <defs>
          {(["seller", "customer"] as const).map((side) => (
            <linearGradient
              key={side}
              id={`${id}-${side}`}
              x1="0"
              x2="0"
              y1={side === "seller" ? "0" : "1"}
              y2={side === "seller" ? "1" : "0"}
            >
              <stop offset="0" className={styles.high} data-side={side} />
              <stop offset="1" className={styles.low} data-side={side} />
            </linearGradient>
          ))}
        </defs>
        {(["seller", "customer"] as const).map((side) => (
          <g key={side} data-side={side}>
            <path
              d={`${thread(rows?.[side] ?? null, side === "seller" ? 1 : -1, 1)}L${WIDE} ${MID}L0 ${MID}Z`}
              fill={`url(#${id}-${side})`}
            />
            {THREADS.map((part) => (
              <path
                key={part}
                className={styles.thread}
                style={{ opacity: 0.25 + part * 0.7 }}
                d={thread(
                  rows?.[side] ?? null,
                  side === "seller" ? 1 : -1,
                  part,
                )}
              />
            ))}
          </g>
        ))}
      </svg>
      <svg
        className={styles.ring}
        viewBox="0 0 60 100"
        style={{ left: `${Math.min(84, Math.max(16, at * 100))}%` }}
      >
        <ellipse cx="30" cy="50" rx="25" ry="46" />
        <ellipse cx="29" cy="50" rx="21.6" ry="42.4" />
      </svg>
      {writing ? (
        <span className={styles.sheet}>
          {ROWS.map((wide, n) => (
            <i key={n} style={{ width: `${wide}%` }} />
          ))}
        </span>
      ) : null}
    </div>
  );
}
