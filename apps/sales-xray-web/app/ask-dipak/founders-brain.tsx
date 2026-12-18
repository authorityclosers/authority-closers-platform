"use client";

/**
 * Founders Brain v0 (owner's order, 18 Dec 2026). The owner or an admin
 * answers Dipak's interview, "The First Seven Days in Sales" (171 questions
 * over seven days, his order and words), one question per screen as in the
 * setup flow: a few per sitting, then a break, and the next visit picks up at
 * the next open question. Sellers then see the founder's answer first in Ask
 * Dipak, before Dipak's lesson. Off for every workspace until an operator turns
 * it on: with it off, or for a seller, the menu row draws nothing.
 *
 * An answer can be spoken (18 Dec 2026): Ask Dipak's own mic puts the words in
 * the answer box to review, and nothing is saved until Save. Where speech isn't
 * supported there is only typing.
 */

import { BrainCircuit, Check, LoaderCircle, Mic, Square } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { notify } from "../notice-center";
import { useWorkspaceAccess } from "../workspace-access";
import { Breadcrumb } from "./bits";
import { brainWho, keepBrain } from "./brain-kept";
import {
  MAX_ANSWER,
  readBrain,
  saveAnswer,
  skipQuestion,
  type Brain,
} from "./founders-brain-client";
import { go } from "./nav";
import { useDictation } from "./use-dictation";
import styles from "./founders-brain.module.css";

type Editable = Extract<Brain, { enabled: true }>;

