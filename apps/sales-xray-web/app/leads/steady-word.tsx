/**
 * A button's word that changes while it works ("Undo" to "Undoing…") in the
 * room of the longer one, so the button keeps its size and pushes nothing. The
 * other word is only room: nobody reads or hears it.
 */
import styles from "./steady-word.module.css";

export function SteadyWord({
  busy,
  rest,
  going,
}: {
  busy: boolean;
  /** What the button says. */
  rest: string;
  /** What it says while it works. */
  going: string;
}) {
  return (
    <span className={styles.word} data-rest={rest} data-busy={going}>
      <span>{busy ? going : rest}</span>
    </span>
  );
}
