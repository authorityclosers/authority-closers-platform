"use client";

/**
 * A new draft from AI while a changed one stands in the box: it is read above the
 * box and takes its place only with a tap, so the same answer never stands there
 * twice (ai-words.ts).
 */

import { Sparkles, X } from "lucide-react";
import { useRef } from "react";

import styles from "./ready-draft.module.css";
import { markMore, useMore } from "./use-more";

export function OtherDraft({
  words,
  onUse,
  onDrop,
}: {
  words: string;
  onUse: () => void;
  onDrop: () => void;
}) {
  const scrolls = useRef<HTMLParagraphElement>(null);
  useMore(scrolls, words);
  return (
    <div className={styles.ready} data-other="" data-edge="">
      <div className={styles.other}>
        <span className={styles.mark} role="status">
          <Sparkles size={14} strokeWidth={2} aria-hidden="true" />
          New AI draft
        </span>
        <p
          ref={scrolls}
          className={styles.words}
          tabIndex={0}
          onScroll={(event) => markMore(event.currentTarget)}
        >
          {words}
        </p>
        <button
          data-sx-feature="chats_other_draft_use"
          type="button"
          className={styles.use}
          onClick={onUse}
        >
          Use this instead
        </button>
      </div>
      <button
        data-sx-feature="chats_other_draft_drop"
        type="button"
        className={styles.own}
        aria-label="Keep my words"
        title="Keep my words"
        onClick={onDrop}
      >
        <X size={16} strokeWidth={2} aria-hidden="true" />
      </button>
    </div>
  );
}
