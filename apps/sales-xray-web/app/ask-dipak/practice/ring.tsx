/**
 * Five pieces of glass in a ring: five questions, or the five things of a role
 * play. A piece is lit green for one that landed, violet for one to learn from
 * and clear while it waits. The pictures are our own (public/ask-dipak/
 * practice); what they say stands in words beside them. A ring of another
 * number (`each`) is cut from the same picture: a piece begins and ends as the
 * drawn one does, with as much of its middle between them as it needs.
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

const HALF = 36;
/** Two cuts of one piece share this much, or a hairline shows between them. */
const LAP = 0.5;

/** One piece of a ring of `count`, as cuts of the drawn top piece: from and to
 *  in degrees from its middle, and how far the cut is turned. */
export function cutsOf(at: number, count: number) {
  const half = 180 / count;
  const middle = at * 2 * half;
  const end = Math.min(half, HALF);
  const fill = Math.max(0, half - HALF);
  const cuts = [
    { from: -HALF, to: -HALF + end + LAP, turn: middle - half + HALF },
    { from: HALF - end - LAP, to: HALF, turn: middle + half - HALF },
  ];
  // Longer than the drawn one: its middle again, as often as it takes.
  const more = Math.ceil(fill / 12);
  const wide = more ? fill / more : 0;
  for (let one = 0; one < more; one += 1)
    cuts.push({
      from: -wide - LAP,
      to: wide + LAP,
      turn: middle - fill + wide * (2 * one + 1),
    });
  return cuts;
}

function cutLook({ from, to, turn }: ReturnType<typeof cutsOf>[number]) {
  const point = (degrees: number) => {
    const angle = ((degrees - 90) * Math.PI) / 180;
    return `${(50 + 80 * Math.cos(angle)).toFixed(2)}% ${(50 + 80 * Math.sin(angle)).toFixed(2)}%`;
  };
  const shape = `polygon(50% 50%, ${point(from)}, ${point((from + to) / 2)}, ${point(to)})`;
  return {
    clipPath: shape,
    WebkitClipPath: shape,
    transform: `rotate(${turn.toFixed(2)}deg)`,
  };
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
  each = false,
  children,
}: {
  pieces: readonly Piece[];
  /** The one asked now. */
  here?: number | null;
  busy?: boolean;
  /** One piece of glass for each of them, five or not. */
  each?: boolean;
  children?: ReactNode;
}) {
  const cut = each && pieces.length > 0 && pieces.length !== 5;
  return (
    <div className={styles.ring} data-busy={busy || undefined}>
      <span
        className={styles.glow}
        data-lit={pieces.includes("good") || undefined}
        aria-hidden="true"
      />
      {cut ? (
        pieces.map((_, at) =>
          cutsOf(at, pieces.length).map((one, part) => (
            <span
              key={`${at}:${part}`}
              className={styles.glass}
              style={cutLook(one)}
              aria-hidden="true"
            />
          )),
        )
      ) : (
        <span className={styles.glass} aria-hidden="true" />
      )}
      {pieces.map((piece, at) =>
        piece === "clear" && at !== here ? null : cut ? (
          <span
            key={`${at}:${piece}`}
            className={styles.cut}
            data-piece={piece === "clear" ? "here" : piece}
            style={{ "--at": at } as CSSProperties}
            aria-hidden="true"
          >
            {cutsOf(at, pieces.length).map((one, part) => (
              <span key={part} style={cutLook(one)} />
            ))}
          </span>
        ) : (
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
