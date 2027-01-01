"use client";

/**
 * The founder's own words, whole and unchanged, with one line of them to say.
 * In a chat a tap puts them into the box, to be read and sent there; anywhere
 * else it copies them.
 */

import { Copy, Lock, MessageSquareQuote } from "lucide-react";

import { first } from "../../ask-dipak/brain-who";
import { notify } from "../../notice-center";
import styles from "./say.module.css";

export function copyWords(words: string) {
  void navigator.clipboard.writeText(words).then(
    () =>
      notify({
        id: "say-copied",
        tone: "success",
        title: "Copied",
        timeout: 2000,
      }),
    () => notify({ id: "say-copied", tone: "error", title: "Not copied" }),
  );
}

export type OnWords = (words: string) => void;

export function TakeWords({
  words,
  what,
  onWords,
}: {
  words: string;
  what: string;
  onWords?: OnWords;
}) {
  const label = onWords ? `Use ${what}` : `Copy ${what}`;
  return (
    <button
      type="button"
      className={styles.take}
      aria-label={label}
      title={label}
      data-sx-feature={onWords ? "say_use" : "say_copy"}
      onClick={() => (onWords ?? copyWords)(words)}
    >
      {onWords ? (
        <MessageSquareQuote size={20} aria-hidden="true" />
      ) : (
        <Copy size={20} aria-hidden="true" />
      )}
    </button>
  );
}

export function FounderWords({
  answer,
  line,
  by,
  on,
  onlyYou = false,
  onWords,
}: {
  answer: string;
  line?: string | null;
  by: string | null;
  /** The day it got its yes. */
  on?: string;
  onlyYou?: boolean;
  onWords?: OnWords;
}) {
  return (
    <div className={styles.founder}>
      <div className={styles.words}>
        <p>{answer}</p>
        <TakeWords words={answer} what="the answer" onWords={onWords} />
      </div>
      {line ? (
        <div className={styles.line}>
          <p>{line}</p>
          <TakeWords words={line} what="this line" onWords={onWords} />
        </div>
      ) : null}
      <small>
        {onlyYou ? <Lock size={14} aria-hidden="true" /> : null}
        {[
          by ? first(by) : "Your founder",
          on
            ? new Date(on).toLocaleDateString("en-IN", {
                day: "numeric",
                month: "short",
              })
            : null,
          onlyYou ? "only for you" : null,
        ]
          .filter(Boolean)
          .join(" · ")}
      </small>
    </div>
  );
}
