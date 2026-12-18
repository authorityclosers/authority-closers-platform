"use client";
import {
  Copy,
  Check,
  ArrowUpRight,
  BookOpen,
  Pencil,
  UserRound,
} from "lucide-react";
import { useEffect, useState, type CSSProperties } from "react";
import type { ChatMessage as Message, Suggestion } from "./chat-state";
import type { Growth } from "./coaching-client";
import { ReplyActions } from "./reply-actions";
import { AnswerMarkdown } from "./answer-markdown";
import { go } from "./nav";
import css from "./chat.module.css";

// ChatGPT-like pace: a few words at a time, the newest fading in (owner,
// 12 Dec 2026: "feel how interactive UI works").
// Answers type out at a pace a person can read along with (owner, 13 Dec
// 2026: the old 2 words every 36 ms read as a flash, not as typing): one word
// at a time, a beat after a comma and a longer one after a sentence ends.
const WORDS_PER_FRAME = 1;
const WORD_MS = 62;
const COMMA_MS = 140;
const SENTENCE_MS = 300;
const wordDelay = (word: string | undefined) =>
  !word
    ? WORD_MS
    : /[.!?।…]["'”’)]*\s*$/.test(word)
      ? SENTENCE_MS
      : /[,;:—–]\s*$/.test(word)
        ? COMMA_MS
        : WORD_MS;
const COPY = {
  en: {
    lesson: "Dipak's lesson",
    founder: "Founder's answer",
    diagnosis: "Understand your situation",
    hint: "No right or wrong answer. Pick the closest.",
  },
  hi: {
    lesson: "दीपक का पाठ",
    founder: "संस्थापक का जवाब",
    diagnosis: "आपकी स्थिति समझें",
    hint: "कोई सही या ग़लत जवाब नहीं। जो सबसे क़रीब लगे, वही चुनिए।",
  },
  mr: {
    lesson: "दीपक यांचा धडा",
    founder: "संस्थापकांचे उत्तर",
    diagnosis: "तुमची परिस्थिती समजून घेऊया",
    hint: "कोणतेही उत्तर बरोबर किंवा चूक नाही. सर्वात जवळचा पर्याय निवडा.",
  },
  hinglish: {
    lesson: "Dipak ka lesson",
    founder: "Founder ka jawab",
    diagnosis: "Aapki situation samjhein",
    hint: "Koi sahi ya galat jawab nahi. Jo sabse kareeb lage, woh chuniye.",
  },
};
export function ChatMessage({
  message,
  mode = "mentor",
  active,
  reveal,
  busy,
  onSuggestion,
  onOther,
  onRevealed,
  onAsk,
  onEnd,
  onSave,
  activeLessons,
  onGrowthChange,
}: {
  message: Message;
  mode?: "chat" | "mentor";
  active: boolean;
  reveal: boolean;
  busy: boolean;
  onSuggestion: (suggestion: Suggestion) => void;
  onOther: () => void;
  onRevealed?: () => void;
  onAsk?: (text: string) => void;
  onEnd?: () => void;
  onSave?: (saved: boolean) => Promise<void>;
  activeLessons?: readonly string[];
  onGrowthChange?: (growth: Growth) => void;
}) {
  const copy = COPY[message.language ?? "en"];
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
  const nextDelay = wordDelay(words[shown - 1]);
  useEffect(() => {
    if (complete) return;
    const timer = window.setTimeout(
      () => setShown((n) => Math.min(n + WORDS_PER_FRAME, words.length)),
      nextDelay,
    );
    return () => clearTimeout(timer);
  }, [complete, shown, nextDelay, words.length]);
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
      data-mode={mode}
      data-latest={active || undefined}
      aria-label="Ask Dipak reply"
      lang={message.language === "hinglish" ? "hi-Latn" : message.language}
    >
      <div className={css.replyHead}>
        <p className={css.source}>
          {message.source === "ai" ? (
            (message.label ?? "Dipak (AI) · Sample guidance")
          ) : message.source === "founder" ? (
            <>
              <UserRound size={16} aria-hidden="true" />
              <span>{copy.founder}</span>
            </>
          ) : message.source === "diagnosis" ? (
            copy.diagnosis
          ) : (
            <>
              <BookOpen size={16} aria-hidden="true" />
              <span>
                {copy.lesson} · {message.lesson_id ?? ""}
              </span>
            </>
          )}
        </p>
        {/* Dipak teaches in Hindi; an English lesson is a translation he has
            not reviewed, and the reply says so, up here beside the source,
            not between the answer and its actions (owner, 12 Dec 2026: "Why
            is this here?"). */}
        {message.translated && message.source !== "ai" && (
          <span className={css.translation}>
            Translated · not reviewed by Dipak
          </span>
        )}
      </div>
      <div className={css.answer}>
        {!complete && (
          <div className={css.answerMeasure} aria-hidden="true">
            <AnswerText message={message} text={message.text} />
          </div>
        )}
        <div
          className={css.answerText}
          data-streaming={complete ? undefined : ""}
        >
          <AnswerText
            message={message}
            text={complete ? message.text : words.slice(0, shown).join("")}
            onAsk={busy ? undefined : onAsk}
          />
          {!complete && <span className={css.cursor} aria-hidden="true" />}
        </div>
      </div>
      {!complete && (
        <button
          data-sx-feature="askdipak_chat_message_show_full_reply"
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
      {complete && message.translation_unavailable && (
        <p className={css.hint}>
          Original Hindi/Hinglish lesson. A translation in your selected
          language is not available yet.
        </p>
      )}
      {complete && mode === "mentor" && message.source !== "founder" && (
        <ReplyActions
          message={message}
          active={active}
          busy={busy}
          onAsk={onAsk}
          onEnd={onEnd}
          onSave={onSave}
          activeLessons={activeLessons}
          onGrowthChange={onGrowthChange}
        />
      )}
      {complete && mode === "chat" && message.lesson_id && (
        <div className={css.replyActions}>
          <button
            data-sx-feature="askdipak_chat_message_copied"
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
            data-sx-feature="askdipak_chat_message_lesson_open"
            type="button"
            className={css.lessonChip}
            onClick={() => go({ kind: "lesson", id: message.lesson_id! })}
          >
            <BookOpen size={15} aria-hidden="true" />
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
          {mode === "mentor" && (
            <p className={css.suggestionLabel}>You could also ask · Optional</p>
          )}
          {message.suggestions?.map((suggestion, index) => (
            <button
              data-sx-feature="askdipak_chat_message_suggestion"
              key={suggestion.id}
              type="button"
              disabled={busy}
              style={{ "--i": index } as CSSProperties}
              onClick={() => onSuggestion(suggestion)}
            >
              {mode === "chat" ? (
                <>
                  <span
                    className={
                      message.source === "diagnosis"
                        ? css.letter
                        : css.nextGlyph
                    }
                  >
                    {message.source === "diagnosis" ? (
                      "ABC"[index]
                    ) : (
                      <ArrowUpRight size={15} aria-hidden="true" />
                    )}
                  </span>
                  <span>{suggestion.text}</span>
                </>
              ) : (
                suggestion.text
              )}
            </button>
          ))}
          {message.other && (
            <button
              data-sx-feature="askdipak_chat_message_other"
              type="button"
              disabled={busy}
              onClick={onOther}
            >
              <span className={css.letter}>
                <Pencil size={15} aria-hidden="true" />
              </span>
              <span>{message.other}</span>
            </button>
          )}
        </div>
      )}
      {complete && active && message.source === "diagnosis" && (
        <p className={css.diagnosisHint}>{copy.hint}</p>
      )}
    </article>
  );
}

/** Presentation only: split the server's known label; never rewrite lesson wording. */
function AnswerText({
  message,
  text,
  onAsk,
}: {
  message: Message;
  text: string;
  onAsk?: (text: string) => void;
}) {
  if (message.source === "ai")
    return <AnswerMarkdown text={text} onAsk={onAsk} />;
  // Separate the existing server question without rewriting saved transcripts.
  // Use the full message boundary during reveal so the bold line never jumps.
  if (message.source === "diagnosis") {
    const question = message.text.match(/[^.।!?]+[?？]\s*$/)?.[0];
    if (question) {
      const start = message.text.length - question.length;
      return (
        <>
          <span>{text.slice(0, start).trimEnd()}</span>
          {text.length > start && (
            <strong className={css.diagnosisQuestion}>
              {text.slice(start).trimStart()}
            </strong>
          )}
        </>
      );
    }
  }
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
