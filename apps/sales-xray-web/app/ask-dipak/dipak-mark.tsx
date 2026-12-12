"use client";

import { useId } from "react";
import css from "./chat.module.css";

/**
 * The Ask Dipak "Speech D" mark (brand kit, 01 Logos/Ask Dipak/mark.svg,
 * final), drawn inline from the kit's own geometry so its parts can move: the
 * bubble pops in, the "?" draws, the dot lands (owner, 12 Dec 2026: "Ask
 * Dipak branding ... redesign it and animate nicely"). Mint on dark, as the
 * kit's dark files are.
 */
const BUBBLE =
  "M76,40 H124 A72,72 0 0 1 124,184 H105 Q97,184 90.2,188.2 L58.8,207.8 Q52,212 52,204 L52,64 A24,24 0 0 1 76,40 Z";

export function AskDipakMark({
  size = 56,
  animated = false,
}: {
  size?: number;
  animated?: boolean;
}) {
  const id = useId().replace(/:/g, "");
  return (
    <svg
      className={css.dipakMark}
      data-animated={animated || undefined}
      width={size}
      height={size}
      viewBox="40 30 168 190"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient
          id={`${id}-g`}
          x1="52"
          y1="40"
          x2="196"
          y2="212"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0" stopColor="#2B8565" />
          <stop offset="1" stopColor="#007A58" />
        </linearGradient>
        <linearGradient
          id={`${id}-s`}
          x1="0"
          y1="40"
          x2="0"
          y2="120"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0" stopColor="#fff" stopOpacity=".16" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
      </defs>
      <clipPath id={`${id}-c`}>
        <path d={BUBBLE} />
      </clipPath>
      <g className={css.dipakBubble} clipPath={`url(#${id}-c)`}>
        <rect x="40" y="30" width="170" height="190" fill={`url(#${id}-g)`} />
        <rect x="40" y="30" width="170" height="90" fill={`url(#${id}-s)`} />
      </g>
      <path
        className={css.dipakHook}
        d="M93.4,94.5 A26,26 0 1 1 138.9,106.7 C132.5,114.4 119,112 119,124"
        fill="none"
        stroke="var(--sx-mark-ink, #fff)"
        strokeWidth="22"
        strokeLinecap="round"
        pathLength={1}
      />
      <circle
        className={css.dipakDot}
        cx="119"
        cy="158"
        r="12.5"
        fill="var(--sx-mark-ink, #fff)"
      />
    </svg>
  );
}
