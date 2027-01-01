import styles from "./test-mark.module.css";

/** With the name of a test company or a test lead, wherever the name stands:
 *  before the line under it, or `after` the name itself. */
export function TestMark({ after = false }: { after?: boolean }) {
  const mark = (
    <em className={styles.test} data-after={after ? "" : undefined}>
      Test
    </em>
  );
  // A real space between: where the line breaks there, the mark starts the next.
  return after ? <> {mark}</> : mark;
}
