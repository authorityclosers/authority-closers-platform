/**
 * The living brain (Founders Brain): two halves and the base, seven parts for
 * the guide's seven. A part is clear glass until it knows something, then it
 * fills with its own light, more with every answer; the part that has just
 * learned opens with one burst. Light runs along its edges and the whole of it
 * breathes; with less motion asked for it stands still with the same light.
 * One picture for the eye only: the words beside it say the same.
 */
import type { CSSProperties } from "react";

import styles from "./brain-sign.module.css";

/** The left half on a 120 x 118 field; the right half is its mirror. */
const HALF = [
  {
    edge: "M58 9.5C53 3.6 43.6 3.4 38 8.4C30 6.4 22.4 11.4 21 19.2C16.4 21.4 13.8 26.8 14.6 32.2C22 37.4 31.6 37.6 40.4 35.4C47 33.8 53.4 34.4 58 36.6Z",
    folds:
      "M23.6 21.6C29.4 18.4 36 21.4 35.4 28.2M44.6 9.8C42 16.4 46.4 22.2 53.4 20.6",
  },
  {
    edge: "M12.8 35.8C7.6 40.4 5.6 48.4 8.2 55.2C4.8 60.6 5.2 67.6 9 72C17.6 75.8 27 73.4 36 72.4C44.6 71.6 52 72.6 58 74.8V40.6C52.8 38.2 47 38 41.2 39.4C31.2 42 20.8 41.8 12.8 35.8Z",
    folds:
      "M10.8 53.6C17.8 48.4 27 51.6 26.8 59.4M39 47.4C33.6 53.6 37.6 61.8 45.8 60.6C51 59.8 54.6 62.6 54.4 67.4M17.6 67.2C22.6 62.6 29.6 62.8 33.4 66.6",
  },
  {
    edge: "M10.8 76.2C10.8 84.2 16.6 90.4 24.2 91.4C27.6 97.4 35.4 99.6 41.8 97.2C46.2 100.2 53 100 58 96.4V78.8C51 76.2 44 75.6 36.2 76.4C27.6 77.2 19.2 79.4 10.8 76.2Z",
    folds:
      "M22.8 85.8C27.8 80.6 35.6 82.2 37.8 88.4M49 81.6C44.8 86.2 47.6 92.4 54 91.4",
  },
] as const;
const BASE = {
  edge: "M43 101.6C48.6 103.8 54.8 103.2 60 100.6C65.2 103.2 71.4 103.8 77 101.6C77.6 108.4 70.6 113.6 60 113.6C49.4 113.6 42.4 108.4 43 101.6Z",
  folds: "M49.6 107.8C56.2 110 63.8 110 70.4 107.8",
} as const;
const MIRROR = "matrix(-1 0 0 1 120 0)";

/** Part by part in the guide's order: left, then right, then the base. */
const PARTS: readonly {
  edge: string;
  folds: string;
  turn?: string;
}[] = [
  HALF[0],
  { ...HALF[0], turn: MIRROR },
  HALF[1],
  { ...HALF[1], turn: MIRROR },
  HALF[2],
  { ...HALF[2], turn: MIRROR },
  BASE,
];

export function BrainSign({
  size = 44,
  lit,
  grown,
  working = false,
  glass = false,
}: {
  size?: number;
  /** How much each of the seven parts knows, 0 to 1; without it all are lit. */
  lit?: readonly number[];
  /** The part that has just learned something, 0 to 6. */
  grown?: number;
  /** Taking in what was said: the light runs faster, part after part. */
  working?: boolean;
  /** White lines, to stand on coloured glass (Home's strip). */
  glass?: boolean;
}) {
  return (
    <span
      className={styles.sign}
      data-working={working || undefined}
      data-grown={grown === undefined ? undefined : ""}
      data-glass={glass || undefined}
      style={{ "--size": `${size}px` } as CSSProperties}
      aria-hidden="true"
    >
      <svg viewBox="0 0 120 118" fill="none">
        {PARTS.map(({ edge, folds, turn }, index) => {
          const share = Math.max(0, Math.min(1, lit ? (lit[index] ?? 0) : 1));
          return (
            <g key={index} transform={turn}>
              <g
                data-part={index}
                data-lit={share > 0 || undefined}
                data-grown={grown === index || undefined}
                style={
                  {
                    // One answer already shows; the last ones make it whole.
                    "--share": share > 0 ? 0.42 + share * 0.58 : 0,
                    "--at": index,
                  } as CSSProperties
                }
              >
                <path className={styles.body} d={edge} />
                <path className={styles.light} d={edge} />
                <path className={styles.folds} d={folds} />
                <path className={styles.edge} d={edge} />
                <path className={styles.pulse} d={edge} pathLength="100" />
              </g>
            </g>
          );
        })}
      </svg>
    </span>
  );
}
