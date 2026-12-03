"use client";
import { Copy, Check, ArrowUpRight } from "lucide-react";
import { useEffect, useState } from "react";
import { go } from "./nav";
import type { ChatMessage as Message, Suggestion } from "./chat-state";
import css from "./chat.module.css";

const WORDS_PER_FRAME = 8;
export function ChatMessage({
  message,
  active,
  reveal,
  busy,
  onSuggestion,
  onOther,
  onRevealed,
}: {
  message: Message;
  active: boolean;
  reveal: boolean;
  busy: boolean;
  onSuggestion: (suggestion: Suggestion) => void;
  onOther: () => void;
  onRevealed?: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const words = message.text.match(/\S+\s*/g) ?? [];
  const [shown, setShown] = useState(() =>
    reveal ? Math.min(WORDS_PER_FRAME, words.length) : words.length,
  );
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const media = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(media?.matches ?? false);
    update();
    media?.addEventListener("change", update);
    return () => media?.removeEventListener("change", update);
  }, []);
  const complete = !reveal || reduced || shown >= words.length;
  useEffect(() => {
    if (complete) return;
    const timer = window.setInterval(
      () => setShown((n) => Math.min(n + WORDS_PER_FRAME, words.length)),
      32,
    );
    return () => clearInterval(timer);
  }, [complete, words.length]);
  useEffect(() => {
    if (complete && reveal) onRevealed?.();
  }, [complete, reveal, onRevealed]);
  if (message.role === "user")
    return (
      <p
        data-chat-user=""
        className={css.user}
        lang={message.language === "hinglish" ? "hi-Latn" : message.language}
      >
        {message.text}
      </p>
    );
  return (
    <article
      className={css.reply}
      data-latest={active || undefined}
      aria-label="Ask Dipak reply"
      lang={message.language === "hinglish" ? "hi-Latn" : message.language}
    >
      <p className={css.source}>
        {message.source === "ai"
          ? (message.label ??
            "AI guidance based on Dipak's material, not reviewed by Dipak")
          : message.source === "diagnosis"
            ? "Understand your situation · ₹0 stored guidance"
            : `${message.source === "fallback" ? "Related approved lesson" : "Approved lesson"} · ${message.lesson_id ?? ""} · ₹0 stored answer`}
      </p>
      <div className={css.answer}>
        {!complete && (
          <div className={css.answerMeasure} aria-hidden="true">
            <AnswerText message={message} text={message.text} />
          </div>
        )}
        <div className={css.answerText}>
          <AnswerText
            message={message}
            text={complete ? message.text : words.slice(0, shown).join("")}
          />
          {!complete && <span className={css.cursor} aria-hidden="true" />}
        </div>
      </div>
      {!complete && (
        <button
          className={css.revealControl}
          type="button"
          onClick={() => {
            setShown(words.length);
            onRevealed?.();
          }}
        >
          Show full reply
        </button>
      )}
      {complete && message.translated && (
        <p className={css.translation}>Translated · not reviewed by Dipak</p>
      )}
      {complete && message.translation_unavailable && (
        <p className={css.hint}>
          Original Hindi/Hinglish lesson. A translation in your selected
          language is not available yet.
        </p>
      )}
      {complete && message.lesson_id && (
        <div className={css.replyActions}>
          <button
            type="button"
            aria-label={copied ? "Copied reply" : "Copy reply"}
            onClick={() => {
              void navigator.clipboard
                ?.writeText(message.text)
                .then(() => setCopied(true))
                .catch(() => setCopied(false));
            }}
          >
            {copied ? (
              <Check size={18} aria-hidden="true" />
            ) : (
              <Copy size={18} aria-hidden="true" />
            )}
          </button>
          <button
            type="button"
            onClick={() => go({ kind: "lesson", id: message.lesson_id! })}
          >
            See full lesson · optional practice
          </button>
        </div>
      )}
      {complete && active && (
        <div
          className={css.suggestions}
          data-diagnosis={message.source === "diagnosis" || undefined}
          aria-label="Optional next questions"
        >
          {message.suggestions?.map((suggestion, index) => (
            <button
              key={suggestion.id}
              type="button"
              disabled={busy}
              onClick={() => onSuggestion(suggestion)}
            >
              <span
                className={
                  message.source === "diagnosis" ? css.letter : css.nextGlyph
                }
              >
                {message.source === "diagnosis" ? (
                  "ABC"[index]
                ) : (
                  <ArrowUpRight size={18} aria-hidden="true" />
                )}
              </span>
              <span>{suggestion.text}</span>
            </button>
          ))}
          {message.other && (
            <button type="button" disabled={busy} onClick={onOther}>
              {message.other}
            </button>
          )}
        </div>
      )}
    </article>
  );
}

/** Presentation only: split the server's known label; never rewrite lesson wording. */
function AnswerText({ message, text }: { message: Message; text: string }) {
  const labels = {
    en: ["Quick answer", "Better thinking"],
    hi: ["जल्दी जवाब", "बेहतर सोच"],
    mr: ["थोडक्यात उत्तर", "अधिक उपयोगी विचार"],
    hinglish: ["Quick answer", "Better soch"],
  };
  const [quick, better] = labels[message.language ?? "en"];
  const parts = text.split(`\n\n${better}: `);
  return (
    <>
      {message.lesson_id && <span className={css.overline}>{quick}</span>}
      <span>{parts[0]}</span>
      {parts.length > 1 && (
        <blockquote className={css.better}>
          <span className={css.overline}>{better}</span>
          <span>{parts.slice(1).join(`\n\n${better}: `)}</span>
        </blockquote>
      )}
    </>
  );
}
