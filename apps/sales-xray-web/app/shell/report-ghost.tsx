"use client";

import { useEffect, useState, type ReactNode } from "react";

import css from "./report-ghost.module.css";

/**
 * A call's report while it opens, shaped like the report it becomes (UX
 * review, 16 Dec 2026: a generic "Call summary" outline came first, then the
 * report, then its cards): the title with its two round buttons, the time and
 * lead chips, Report | Prospect | Coaching, Call Statistics' three tiles and
 * the two cards under them. One soft light sweeps across every ghost at once.
 * The route's loading screen and the page's own opening state both draw it,
 * so nothing swaps on the way in. When opening runs long, one quiet line says
 * so; a quick open never shows it.
 */
export function ReportGhost({
  children,
  slowAfterMs = 1200,
}: {
  /** Real content that arrived early (the verified summary), in place. */
  children?: ReactNode;
  slowAfterMs?: number;
}) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setSlow(true), slowAfterMs);
    return () => window.clearTimeout(timer);
  }, [slowAfterMs]);
  return (
    <div
      className={css.ghost}
      data-variant="report"
      data-report-ghost=""
      data-testid="page-skeleton"
    >
      <p className={css.srOnly} role="status" aria-live="polite">
        Opening your saved call
      </p>
      <div className={css.head} aria-hidden="true">
        <i className={css.title} />
        <i className={css.pen} />
        <span className={css.push} />
        <i className={css.square} />
        <i className={css.round} />
      </div>
      <div className={css.chips} aria-hidden="true">
        <i />
        <i />
      </div>
      <div className={css.modes} aria-hidden="true">
        <i data-on="" />
        <i />
        <i />
      </div>
      {slow ? (
        <p className={css.slow} data-report-slow="">
          <span className={css.wave} aria-hidden="true">
            <i />
            <i />
            <i />
            <i />
          </span>
          Opening report…
        </p>
      ) : null}
      <div className={css.card} aria-hidden="true">
        <i className={css.heading} />
        <div className={css.tiles}>
          <i />
          <i />
          <i />
        </div>
      </div>
      {children}
      {[0, 1].map((key) => (
        <div key={key} className={`${css.card} ${css.row}`} aria-hidden="true">
          <i className={css.icon} />
          <div className={css.lines}>
            <i />
            <i />
            <i />
          </div>
        </div>
      ))}
    </div>
  );
}
