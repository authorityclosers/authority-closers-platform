/**
 * The same voice, small: beside a call whose report is being made. Three
 * threads that keep weaving while it is worked on, a tick once it is there,
 * quiet and without colour while it waits.
 */
import styles from "./voice-mark.module.css";

export type VoiceMarkState = "working" | "done" | "rest";

/** A thread from -24 to 48; it repeats every 24, so its loop has no seam. */
function thread(high: number, waves: number) {
  const half = 12 / waves;
  return `M-24 12q${half / 2} ${-2 * high} ${half} 0${`t${half} 0`.repeat(
    72 / half - 1,
  )}`;
}

// Two waves side by side in the first two: one alone passes through the shape of
// a tick, which means something else here.
const THREADS = [thread(8, 2), thread(-6, 2), thread(4.5, 1)] as const;

export function VoiceMark({
  state = "working",
  className,
}: {
  state?: VoiceMarkState;
  className?: string;
}) {
  return (
    <span
      className={[styles.mark, className].filter(Boolean).join(" ")}
      data-state={state}
      aria-hidden="true"
    >
      <svg viewBox="0 0 24 24" fill="none" focusable="false">
        <g className={styles.voice}>
          {THREADS.map((path) => (
            <path key={path} className={styles.thread} d={path} />
          ))}
        </g>
        <path
          className={styles.tick}
          pathLength={1}
          d="M5 12.6l4.6 4.6L19 7.6"
        />
      </svg>
    </span>
  );
}
