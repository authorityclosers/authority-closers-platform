/**
 * The parts every calls list on a phone is made of: the length dial, a day's
 * bars, a name that slides, a face's letters and tone. Used by Calls
 * (report-library.tsx) and by the calls opened from a number on Home
 * (calls/day-calls.tsx), so the two never look like different apps (owner,
 * 18 Dec 2026).
 */
import {
  useEffect,
  useLayoutEffect,
  useRef,
  type CSSProperties,
  type ReactNode,
} from "react";

import styles from "./report-library.module.css";

/** "22 min", "1 h 15 min": a day's talk time. */
export function talkWords(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return durationWords(seconds);
  const rest = minutes % 60;
  return rest
    ? `${Math.floor(minutes / 60)} h ${rest} min`
    : `${Math.floor(minutes / 60)} h`;
}

/**
 * The right of a day's heading on a phone (owner, live bench, 16 Dec 2026:
 * the "Yesterday" line gets a graphic and a little motion): that day's calls
 * as small bars, oldest to newest, each as tall as the call was long, the
 * longest in full Calls blue; then how many calls and how long in all. The
 * bars rise once, the first time the day scrolls into view.
 */
export function DayStrip({
  rows,
}: {
  rows: readonly { id: string; durationSeconds: number }[];
}) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const strip = ref.current;
    if (!strip || typeof IntersectionObserver === "undefined") {
      if (strip) strip.dataset.seen = "";
      return;
    }
    const watch = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        strip.dataset.seen = "";
        watch.disconnect();
      },
      { threshold: 0.6 },
    );
    watch.observe(strip);
    return () => watch.disconnect();
  }, []);
  const total = rows.reduce((sum, row) => sum + row.durationSeconds, 0);
  const shown = rows.slice(0, 8).reverse();
  const longest = Math.max(1, ...shown.map((row) => row.durationSeconds));
  const top = shown.findIndex((row) => row.durationSeconds === longest);
  return (
    <span ref={ref} className={styles.dayStrip}>
      {shown.length > 1 ? (
        <span className={styles.dayBars} aria-hidden="true">
          {shown.map((row, index) => (
            <i
              key={row.id}
              data-top={index === top || undefined}
              style={
                {
                  "--bar": Math.max(
                    0.22,
                    Math.sqrt(row.durationSeconds / longest),
                  ).toFixed(2),
                  "--i": index,
                } as CSSProperties
              }
            />
          ))}
        </span>
      ) : null}
      <span className={styles.dayWords}>
        {rows.length} {rows.length === 1 ? "call" : "calls"}
        {total > 0 ? ` · ${talkWords(total)}` : null}
      </span>
    </span>
  );
}

/** Text that keeps one line on a phone: when it is longer than its room it
 * slides to its end and back on a loop (owner, 15 Dec 2026), so a long name
 * never breaks onto a second line. Where it wraps (wider screens, reduced
 * motion) nothing overflows and it stays still. */
export function SlideText({ children }: { children: ReactNode }) {
  const outer = useRef<HTMLSpanElement>(null);
  const inner = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const box = outer.current;
    const text = inner.current;
    if (!box || !text || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const over = Math.ceil(text.scrollWidth - box.clientWidth);
      if (over > 2) {
        box.dataset.sliding = "";
        box.style.setProperty("--slide-by", `${-over - 4}px`);
        box.style.setProperty(
          "--slide-time",
          `${Math.min(9, 3 + over / 18).toFixed(1)}s`,
        );
      } else {
        delete box.dataset.sliding;
      }
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(box);
    return () => watch.disconnect();
  }, [children]);
  return (
    <span ref={outer} className={styles.slide}>
      <span ref={inner}>{children}</span>
    </span>
  );
}

/** "Priya" for Priya Deshmukh: the first word of a name. */
export function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] || name;
}

/** "AS" for Ashwini Salunkhe; null when no lead names the call. */
export function initials(name: string | null): string | null {
  const words = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  const letters =
    words.length > 1 ? [words[0], words[words.length - 1]] : words;
  return letters
    .map((word) => Array.from(word)[0] ?? "")
    .join("")
    .toLocaleUpperCase();
}

const AVATAR_TONES = ["good", "info", "action", "calls", "problem"] as const;

export function avatarTone(name: string): string {
  let sum = 0;
  for (const char of name) sum = (sum + (char.codePointAt(0) ?? 0)) % 9973;
  return AVATAR_TONES[sum % AVATAR_TONES.length];
}

/**
 * How much of a call's length dial is drawn (owner, live bench, 16 Dec 2026:
 * on a 60-minute clock a normal 3 to 5 minute call was a sliver that read as
 * a spinner). Half an hour or more fills the ring; shorter calls grow on a
 * square-root curve, so 3 min is about a third and 10 min more than half.
 */
export function dialShare(seconds: number): number {
  return Math.min(1, Math.sqrt(Math.max(0, seconds) / 1800));
}

/** A call's length as a 44 px dial: minutes inside (hours from an hour on),
 *  the arc drawn by dialShare. */
export function CallLengthDial({ seconds }: { seconds: number }) {
  const minutes = Math.max(0, Math.round(seconds / 60));
  const share = dialShare(seconds);
  const words =
    minutes >= 60
      ? `${Math.floor(minutes / 60)}h`
      : seconds > 0 && seconds < 60
        ? `${Math.round(seconds)}s`
        : `${minutes}m`;
  const ring = 2 * Math.PI * 17;
  return (
    <span className={styles.lengthDial} aria-hidden="true">
      <svg viewBox="0 0 44 44" width="44" height="44">
        <circle cx="22" cy="22" r="17" className={styles.dialTrack} />
        <circle
          cx="22"
          cy="22"
          r="17"
          className={styles.dialArc}
          strokeDasharray={ring}
          style={
            {
              "--dial-off": `${ring * (1 - Math.max(share, 0.04))}`,
            } as CSSProperties
          }
        />
      </svg>
      <b>{words}</b>
    </span>
  );
}

/** "21 min", "45 sec" (section 16 F). */
export function durationWords(seconds: number): string {
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))} sec`;
  return `${Math.round(seconds / 60)} min`;
}
