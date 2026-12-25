"use client";

/**
 * An answer from AI that somebody changed stays in the box when they write again:
 * this says whose message it was written for, and one tap clears it, so that the
 * answer to the new one can stand there (ai-words.ts).
 */

import styles from "./composer.module.css";

export function EarlierWords({ onClear }: { onClear: () => void }) {
  return (
    <div className={styles.earlier}>
      <span role="status">Written for their earlier message</span>
      <button
        data-sx-feature="chats_composer_clear"
        type="button"
        onClick={onClear}
      >
        Clear
      </button>
    </div>
  );
}
