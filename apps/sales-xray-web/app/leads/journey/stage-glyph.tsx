/**
 * Sales X-Ray's own stage icons (owner, live bench, 11 Dec 2026: "no dots,
 * proper SVGs, invent our own icons"). One drawn mark per stage meaning, on a
 * 16 px grid with round 1.8 px strokes, in the stage's colour on a soft tile
 * of the same colour, wherever a stage is shown.
 */

import type { CSSProperties, ReactNode } from "react";
import type { Kind } from "./journey-client";
import { stageTone } from "./stage-look";

export type StageMark =
  | "new"
  | "not_connected"
  | "follow_up"
  | "interested"
  | "meeting"
  | "met"
  | "won"
  | "lost"
  | "junk";

/** Which mark a stage takes: its meaning, a meeting by its milestone. */
export function stageMark(kind?: Kind, milestone?: string): StageMark {
  if (kind === "interested" && milestone === "appointment_booked")
    return "meeting";
  if (kind === "interested" && milestone === "appointment_done") return "met";
  return kind ?? "follow_up";
}

const DRAWN: Record<StageMark, ReactNode> = {
  // A spark: just arrived.
  new: (
    <path
      d="M8 2.2 9.5 6.5 13.8 8 9.5 9.5 8 13.8 6.5 9.5 2.2 8 6.5 6.5Z"
      fill="currentColor"
      stroke="none"
    />
  ),
  // A ring that never closes: rang, no one picked up.
  not_connected: (
    <>
      <path d="M11.9 4.6A5.2 5.2 0 1 0 13.2 8" />
      <circle cx="13.2" cy="4.4" r="1.1" fill="currentColor" stroke="none" />
    </>
  ),
  // A loop with its arrow: coming back to it.
  follow_up: (
    <>
      <path d="M12.8 8a4.8 4.8 0 1 1-1.6-3.6" />
      <path d="M11.6 2.2v2.6H9" />
    </>
  ),
  // A flame: warm.
  interested: (
    <path d="M8 14c2.6 0 4.2-1.7 4.2-4 0-2.7-2.3-3.8-2.8-6.4-1.7 1-2.5 2.6-2.3 4.1C6.3 7.3 5.9 6.6 5.9 5.7 4.7 6.8 3.8 8.3 3.8 10c0 2.3 1.6 4 4.2 4Z" />
  ),
  // A calendar page with the day marked: a meeting is set.
  meeting: (
    <>
      <rect x="2.6" y="3.4" width="10.8" height="10" rx="2.4" />
      <path d="M2.6 6.8h10.8M5.6 2v2.4M10.4 2v2.4" />
      <circle cx="8" cy="10.2" r="1.3" fill="currentColor" stroke="none" />
    </>
  ),
  // The page ticked: the meeting happened.
  met: (
    <>
      <rect x="2.6" y="3.4" width="10.8" height="10" rx="2.4" />
      <path d="M2.6 6.8h10.8M5.6 2v2.4M10.4 2v2.4M5.9 10.1l1.5 1.5 2.8-2.9" />
    </>
  ),
  // A crown: closed and paid.
  won: (
    <path
      d="M2.8 5.2 5.6 7.6 8 3.4l2.4 4.2 2.8-2.4-1 7.2H3.8Z"
      fill="currentColor"
      strokeWidth="1.2"
    />
  ),
  // A closed door: lost.
  lost: (
    <>
      <circle cx="8" cy="8" r="5.6" />
      <path d="M5.9 5.9 10.1 10.1M10.1 5.9 5.9 10.1" />
    </>
  ),
  // Swept aside: junk.
  junk: (
    <>
      <path d="M3.6 5h8.8M6.4 5V3.4h3.2V5" />
      <path d="M4.8 5l.7 8h5l.7-8" />
    </>
  ),
};

/** A stage's own icon: its mark in the stage colour on a soft tile. */
export function StageGlyph({
  kind,
  milestone,
  color,
  size = 20,
  className,
}: {
  kind?: Kind;
  milestone?: string;
  /** A stage's own colour as CSS; else its meaning's. */
  color?: string;
  size?: number;
  className?: string;
}) {
  const mark = stageMark(kind, milestone);
  const tone = color ?? stageTone({ kind, milestone });
  return (
    <span
      className={className}
      data-stage-mark={mark}
      aria-hidden="true"
      style={
        {
          display: "inline-grid",
          flex: "none",
          placeItems: "center",
          width: size,
          height: size,
          borderRadius: Math.round(size * 0.32),
          background: `color-mix(in oklab, ${tone} 16%, transparent)`,
          color: tone,
        } as CSSProperties
      }
    >
      <svg
        width={Math.round(size * 0.7)}
        height={Math.round(size * 0.7)}
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {DRAWN[mark]}
      </svg>
    </span>
  );
}
