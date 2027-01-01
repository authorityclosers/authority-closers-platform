"use client";

/**
 * Over the question box while somebody practises with a buyer: how many answers
 * are still needed, then the way to the score. The server counts again.
 */
import { Drama, Gauge } from "lucide-react";

import type { ChatMessage } from "../chat-state";
import { go } from "../nav";
import styles from "./practice.module.css";
import { times } from "./say";

/** As role_play.py: fewer turns than this say nothing about a talk. */
export const TURNS_NEEDED = 4;

/** Answers given to the buyer so far; null where nobody practises. */
export function answersGiven(messages: readonly ChatMessage[]): number | null {
  let at = messages.length - 1;
  while (at >= 0 && messages[at].role === "user") at -= 1;
  if (at < 0 || !messages[at].practice) return null;
  let given = 0;
  for (; at > 0; at -= 1) {
    const message = messages[at];
    if (message.role === "assistant" && !message.practice) break;
    if (
      message.role === "assistant" &&
      message.source === "ai" &&
      messages[at - 1].role === "user"
    )
      given += 1;
  }
  // The first of them only asked for the buyer.
  return Math.max(0, given - 1);
}

/** On top of a talk with the company's own buyer: it is always practice. */
export function PracticeTop({
  messages,
}: {
  messages: readonly ChatMessage[];
}) {
  const last = messages.findLast(({ role }) => role === "assistant");
  const card = last?.practice ? last.buyer_card : undefined;
  return card ? (
    <p className={styles.top}>
      <Drama size={16} aria-hidden="true" />
      <span>Practice with {card.name}. Not a real buyer.</span>
    </p>
  ) : null;
}

export function ScoreDoor({
  chat,
  messages,
  waiting,
}: {
  chat: string | undefined;
  messages: readonly ChatMessage[];
  waiting: boolean;
}) {
  const given = answersGiven(messages);
  if (!chat || given === null) return null;
  const left = TURNS_NEEDED - given;
  return (
    <div className={styles.door}>
      {left > 0 ? (
        <p>{times(left, "more answer")} for a score</p>
      ) : (
        <button
          data-sx-feature="practice_score_open"
          type="button"
          disabled={waiting}
          onClick={() => go({ kind: "practice", screen: "score", id: chat })}
        >
          <Gauge size={18} aria-hidden="true" />
          How did I do?
        </button>
      )}
    </div>
  );
}
