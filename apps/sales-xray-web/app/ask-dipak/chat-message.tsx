"use client";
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
    return <p className={css.user}>{message.text}</p>;
  return (
    <article
      className={css.reply}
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
        {message.translated && (
          <span> · Translated · not reviewed by Dipak</span>
        )}
      </p>
      {!complete && !onRevealed && (
        <button
          className={css.revealControl}
          type="button"
          onClick={() => setShown(words.length)}
        >
          Show full reply
        </button>
      )}
      <div className={css.answer}>
        {complete ? message.text : words.slice(0, shown).join("")}
      </div>
      {complete && message.translation_unavailable && (
        <p className={css.hint}>
          Original Hindi/Hinglish lesson. A translation in your selected
          language is not available yet.
        </p>
      )}
      {complete && message.lesson_id && (
        <button
          type="button"
          onClick={() => go({ kind: "lesson", id: message.lesson_id! })}
        >
          See full lesson · optional practice
        </button>
      )}
      {complete && active && (
        <div className={css.suggestions} aria-label="Optional next questions">
          {message.suggestions?.map((suggestion, index) => (
            <button
              key={suggestion.id}
              type="button"
              disabled={busy}
              onClick={() => onSuggestion(suggestion)}
            >
              <span className={css.letter}>{"ABC"[index]}</span>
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
