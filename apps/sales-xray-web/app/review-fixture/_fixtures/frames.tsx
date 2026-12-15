"use client";

/**
 * Frames: any moment of a flow, opened by link, full size in the app's own
 * viewport and frozen there (owner, 12 Dec 2026: "just like a normal app
 * screen I should be able to see each single frame ... link-based ... this
 * will help build entire app setups, specially the report generation").
 *
 * A fixture lists its frames once (a screen, a state, or a moment of an
 * animation in milliseconds). Then:
 *
 * - `?frame=<id>` opens that one frame at full size, every animation paused
 *   at its moment, with a small pill to step to the previous or next frame
 *   (or the ← and → keys). `&at=<ms>` scrubs it to another moment,
 *   `&clean=1` hides the pill for a clean screenshot.
 * - `?view=frames` is the sheet: every frame side by side, each one a link
 *   with a link to it at full size.
 *
 * Frames are the design team's storyboard, but real: the same components,
 * the same CSS, picked and pointed at like any page. Local review only.
 */

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";

export type FrameSpec = {
  /** In the link: `?frame=<id>`. Lowercase, dashes. */
  id: string;
  /** What the frame shows, in plain words. */
  label: string;
  /** The moment, in ms from when the frame mounts; settled when left out. */
  at?: number;
  /**
   * Only animations inside what matches this selector are held at `at`;
   * everything else has finished (the screen under a popup, say).
   */
  focus?: string;
  /** Laid out to fill the viewport. */
  render: () => ReactNode;
};

/** Long enough for every entrance animation to have finished. */
export const SETTLED = 2400;

/** Pause every animation in `scope` (or the page) at its frame's moment. */
function freeze(
  scope: Element | Document,
  at: number,
  focus: string | undefined,
) {
  const all =
    scope instanceof Document
      ? scope.getAnimations()
      : scope.getAnimations({ subtree: true });
  for (const each of all) {
    each.pause();
    const target = (each.effect as KeyframeEffect | null)?.target;
    each.currentTime = focus && target && !target.closest(focus) ? SETTLED : at;
  }
}

/** Keep freezing: what mounts later (data, effects) is caught too. */
function useFreeze(
  scope: () => Element | Document | null,
  at: number,
  focus: string | undefined,
) {
  const read = useRef(scope);
  useEffect(() => {
    read.current = scope;
  });
  useLayoutEffect(() => {
    const run = () => {
      const where = read.current();
      if (where) freeze(where, at, focus);
    };
    run();
    const every = window.setInterval(run, 150);
    return () => window.clearInterval(every);
  }, [at, focus]);
}

function hrefFor(id: string): string {
  return `${window.location.pathname}?frame=${encodeURIComponent(id)}`;
}

// One fixed size on every frame, so ‹ and › never move under the thumb.
const PILL: CSSProperties = {
  position: "fixed",
  bottom: "max(10px, env(safe-area-inset-bottom))",
  left: "50%",
  zIndex: 2147483000,
  display: "grid",
  gridTemplateColumns: "40px minmax(0, 1fr) 40px 32px",
  alignItems: "center",
  width: "min(320px, calc(100vw - 20px))",
  height: 44,
  boxSizing: "border-box",
  padding: 4,
  borderRadius: 999,
  background: "color-mix(in oklab, var(--sx-ink) 78%, transparent)",
  backdropFilter: "blur(10px)",
  color: "var(--sx-surface)",
  fontSize: "var(--sx-text-sm)",
  fontWeight: 600,
  transform: "translateX(-50%)",
  boxShadow: "var(--sx-shadow-2)",
};

const STEP: CSSProperties = {
  display: "grid",
  placeItems: "center",
  width: "100%",
  height: 36,
  border: 0,
  background: "none",
  font: "inherit",
  cursor: "pointer",
  borderRadius: 999,
  color: "inherit",
  textDecoration: "none",
};

