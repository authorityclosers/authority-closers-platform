/**
 * A voice as light: each buyer has a line of their own, and a calm green one
 * stands for the calls that were read. Drawn once from numbers, no sound.
 */
import { useId, type CSSProperties } from "react";

import styles from "./practice.module.css";

type Mood = Readonly<{
  lines: number;
  /** How tall, how many waves, how sharp, how far the lines stand apart. */
  high: number;
  waves: number;
  sharp: number;
  apart: number;
  colours: readonly [string, string, string];
}>;
const MOODS: Readonly<Record<string, Mood>> = {
  busy: {
    lines: 9,
    high: 0.62,
    waves: 13,
    sharp: 1.9,
    apart: 0.5,
    colours: ["orange", "rose", "orange"],
  },
  price: {
    lines: 16,
    high: 0.82,
    waves: 1.5,
    sharp: 1,
    apart: 1.5,
    colours: ["sky", "violet", "sky"],
  },
  doubt: {
    lines: 14,
    high: 0.66,
    waves: 2.2,
    sharp: 1,
    apart: 2.6,
    colours: ["emerald", "sky", "emerald"],
  },
  taken: {
    lines: 14,
    high: 0.7,
    waves: 3,
    sharp: 1,
    apart: 3.14,
    colours: ["violet", "rose", "violet"],
  },
  angry: {
    lines: 10,
    high: 0.95,
    waves: 7,
    sharp: 3.2,
    apart: 0.9,
    colours: ["rose", "orange", "rose"],
  },
  heard: {
    lines: 12,
    high: 0.7,
    waves: 3.6,
    sharp: 1.2,
    apart: 1.1,
    colours: ["emerald", "sky", "emerald"],
  },
};
const WIDE = 360;
const TALL = 180;

export function linePath(mood: Mood, line: number): string {
  const share = mood.lines === 1 ? 0 : line / (mood.lines - 1);
  let path = "";
  const step = mood.waves > 5 ? 2 : 5;
  for (let x = 0; x <= WIDE; x += step) {
    const t = x / WIDE;
    // Quiet at both ends, as a voice comes and goes.
    const loud =
      Math.sin(Math.PI * t) ** 1.6 * (0.7 + 0.3 * Math.sin(t * 11 + 1));
    const turn = t * mood.waves * Math.PI * 2 + share * mood.apart;
    const raw = Math.sin(turn) * 0.72 + Math.sin(turn * 0.53 + 1.7) * 0.28;
    const y =
      TALL / 2 -
      Math.sign(raw) *
        Math.abs(raw) ** (1 / mood.sharp) *
        loud *
        (TALL / 2 - 6) *
        mood.high *
        (1 - share * 0.55);
    path += `${x ? "L" : "M"}${x} ${y.toFixed(1)}`;
  }
  return path;
}

export function Wave({
  mood,
  loud = false,
}: {
  mood: string;
  /** A call is playing: the line speaks with it. */
  loud?: boolean;
}) {
  const look = MOODS[mood] ?? MOODS.heard;
  const id = useId();
  return (
    <svg
      key={mood}
      className={styles.wave}
      data-loud={loud || undefined}
      viewBox={`0 0 ${WIDE} ${TALL}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={id} x1="0" x2="1">
          {look.colours.map((colour, at) => (
            <stop
              key={at}
              offset={at / 2}
              style={{ stopColor: `var(--lx-home-${colour})` } as CSSProperties}
            />
          ))}
        </linearGradient>
      </defs>
      {Array.from({ length: look.lines }, (_, line) => (
        <path
          key={line}
          d={linePath(look, line)}
          fill="none"
          stroke={`url(#${id})`}
          strokeWidth={line ? 1 : 2.4}
          strokeOpacity={line ? 0.62 - (0.42 * line) / look.lines : 1}
          vectorEffect="non-scaling-stroke"
          style={{ "--at": line } as CSSProperties}
        />
      ))}
    </svg>
  );
}
