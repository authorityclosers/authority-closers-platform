import { shortNumber } from "./short-number";
import styles from "./side-count.module.css";

/** How many leads a side has: short on screen ("7.5K"), exact aloud. Its line
 *  is there while the number is read, so nothing moves when it comes. */
export function SideCount({ value }: { value: number | undefined }) {
  return (
    <>
      <small className={styles.count} aria-hidden="true">
        {value === undefined ? "\u00a0" : shortNumber(value)}
      </small>
      {value === undefined ? null : (
        <span className={styles.aloud}>
          {` ${value.toLocaleString("en-IN")} ${value === 1 ? "lead" : "leads"}`}
        </span>
      )}
    </>
  );
}
