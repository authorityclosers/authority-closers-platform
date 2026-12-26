/**
 * Five pieces of glass in a ring: five questions, or the five things of a role
 * play. A piece is lit green for one that landed, violet for one to learn from
 * and clear while it waits. The pictures are our own (public/ask-dipak/
 * practice); what they say stands in words beside them.
 */
import type { CSSProperties, ReactNode } from "react";

import styles from "./practice.module.css";

export type Piece = "clear" | "learn" | "part" | "good";

/** One fifth of the ring, from its middle: 72 degrees, the first one on top. */
export function sector(at: number): string {
  const point = (degrees: number) => {
    const angle = ((degrees - 90) * Math.PI) / 180;
    return `${(50 + 80 * Math.cos(angle)).toFixed(1)}% ${(50 + 80 * Math.sin(angle)).toFixed(1)}%`;
  };
  const middle = at * 72;
  return `polygon(50% 50%, ${point(middle - 36)}, ${point(middle)}, ${point(middle + 36)})`;
}

/** So many of five as pieces: the right ones first, then those to learn. */
export const piecesOf = (right: number, answered: number): Piece[] =>
  Array.from({ length: 5 }, (_, at) =>
    at < right ? "good" : at < answered ? "learn" : "clear",
  );

export function Ring({
  pieces,
  here = null,
  busy = false,
  children,
}: {
  pieces: readonly Piece[];
  /** The one asked now. */
  here?: number | null;
  busy?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className={styles.ring} data-busy={busy || undefined}>
      <span
        className={styles.glow}
        data-lit={pieces.includes("good") || undefined}
        aria-hidden="true"
      />
      <span className={styles.glass} aria-hidden="true" />
      {pieces.map((piece, at) =>
        piece === "clear" && at !== here ? null : (
          <span
            key={`${at}:${piece}`}
            className={styles.piece}
            data-piece={piece === "clear" ? "here" : piece}
            style={
              {
                clipPath: sector(at),
                WebkitClipPath: sector(at),
                "--at": at,
              } as CSSProperties
            }
            aria-hidden="true"
          />
        ),
      )}
      {children ? <div className={styles.middle}>{children}</div> : null}
    </div>
  );
}
