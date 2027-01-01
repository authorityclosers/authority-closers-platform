"use client";
import {
  Copy,
  Check,
  ArrowUpRight,
  BookOpen,
  Pencil,
  UserRound,
} from "lucide-react";
import { useState, type CSSProperties } from "react";
import type { ChatMessage as Message, Suggestion } from "./chat-state";
import type { Growth } from "./coaching-client";
import { ReplyActions } from "./reply-actions";
import { endsWithCard, plainAnswer } from "./answer-blocks";
import { AnswerMarkdown } from "./answer-markdown";
import { LessonVideo } from "./lesson-video";
import { go } from "./nav";
import { useTyped } from "./use-typed";
import { FounderAsk } from "./founder-ask";
import css from "./chat.module.css";

const COPY = {
  en: {
    lesson: "Dipak's lesson",
    open: "See the lesson",
    founder: "Founder's answer",
    diagnosis: "Understand your situation",
    hint: "No right or wrong answer. Pick the closest.",
  },
  hi: {
    lesson: "दीपक का पाठ",
    open: "पाठ देखें",
    founder: "संस्थापक का जवाब",
    diagnosis: "आपकी स्थिति समझें",
    hint: "कोई सही या ग़लत जवाब नहीं। जो सबसे क़रीब लगे, वही चुनिए।",
  },
  mr: {
    lesson: "दीपक यांचा धडा",
    open: "धडा पाहा",
    founder: "संस्थापकांचे उत्तर",
    diagnosis: "तुमची परिस्थिती समजून घेऊया",
    hint: "कोणतेही उत्तर बरोबर किंवा चूक नाही. सर्वात जवळचा पर्याय निवडा.",
  },
  hinglish: {
    lesson: "Dipak ka lesson",
    open: "Lesson dekhein",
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
  answered,
  question,
  thread,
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
  /** What the person said after this answer. */
  answered?: string;
  /** What this answers, and the chat it stands in. */
  question?: string;
  thread?: string;
}) {
  const copy = COPY[message.language ?? "en"];
  const [copied, setCopied] = useState(false);
  const { text, complete, finish } = useTyped(message.text, reveal, onRevealed);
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
          {message.buyer_card ? (
            message.source === "ai" ? (
              `${message.buyer_card.name}, made up and played by AI`
            ) : (
              "Practice"
            )
          ) : message.source === "ai" ? (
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
              <span>{copy.lesson}</span>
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
            text={text}
            onAsk={busy ? undefined : onAsk}
            answered={answered}
          />
          {!complete && <span className={css.cursor} aria-hidden="true" />}
        </div>
      </div>
      {!complete && (
        <button
          data-sx-feature="askdipak_chat_message_show_full_reply"
          className={css.revealControl}
          type="button"
          onClick={finish}
        >
          Show full reply
        </button>
      )}
      {/* The lesson's own video, once Dipak's answer stands; nothing while the
          server's switch is off or the lesson has none (lesson-videos.ts). */}
      {complete && message.source === "approved" && message.lesson_id && (
        <LessonVideo id={message.lesson_id} />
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
                ?.writeText(plainAnswer(message.text))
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
            {copy.open}
          </button>
        </div>
      )}
      {complete && (message.ask_founder || message.founder_asked) && (
        <FounderAsk
          message={message}
          latest={active}
          question={question ?? ""}
          thread={thread}
        />
      )}
      {/* A card that ends the answer already says what to do next. */}
      {complete && active && !endsWithCard(message.text) && (
        <div
          className={css.suggestions}
          data-diagnosis={message.source === "diagnosis" || undefined}
          aria-label="Optional next questions"
        >
          {mode === "mentor" && message.suggestions?.length ? (
            <p className={css.suggestionLabel}>You could also ask</p>
          ) : null}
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

/** Where a lesson's own words to say stand in its answer: the first whole
    quote after a colon ("Calmly ask: ‘…’"). Its first and last place, or null. */
export function wordsToSay(answer: string): [number, number] | null {
  const said = /:\s*(‘[^‘’\n]{12,}[?.!।]’|“[^“”\n]{12,}[?.!।]”)/u.exec(answer);
  if (!said) return null;
  const from = said.index + said[0].length - said[1].length;
  return [from, from + said[1].length];
}

/** Presentation only: split the server's known label; never rewrite lesson wording. */
function AnswerText({
  message,
  text,
  onAsk,
  answered,
}: {
  message: Message;
  text: string;
  onAsk?: (text: string) => void;
  answered?: string;
}) {
  if (message.source === "ai")
    return <AnswerMarkdown text={text} onAsk={onAsk} answered={answered} />;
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
  // The words to say word for word stand on their own, ready to read out. The
  // whole answer names their place, so nothing jumps while it types.
  const say = message.lesson_id
    ? wordsToSay(message.text.split(`\n\n${better}: `)[0])
    : null;
  return (
    <>
      {message.lesson_id && <span className={css.overline}>{quick}</span>}
      {say ? (
        <>
          <span>{parts[0].slice(0, say[0]).trimEnd()}</span>
          {parts[0].length > say[0] && (
            <strong className={css.say}>
              {parts[0].slice(say[0], say[1])}
            </strong>
          )}
          {parts[0].length > say[1] && (
            <span>{parts[0].slice(say[1]).trimStart()}</span>
          )}
        </>
      ) : (
        <span>{parts[0]}</span>
      )}
      {parts.length > 1 && (
        <blockquote className={css.better}>
          <span className={css.overline}>{better}</span>
          <span>{parts.slice(1).join(`\n\n${better}: `)}</span>
        </blockquote>
      )}
    </>
  );
}