/** One frame, full size in the viewport, frozen; a pill steps through. */
export function FrameView({
  frames,
  id,
  at,
  clean,
}: {
  frames: readonly FrameSpec[];
  id: string;
  /** `&at=<ms>`: this moment instead of the frame's own. */
  at?: number | null;
  clean?: boolean;
}) {
  const index = Math.max(
    0,
    frames.findIndex((frame) => frame.id === id),
  );
  const frame = frames[index]!;
  const prev = frames[index - 1];
  const next = frames[index + 1];
  const moment = at ?? frame.at ?? SETTLED;
  // The pill folds into a small dot to see what is under it (H toggles).
  const [hidden, setHidden] = useState(false);
  useFreeze(() => document, moment, frame.focus);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const to =
        event.key === "ArrowLeft"
          ? prev
          : event.key === "ArrowRight"
            ? next
            : undefined;
      if (to) window.location.assign(hrefFor(to.id));
      if (event.key === "h" || event.key === "H") setHidden((was) => !was);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [prev, next]);
  return (
    <>
      <div data-frame={frame.id} data-frame-at={moment}>
        {frame.render()}
      </div>
      {clean ? null : hidden ? (
        <button
          data-sx-feature="review_fixtures_frames_show_the_frame_controls"
          type="button"
          aria-label="Show the frame controls"
          onClick={() => setHidden(false)}
          style={{
            ...PILL,
            display: "block",
            left: "auto",
            right: 10,
            width: 18,
            height: 18,
            padding: 0,
            border: 0,
            transform: "none",
            cursor: "pointer",
          }}
        />
      ) : (
        <nav aria-label="Frames" data-frame-pill="" style={PILL}>
          <a
            data-sx-feature="review_frames_previous"
            style={{ ...STEP, opacity: prev ? 1 : 0.35 }}
            href={prev ? hrefFor(prev.id) : undefined}
            aria-label={prev ? `Previous: ${prev.label}` : "No previous frame"}
          >
            ‹
          </a>
          <a
            data-sx-feature="review_fixtures_all_frames"
            href={`${window.location.pathname}?view=frames`}
            style={{
              ...STEP,
              display: "block",
              padding: "0 6px",
              overflow: "hidden",
              lineHeight: "36px",
              textAlign: "center",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
            title="All frames"
          >
            {index + 1}/{frames.length} · {frame.label}
            {at != null ? ` · at ${moment} ms` : ""}
          </a>
          <a
            data-sx-feature="review_frames_next"
            style={{ ...STEP, opacity: next ? 1 : 0.35 }}
            href={next ? hrefFor(next.id) : undefined}
            aria-label={next ? `Next: ${next.label}` : "No next frame"}
          >
            ›
          </a>
          <button
            data-sx-feature="review_fixtures_frames_hide_the_frame_controls"
            type="button"
            aria-label="Hide the frame controls"
            onClick={() => setHidden(true)}
            style={{ ...STEP, opacity: 0.7 }}
          >
            ×
          </button>
        </nav>
      )}
    </>
  );
}

/** A small copy of one frame on the sheet, frozen and pickable; its caption
 *  links to the frame at full size. */
function Thumb({ frame }: { frame: FrameSpec }) {
  const ref = useRef<HTMLDivElement>(null);
  useFreeze(() => ref.current, frame.at ?? SETTLED, frame.focus);
  return (
    <figure
      data-frame={frame.id}
      style={{ margin: 0, display: "grid", gap: 8, justifyItems: "center" }}
    >
      <div
        style={{
          width: 393 * 0.6,
          height: 852 * 0.6,
          overflow: "hidden",
          borderRadius: 22,
          boxShadow: "var(--sx-shadow-2)",
        }}
      >
        {/* A transform makes the copy hold its own fixed layers (popups). */}
        <div
          ref={ref}
          style={{
            width: 393,
            height: 852,
            transform: "scale(0.6)",
            transformOrigin: "0 0",
          }}
        >
          {frame.render()}
        </div>
      </div>
      <figcaption
        style={{
          maxWidth: 393 * 0.6,
          color: "var(--sx-ink-2)",
          fontSize: "var(--sx-text-sm)",
          fontWeight: 600,
          lineHeight: "var(--sx-leading-20)",
          textAlign: "center",
        }}
      >
        <a
          data-sx-feature="review_frames_thumbnail_open"
          href={hrefFor(frame.id)}
          style={{ color: "var(--sx-accent)" }}
        >
          {frame.label}
        </a>
        <br />
        <code style={{ fontWeight: 500 }}>?frame={frame.id}</code>
      </figcaption>
    </figure>
  );
}

/** Every frame of a flow, grouped, each a link to itself at full size. */
export function FrameSheet({
  title,
  groups,
}: {
  title: string;
  groups: readonly { title: string; frames: readonly FrameSpec[] }[];
}) {
  return (
    <div style={{ display: "grid", gap: 32, padding: 24 }}>
      <h1
        style={{ margin: 0, fontSize: "var(--sx-text-2xl)", fontWeight: 750 }}
      >
        {title}
      </h1>
      {groups.map((group) => (
        <section key={group.title} style={{ display: "grid", gap: 12 }}>
          <h2
            style={{
              margin: 0,
              fontSize: "var(--sx-text-xl)",
              fontWeight: 700,
            }}
          >
            {group.title}
          </h2>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 20 }}>
            {group.frames.map((frame) => (
              <Thumb key={frame.id} frame={frame} />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