/** The Ask Dipak menu's row, for owners and admins where the brain is on. */
export function FoundersBrainRow() {
  const [brain, setBrain] = useState<Brain | null>(null);
  const who = brainWho(useWorkspaceAccess()?.context);
  useEffect(() => {
    let live = true;
    readBrain()
      .then((next) => live && setBrain(next))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  // Home's row draws from the count read here (dashboard/founders-brain-link).
  useEffect(() => {
    if (brain) keepBrain(who, brain);
  }, [brain, who]);
  if (!brain?.enabled || !brain.can_edit) return null;
  return (
    <button
      type="button"
      className={styles.row}
      onClick={() => go({ kind: "brain" })}
    >
      <BrainCircuit size={20} aria-hidden="true" />
      <span className={styles.rowWords}>
        Founders Brain
        <small>
          {brain.answered} of {brain.total} answered
        </small>
      </span>
    </button>
  );
}

export function FoundersBrainScreen({
  back,
  to = "Ask Dipak",
}: {
  back: () => void;
  /** Where Back leads, in its own words. */
  to?: string;
}) {
  const [brain, setBrain] = useState<Brain | null>(null);
  const [failed, setFailed] = useState(false);
  const who = brainWho(useWorkspaceAccess()?.context);
  // Each saved answer too, so Home's row has the new count on the way back.
  useEffect(() => {
    if (brain) keepBrain(who, brain);
  }, [brain, who]);
  useEffect(() => {
    let live = true;
    readBrain()
      .then((next) => live && setBrain(next))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, []);
  return (
    <div className={styles.screen}>
      <Breadcrumb onBack={back}>{to}</Breadcrumb>
      {failed ? (
        <p className={styles.note} role="alert">
          Couldn’t open Founders Brain just now. Check your connection, then try
          again.
        </p>
      ) : brain === null ? (
        <p className={styles.note} aria-busy="true">
          Opening…
        </p>
      ) : !brain.enabled ? (
        <p className={styles.note}>
          Founders Brain isn’t on for your company yet.
        </p>
      ) : !brain.can_edit ? (
        <Answers brain={brain} />
      ) : (
        <Interview brain={brain} onChange={setBrain} />
      )}
    </div>
  );
}

/** The language a founder speaks in, kept on this device between visits. */
const VOICE_KEY = "sx.founders-brain.voice";
const VOICES = [
  ["hi-IN", "Hindi / Hinglish"],
  ["en-IN", "English"],
  ["mr-IN", "Marathi"],
] as const;
type Voice = (typeof VOICES)[number][0];
function keptVoice(): Voice {
  try {
    const kept = window.localStorage.getItem(VOICE_KEY);
    return VOICES.find(([key]) => key === kept)?.[0] ?? "hi-IN";
  } catch {
    return "hi-IN";
  }
}

/**
 * What a seller reads, from the bell's "Founders Brain updated" (18 Dec 2026):
 * the answers given so far, day by day, each opened with a tap. Reading only.
 */
function Answers({ brain }: { brain: Editable }) {
  const titleId = useId();
  const days = brain.days
    .map(({ day, theme }) => ({
      day,
      theme,
      items: brain.questions.filter((item) => item.day === day && item.answer),
    }))
    .filter(({ items }) => items.length);
  return (
    <section className={styles.body} aria-labelledby={titleId}>
      <p className={styles.eyebrow}>Founders Brain</p>
      <h1 id={titleId}>Your founder’s answers</h1>
      <p className={styles.lead}>
        {days.length
          ? "Ask Dipak a question and your founder’s answer comes first."
          : "No answers yet. They show here once your founder adds them."}
      </p>
      {days.map(({ day, theme, items }) => (
        <section key={day} className={styles.read}>
          <h2>
            Day {day} · {theme}
          </h2>
          {items.map((item) => (
            <details key={item.id} className={styles.day}>
              <summary className={styles.readQuestion}>{item.text}</summary>
              <p className={styles.readAnswer}>{item.answer}</p>
            </details>
          ))}
        </section>
      ))}
    </section>
  );
}

type At = { kind: "home" } | { kind: "ask"; id: string } | { kind: "rest" };

function Interview({
  brain,
  onChange,
}: {
  brain: Editable;
  onChange: (next: Brain) => void;
}) {
  const [at, setAt] = useState<At>({ kind: "home" });
  // Questions saved or skipped in this sitting; a break after `per_sitting`.
  const [sitting, setSitting] = useState(0);
  const [voice, setVoice] = useState<Voice>(keptVoice);
  const question =
    at.kind === "ask"
      ? brain.questions.find((item) => item.id === at.id)
      : undefined;

  if (at.kind === "rest")
    return (
      <Rest
        brain={brain}
        onMore={() => {
          setSitting(0);
          setAt(
            brain.next ? { kind: "ask", id: brain.next } : { kind: "home" },
          );
        }}
        onDone={() => setAt({ kind: "home" })}
      />
    );

  if (!question)
    return (
      <Home
        brain={brain}
        onOpen={(id) => {
          setSitting(0);
          setAt({ kind: "ask", id });
        }}
      />
    );

  // After a save or a skip: the server's next open question, a break after a
  // few, or the overview once every question is answered.
  const advance = (next: Brain) => {
    const count = sitting + 1;
    setSitting(count);
    const following = next.enabled ? next.next : null;
    if (!following) setAt({ kind: "home" });
    else if (count >= brain.per_sitting) setAt({ kind: "rest" });
    else setAt({ kind: "ask", id: following });
  };

  return (
    <Question
      key={question.id}
      question={question}
      total={brain.total}
      voice={voice}
      onVoice={(next) => {
        setVoice(next);
        try {
          window.localStorage.setItem(VOICE_KEY, next);
        } catch {
          // A private window keeps nothing; the choice holds for this visit.
        }
      }}
      onSaved={(next) => {
        onChange(next);
        advance(next);
      }}
      onLater={() => setAt({ kind: "home" })}
    />
  );
}

/** Where the interview opens: Dipak's framing, where it picks up, and every day's questions. */
function Home({
  brain,
  onOpen,
}: {
  brain: Editable;
  onOpen: (id: string) => void;
}) {
  const titleId = useId();
  const next = brain.questions.find((item) => item.id === brain.next);
  const started = brain.questions.some((item) => item.answer || item.skipped);
  return (
    <section className={styles.body} aria-labelledby={titleId}>
      <p className={styles.eyebrow}>Founders Brain</p>
      <h1 id={titleId}>
        {next ? "The first seven days in sales" : "Every question is answered"}
      </h1>
      <blockquote className={styles.framing}>{brain.framing}</blockquote>
      <p className={styles.lead}>
        {brain.total} questions over seven days. Answer a few at a time; you
        pick up where you left off. Your sellers see your answers first in Ask
        Dipak, and only your company sees them.
      </p>
      {next ? (
        <button
          type="button"
          className={styles.primary}
          onClick={() => onOpen(next.id)}
        >
          {started ? `Continue with question ${next.number}` : "Start"}
        </button>
      ) : null}
      <p className={styles.progress}>
        {brain.answered} of {brain.total} answered
      </p>
      <div className={styles.days}>
        {brain.days.map(({ day, theme }) => {
          const items = brain.questions.filter((item) => item.day === day);
          const done = items.filter((item) => item.answer).length;
          return (
            <details key={day} className={styles.day}>
              <summary>
                <span className={styles.dayName}>Day {day}</span>
                <span className={styles.dayTheme}>{theme}</span>
                <span className={styles.dayCount}>
                  {done} of {items.length}
                </span>
              </summary>
              <ol className={styles.list}>
                {items.map((item) => (
                  <li key={item.id}>
                    <button type="button" onClick={() => onOpen(item.id)}>
                      <span
                        className={styles.tick}
                        data-done={!!item.answer || undefined}
                      >
                        {item.answer ? (
                          <Check size={14} aria-hidden="true" />
                        ) : (
                          item.number
                        )}
                      </span>
                      <span>
                        {item.text}
                        {item.skipped ? (
                          <small className={styles.skipped}> · Skipped</small>
                        ) : null}
                      </span>
                    </button>
                  </li>
                ))}
              </ol>
            </details>
          );
        })}
      </div>
    </section>
  );
}

/** A break after a few questions: the guide asks four to six a sitting. */
function Rest({
  brain,
  onMore,
  onDone,
}: {
  brain: Editable;
  onMore: () => void;
  onDone: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  const next = brain.questions.find((item) => item.id === brain.next);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);
  return (
    <section className={styles.body} aria-labelledby={titleId}>
      <p className={styles.eyebrow}>Founders Brain</p>
      <h1 id={titleId} ref={heading} tabIndex={-1}>
        A good place to pause
      </h1>
      <p className={styles.lead}>
        {brain.answered} of {brain.total} answered.
        {next ? ` Next time, you start at question ${next.number}.` : ""}
      </p>
      <footer className={styles.actions}>
        <button type="button" className={styles.primary} onClick={onDone}>
          Done for now
        </button>
        {next ? (
          <button type="button" className={styles.secondary} onClick={onMore}>
            Keep going
          </button>
        ) : null}
      </footer>
    </section>
  );
}

/** One question's screen; keyed by question, so each starts from its answer. */
function Question({
  question,
  total,
  voice,
  onVoice,
  onSaved,
  onLater,
}: {
  question: Editable["questions"][number];
  total: number;
  voice: Voice;
  onVoice: (next: Voice) => void;
  onSaved: (next: Brain) => void;
  onLater: () => void;
}) {
  const [text, setText] = useState(question.answer ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const fieldId = useId();
  const hintId = useId();
  const { supported, listening, toggle } = useDictation({
    language: voice,
    onWords: (words) => {
      if (!words) return;
      setError("");
      setText((now) =>
        [now.trim(), words].filter(Boolean).join(" ").slice(0, MAX_ANSWER),
      );
    },
    onFail: () =>
      notify({
        id: "founders-brain-mic",
        tone: "info",
        title: "Please type your answer",
        message:
          "The microphone isn’t available, or access was declined. Your words are kept.",
      }),
  });
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);

  const send = async (work: () => Promise<Brain>) => {
    setBusy(true);
    try {
      onSaved(await work());
    } catch (problem) {
      setBusy(false);
      setError(
        problem instanceof Error
          ? problem.message
          : "Couldn’t save that. Try again.",
      );
    }
  };

  const save = () => {
    // Words still being spoken aren't in the box yet.
    if (listening) return;
    const answer = text.trim();
    if (!answer) {
      setError("Write your answer, or skip this question.");
      return;
    }
    if (answer === (question.answer ?? "").trim()) {
      void send(readBrain);
      return;
    }
    void send(() => saveAnswer(question.id, answer));
  };

  return (
    <form
      className={styles.body}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <p className={styles.eyebrow}>
        Day {question.day} · {question.part}
      </p>
      <p className={styles.count}>
        Question {question.number} of {total}
      </p>
      <h1 ref={heading} tabIndex={-1}>
        {question.text}
      </h1>
      <p className={styles.lead}>
        {question.intro
          ? `“${question.intro}”`
          : "Answer the way you would tell a new seller."}
      </p>
      <label className={styles.label} htmlFor={fieldId}>
        Your answer
      </label>
      <div className={styles.box} data-voice={supported || undefined}>
        <textarea
          id={fieldId}
          className={styles.input}
          rows={5}
          maxLength={MAX_ANSWER}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setError("");
          }}
          aria-invalid={error ? true : undefined}
          aria-describedby={hintId}
        />
        {supported ? (
          <div className={styles.voice}>
            <select
              className={styles.voiceLanguage}
              aria-label="Language you speak in"
              value={voice}
              disabled={busy || listening}
              onChange={(event) => onVoice(event.target.value as Voice)}
            >
              {VOICES.map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
            <button
              type="button"
              className={styles.mic}
              aria-pressed={listening}
              disabled={busy}
              onClick={toggle}
            >
              {listening ? (
                <Square size={16} aria-hidden="true" />
              ) : (
                <Mic size={18} aria-hidden="true" />
              )}
              {listening ? "Stop" : "Speak"}
            </button>
          </div>
        ) : null}
      </div>
      <p
        id={hintId}
        className={error ? styles.fieldError : styles.hint}
        role="status"
      >
        {error ||
          (listening
            ? "Listening… Pause or tap Stop, and your words appear here."
            : "A few lines is enough. Your sellers see this in Ask Dipak; you can change it later.")}
      </p>
      <footer className={styles.actions}>
        <button
          type="submit"
          className={styles.primary}
          disabled={busy || listening}
        >
          {busy ? (
            <LoaderCircle
              className={styles.spin}
              size={18}
              aria-hidden="true"
            />
          ) : null}
          Save and next
        </button>
        <button
          type="button"
          className={styles.secondary}
          disabled={busy || listening}
          onClick={() =>
            void (question.answer
              ? send(readBrain)
              : send(() => skipQuestion(question.id)))
          }
        >
          {question.answer ? "Next" : "Skip for now"}
        </button>
        <button
          type="button"
          className={styles.quiet}
          disabled={busy}
          onClick={onLater}
        >
          All questions
        </button>
      </footer>
    </form>
  );
}
