"use client";

/**
 * The story's own outline: the bar, the street with nobody on it yet, the
 * words' room. It stands from the first moment until the call is here, over
 * the whole screen, so no other page's outline is seen first.
 */
import styles from "./story-opening.module.css";

export function StoryOpening() {
  return (
    <div
      className={styles.opening}
      role="status"
      aria-label="Opening the call"
      data-story-opening=""
    >
      <div className={styles.street} aria-hidden="true">
        <span />
      </div>
      <div className={styles.words} aria-hidden="true">
        <span />
        <span />
        <span />
      </div>
    </div>
  );
}
