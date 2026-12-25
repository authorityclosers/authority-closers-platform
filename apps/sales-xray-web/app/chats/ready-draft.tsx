"use client";

/**
 * The answer that stands ready, in the reply box itself: marked as a suggestion,
 * one tap on Send and it goes as it is. A touch on its words takes them into the
 * box to change; the first letter somebody types instead is theirs, and the
 * suggestion is gone; the cross clears it for them. It shows only over an empty box, so nothing anybody wrote
 * is ever replaced.
 */

import { Sparkles, X } from "lucide-react";

import type { AiReady } from "../leads/ai-replies-client";
import styles from "./ready-draft.module.css";

export function ReadyDraft({
  ready,
  onEdit,
  onOwn,
}: {
  ready: AiReady;
  /** Its words go into the box. */
  onEdit: () => void;
  /** They write their own: an empty box. */
  onOwn: () => void;
}) {
  const what = ready.byAi ? "AI draft" : "Ready answer";
  return (
    <div className={styles.ready}>
      <button
        data-sx-feature="chats_ready_edit"
        type="button"
        className={styles.edit}
        aria-label={`${what}: ${ready.text}. Change it`}
        onClick={onEdit}
      >
        <span className={styles.mark}>
          <Sparkles size={14} strokeWidth={2} aria-hidden="true" />
          {what}
        </span>
        <span className={styles.words}>{ready.text}</span>
      </button>
      <button
        data-sx-feature="chats_ready_own"
        type="button"
        className={styles.own}
        aria-label="Write your own"
        title="Write your own"
        onClick={onOwn}
      >
        <X size={16} strokeWidth={2} aria-hidden="true" />
      </button>
    </div>
  );
}
