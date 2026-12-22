/**
 * The living brain on Home's strip (founders-brain-link.tsx): two halves of
 * thin light on coloured glass, a pulse running through them, the whole of it
 * breathing slowly. One drawing, no reads; it stands still where a person
 * asks for less motion.
 */
import styles from "./brain-mark.module.css";

/** The outline of each half and the folds inside it, on a 48 px square. */
const FOLDS = [
  "M22.4 9.6c-2.7-2.6-7.2-1.9-8.9 1.3-3.4.2-5.7 3.3-5 6.6-2.8 1.6-3.6 5.3-1.8 8-1.3 3 .2 6.4 3.3 7.4.3 3.6 3.6 6 7 5.3 1.7 1.8 4 1.7 5.4.5z",
  "M22.4 17.2c-2.6.2-4.4-1-5-3.2M8.5 17.5c2.2-.8 4.4 0 5.5 1.9M10 32.9c.5-2.4 2.4-3.9 4.8-3.8M22.4 27.4c-3.1-.3-5.2 1.3-5.6 4",
];

export function BrainMark() {
  return (
    <svg
      className={styles.brain}
      viewBox="0 0 48 48"
      fill="none"
      aria-hidden="true"
    >
      {[undefined, "translate(48 0) scale(-1 1)"].map((turn, half) => (
        <g key={half} transform={turn} data-half={half}>
          {FOLDS.map((d, index) => (
            <g key={index}>
              <path className={styles.line} d={d} />
              <path className={styles.pulse} d={d} pathLength="100" />
            </g>
          ))}
        </g>
      ))}
    </svg>
  );
}
