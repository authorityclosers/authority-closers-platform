import { Sparkles } from "lucide-react";

import styles from "./typing-bubble.module.css";

/** Somebody on our side writes: the bubble people know, where the answer will
 *  stand. Never for the customer: WhatsApp doesn't tell. */
export function TypingBubble({ words, ai }: { words: string; ai: boolean }) {
  return (
    <div className={styles.row} role="status">
      <p className={styles.bubble}>
        {ai ? <Sparkles size={15} strokeWidth={2} aria-hidden="true" /> : null}
        <span>{words}</span>
        <span className={styles.keys} aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
      </p>
    </div>
  );
}
