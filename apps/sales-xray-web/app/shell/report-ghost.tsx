"use client";

import { useLayoutEffect, useRef, useState } from "react";

import css from "./report-ghost.module.css";

/** One pass of the light across the outline, its rest included. */
const SWEEP_MS = 1800;
/** Outlines this close together belong to one opening. */
const SAME_OPENING_MS = 1000;

/* One opening is drawn by a few screens in turn (the frame's, the route's,
   the page's): they share its clock, so the light never starts over and the
   quiet line counts from the tap, not from the last screen's start. */
const opening = { since: 0, seen: -Infinity, showing: 0 };

function openFor(now = performance.now()) {
  const goesOn = opening.showing > 0 || now - opening.seen < SAME_OPENING_MS;
  return goesOn ? now - opening.since : 0;
}

/**
 * A call's report while it opens: the report's own page at the report's own
 * sizes, with the words still to come. The title with its buttons, the length
 * and the lead, Report | Prospect | Coaching, the score and Call Statistics,
 * what went well and what to fix, and the summary. Every screen on the way to
 * a report draws it, so nothing moves when the report takes its place. When
 * opening runs long, one quiet line says so; a quick open never shows it.
 */
export function ReportGhost({
  slowAfterMs = 1600,
}: {
  slowAfterMs?: number;
} = {}) {
  const root = useRef<HTMLDivElement>(null);
  // Already long when this screen takes over: the line is there at once.
  const [kept] = useState(() => openFor() >= slowAfterMs);
  const [slow, setSlow] = useState(kept);
  useLayoutEffect(() => {
    const now = performance.now();
    const already = openFor(now);
    if (!already) opening.since = now;
    opening.showing += 1;
    root.current?.style.setProperty(
      "--sweep-from",
      `${-Math.round(now % SWEEP_MS)}ms`,
    );
    const timer = window.setTimeout(
      () => setSlow(true),
      Math.max(0, slowAfterMs - already),
    );
    return () => {
      window.clearTimeout(timer);
      opening.showing -= 1;
      opening.seen = performance.now();
    };
  }, [slowAfterMs]);
  return (
    <div
      ref={root}
      className={css.ghost}
      data-variant="report"
      data-report-ghost=""
      data-testid="page-skeleton"
    >
      <p className={css.srOnly} role="status" aria-live="polite">
        Opening your saved call
      </p>
      <div className={css.head} aria-hidden="true">
        <div className={css.title}>
          <i />
          <i />
        </div>
        <div className={css.facts}>
          <i />
          <i />
        </div>
        <div className={css.actions}>
          <i />
          <i />
          <i />
        </div>
      </div>
      <div className={css.bar} aria-hidden="true">
        <div className={css.sections}>
          <i />
          <i />
          <i />
        </div>
        <div className={css.modes}>
          <span data-on="">
            <i />
          </span>
          <span>
            <i />
          </span>
          <span>
            <i />
          </span>
        </div>
      </div>
      <div className={`${css.card} ${css.score}`}>
        {slow ? (
          <p
            className={css.slow}
            data-report-slow=""
            data-kept={kept || undefined}
          >
            <span className={css.wave} aria-hidden="true">
              <b />
              <b />
              <b />
              <b />
            </span>
            Opening report
          </p>
        ) : null}
        <div className={css.words} aria-hidden="true">
          <i className={css.label} />
          <i className={css.line} />
          <i className={css.line} />
          <i className={css.verdict} />
        </div>
        <hr className={css.rule} />
        <div className={css.cardHead} aria-hidden="true">
          <i className={css.heading} />
          <i className={css.note} />
        </div>
        <div className={css.tiles} aria-hidden="true">
          {[0, 1, 2].map((key) => (
            <div key={key} className={css.tile}>
              <i className={css.picture} />
              <i className={css.label} />
              <i className={css.figure} />
              <i className={css.measure} />
            </div>
          ))}
        </div>
      </div>
      <div className={css.pair} aria-hidden="true">
        {[0, 1].map((key) => (
          <div key={key} className={`${css.card} ${css.point}`}>
            <i className={css.icon} />
            <i className={css.heading} />
            <i className={css.moment} />
            <div className={css.lines}>
              <i className={css.line} />
              <i className={css.line} />
              <i className={css.line} />
            </div>
          </div>
        ))}
      </div>
      <div className={`${css.card} ${css.summary}`} aria-hidden="true">
        <i className={css.icon} />
        <i className={css.heading} />
        <i className={css.copy} />
        <div className={css.lines}>
          <i className={css.line} />
          <i className={css.line} />
          <i className={css.line} />
        </div>
        <div className={css.next} />
      </div>
      <span className={css.sweep} aria-hidden="true" />
    </div>
  );
}
