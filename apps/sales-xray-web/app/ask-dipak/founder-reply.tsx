"use client";

/**
 * One reply where the founder has answered: the question he was asked in
 * small, his own words large, and under them Dipak's tip in two sentences with
 * the way to the lesson. "More from Dipak" asks for the longer guidance; it is
 * never sent by itself. What to ask next closes the reply, as in every other.
 */

import { ArrowUpRight, BookOpen, Check, Copy, Sparkles } from "lucide-react";
import { useEffect, useState, type CSSProperties } from "react";

import type { ChatMessage, Suggestion } from "./chat-state";
import { go } from "./nav";
import { useTyped } from "./use-typed";
import css from "./chat.module.css";
import { plainAnswer } from "./answer-blocks";
import styles from "./founder-reply.module.css";

const COPY = {
  en: {
    from: "Your founder",
    tip: "Dipak’s tip",
    lesson: "See the lesson",
    more: "More from Dipak",
  },
  hi: {
    from: "आपके संस्थापक",
    tip: "दीपक की सलाह",
    lesson: "पाठ देखें",
    more: "दीपक से और जानें",
  },
  mr: {
    from: "तुमचे संस्थापक",
    tip: "दीपक यांचा सल्ला",
    lesson: "धडा पाहा",
    more: "दीपक यांच्याकडून आणखी",
  },
  hinglish: {
    from: "Aapke founder",
    tip: "Dipak ki tip",
    lesson: "Lesson dekhein",
    more: "Dipak se aur",
  },
} as const;

export function FounderReply({
  message,
  tip,
  active,
  reveal,
  busy,
  onSuggestion,
  onRevealed,
  onMore,
}: {
  message: ChatMessage;
  /** Dipak's part of the same reply; none where no lesson fits. */
  tip?: ChatMessage;
  active: boolean;
  reveal: boolean;
  busy: boolean;
  onSuggestion: (suggestion: Suggestion) => void;
  onRevealed: () => void;
  onMore: (text: string) => void;
}) {
  const copy = COPY[message.language ?? "en"];
  const { text, complete, finish } = useTyped(message.text, reveal, onRevealed);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const lesson = tip?.lesson_id;
  return (
    <article
      className={`${css.reply} ${styles.reply}`}
      data-latest={active || undefined}
      aria-label="Ask Dipak reply"
      lang={message.language === "hinglish" ? "hi-Latn" : message.language}
    >
      <div className={styles.founder}>
        <p className={styles.from}>{copy.from}</p>
        {message.founder_question ? (
          <p className={styles.asked} lang="en">
            {message.founder_question}
          </p>
        ) : null}
        <div className={styles.words}>
          {!complete && (
            <span className={styles.measure} aria-hidden="true">
              {message.text}
            </span>
          )}
          <span className={styles.typed}>{text}</span>
        </div>
        {!complete ? (
          <button
            data-sx-feature="askdipak_chat_message_show_full_reply"
            type="button"
            className={styles.copy}
            onClick={finish}
          >
            Show full reply
          </button>
        ) : (
          <button
            data-sx-feature="askdipak_chat_message_copied"
            type="button"
            className={styles.copy}
            aria-label={copied ? "Copied reply" : "Copy reply"}
            onClick={() => {
              void navigator.clipboard
                ?.writeText(message.text)
                .then(() => setCopied(true))
                .catch(() => setCopied(false));
            }}
          >
            {copied ? (
              <Check size={16} aria-hidden="true" />
            ) : (
              <Copy size={16} aria-hidden="true" />
            )}
            {copied ? "Copied" : "Copy"}
          </button>
        )}
      </div>
      {complete && (tip?.text || lesson || active) ? (
        <div className={styles.tip}>
          {tip?.text && !tip.way_only ? (
            <>
              <p className={styles.tipHead}>{copy.tip}</p>
              <p className={styles.tipWords}>{plainAnswer(tip.text)}</p>
              {tip.translated ? (
                <p className={styles.note}>
                  Translated · not reviewed by Dipak
                </p>
              ) : null}
            </>
          ) : null}
          <div className={styles.ways}>
            {lesson ? (
              <button
                data-sx-feature="askdipak_chat_message_lesson_open"
                type="button"
                onClick={() => go({ kind: "lesson", id: lesson })}
              >
                <BookOpen size={16} aria-hidden="true" />
                {copy.lesson}
              </button>
            ) : null}
            {active ? (
              <button
                data-sx-feature="askdipak_chat_message_more_from_dipak"
                type="button"
                disabled={busy}
                onClick={() => onMore(copy.more)}
              >
                <Sparkles size={16} aria-hidden="true" />
                {copy.more}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
      {complete && active && tip?.suggestions?.length ? (
        <div className={css.suggestions} aria-label="Optional next questions">
          {tip.suggestions.map((suggestion, index) => (
            <button
              data-sx-feature="askdipak_chat_message_suggestion"
              key={suggestion.id}
              type="button"
              disabled={busy}
              style={{ "--i": index } as CSSProperties}
              onClick={() => onSuggestion(suggestion)}
            >
              <span className={css.nextGlyph}>
                <ArrowUpRight size={15} aria-hidden="true" />
              </span>
              <span>{suggestion.text}</span>
            </button>
          ))}
        </div>
      ) : null}
    </article>
  );
}
