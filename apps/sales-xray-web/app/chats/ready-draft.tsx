"use client";

/**
 * The answer that stands ready, in the reply box itself: marked as a suggestion,
 * one tap on Send and it goes as it is. A touch on its words takes them into the
 * box to change; the first letter somebody types instead is theirs, and the
 * suggestion is gone; the cross clears it for them. It shows only over an empty box, so nothing anybody wrote
 * is ever replaced. A thing of the shelf and answers to tap that go along stand
 * under the words; a touch then opens the whole message as they will get it.
 */

import { Sparkles, X } from "lucide-react";
import { useRef } from "react";

import type { AiOffer } from "../leads/ai-replies-client";
import { ThingIcon } from "./message-look";
import styles from "./ready-draft.module.css";
import things from "./things.module.css";
import { markMore, useMore } from "./use-more";

export function ReadyDraft({
  ready,
  wrong = null,
  onEdit,
  onOwn,
}: {
  ready: AiOffer;
  /** Why it can't go like this: said here, before anybody taps Send. */
  wrong?: string | null;
  /** Its words go into the box. */
  onEdit: () => void;
  /** They write their own: an empty box. */
  onOwn: () => void;
}) {
  // What scrolls: the whole answer, or its words over what goes along.
  const scrolls = useRef<HTMLElement>(null);
  useMore(scrolls, ready.text);
  const what = ready.byAi ? "AI draft" : "Ready answer";
  const { thing, buttons = [] } = ready;
  const whole = [
    ready.text,
    thing ? `with ${thing.name}` : "",
    buttons.length
      ? `buttons ${buttons.map((one) => one.title).join(", ")}`
      : "",
    wrong ?? "",
  ]
    .filter(Boolean)
    .join(", ");
  const along = Boolean(thing || buttons.length);
  return (
    <div className={styles.ready} data-edge="">
      <button
        ref={(node) => {
          if (!along) scrolls.current = node;
        }}
        data-sx-feature="chats_ready_edit"
        type="button"
        className={styles.edit}
        data-along={along ? "" : undefined}
        onScrollCapture={(event) => markMore(event.target as HTMLElement)}
        aria-label={`${what}: ${whole}. Change it`}
        onClick={onEdit}
      >
        <span className={styles.mark}>
          <Sparkles size={14} strokeWidth={2} aria-hidden="true" />
          {what}
        </span>
        {ready.text ? (
          <span
            className={styles.words}
            ref={(node) => {
              if (along) scrolls.current = node;
            }}
          >
            {ready.text}
          </span>
        ) : null}
        {thing || buttons.length ? (
          <span className={things.along}>
            {thing ? (
              <span>
                <ThingIcon thing={thing} size={16} />
                {thing.name}
              </span>
            ) : null}
            {buttons.map((one) => (
              <span key={one.title} data-button="">
                {one.title}
              </span>
            ))}
          </span>
        ) : null}
        {wrong ? (
          <span className={styles.wrong} role="status">
            {wrong}
          </span>
        ) : null}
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
