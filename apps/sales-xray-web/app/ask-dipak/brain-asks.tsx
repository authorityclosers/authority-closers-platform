"use client";

/**
 * What the team asks that the brain has no answer to. The founder sees the
 * real question with who asked and answers it once, by voice or typing, for
 * everyone or only for whoever asked. A seller asks from a chat reply, from
 * the search or from the brain itself, and sees only his own questions.
 */
import {
  ArrowRight,
  Check,
  Lock,
  LoaderCircle,
  Mic,
  Send,
  Undo2,
  Users,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { ago } from "../shell/updates-bell";
import { Avatar } from "../ui/kit";
import { said } from "./brain-home";
import { linesOf } from "./brain-parts";
import { first, whoOf } from "./brain-who";
import { Voicebox, useTall, type Voice, type Words } from "./brain-voice";
import {
  MAX_QUESTION,
  askFounder,
  takeAskBack,
  type AnsweredAsk,
  type Brain,
  type OwnAsk,
  type TeamAsk,
} from "./founders-brain-client";
import styles from "./founders-brain.module.css";
import css from "./brain-talk.module.css";

function Faces({ ask, size = 28 }: { ask: TeamAsk; size?: number }) {
  return (
    <span className={css.faces} aria-hidden="true">
      {ask.who.slice(0, 3).map((name, at) => (
        <Avatar key={at} name={name} size={size} />
      ))}
    </span>
  );
}

/** On the founder's first screen: the question most of them wait for. */
export function TeamAsks({
  asks,
  onAnswer,
  onAll,
}: {
  asks: readonly TeamAsk[];
  onAnswer: (id: string) => void;
  onAll: () => void;
}) {
  const [top] = asks;
  if (!top) return null;
  return (
    <section className={css.team} aria-label="Your team asks">
      <button type="button" onClick={() => onAnswer(top.id)}>
        <span>
          <small>
            <Faces ask={top} size={24} />
            {whoOf(top)} {top.people > 1 ? "ask" : "asks"}
          </small>
          <strong>{top.question}</strong>
        </span>
        <i className={css.disc}>
          <Mic size={20} aria-hidden="true" />
        </i>
      </button>
      {asks.length > 1 ? (
        <button type="button" className={css.all} onClick={onAll}>
          {asks.length - 1} more from your team
          <ArrowRight size={18} aria-hidden="true" />
        </button>
      ) : null}
    </section>
  );
}

/** "Asked, not answered": the most asked first, then what was answered. */
export function AskedList({
  waiting,
  answered,
  onOpen,
}: {
  waiting: readonly TeamAsk[];
  answered: readonly AnsweredAsk[];
  onOpen: (id: string) => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);
  return (
    <section className={`${styles.words} ${css.asked}`}>
      <h1 ref={heading} tabIndex={-1}>
        {waiting.length ? "Asked, not answered" : "Nothing waits for you"}
      </h1>
      {waiting.length ? (
        <ul className={css.rows}>
          {waiting.map((ask) => (
            <li key={ask.id}>
              <button
                type="button"
                data-asked=""
                onClick={() => onOpen(ask.id)}
              >
                <b>
                  {ask.times}
                  <span className={styles.heard}>
                    {ask.times === 1 ? " time: " : " times: "}
                  </span>
                </b>
                <strong>
                  {ask.question}
                  <small>
                    {ask.drafted
                      ? "Answered. Waits for a yes."
                      : `${whoOf(ask)}, ${ago(ask.asked_at).toLowerCase()}`}
                  </small>
                </strong>
                <Mic size={20} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {answered.length ? (
        <>
          <h2>Answered</h2>
          <ul className={css.rows}>
            {answered.map((ask) => (
              <li key={ask.id}>
                <button
                  type="button"
                  data-answered=""
                  onClick={() => onOpen(ask.id)}
                >
                  <strong>
                    {ask.question}
                    <span>{ask.answer}</span>
                    <small>
                      {ask.only_them ? (
                        <>
                          <Lock size={14} aria-hidden="true" />
                          Only {whoOf(ask)}
                        </>
                      ) : (
                        "Everyone can find it"
                      )}
                    </small>
                  </strong>
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}

export type AskWords = Readonly<{
  text: string;
  to: "everyone" | "askers";
  question?: string;
}>;

/** One of them: answered once, for everyone or for who asked alone. */
export function AskReply({
  ask,
  starts,
  text,
  onText,
  voice,
  onVoice,
  busy,
  onSave,
  onAway,
}: {
  ask: TeamAsk | AnsweredAsk;
  starts: boolean;
  text: string;
  onText: (next: Words) => void;
  voice: Voice;
  onVoice: (next: Voice) => void;
  busy: boolean;
  onSave: (words: AskWords) => Promise<void>;
  /** Not for one that has its answer. */
  onAway: (() => Promise<void>) | null;
}) {
  const before = "answer" in ask ? ask.answer : null;
  const [alone, setAlone] = useState(ask.only_them);
  const [question, setQuestion] = useState(ask.question);
  const [error, setError] = useState("");
  const [sure, setSure] = useState(false);
  const field = useTall(question);
  const id = useId();
  const who = whoOf(ask);
  const send = (work: () => Promise<void>) => {
    setError("");
    work().catch((problem: unknown) => setError(said(problem)));
  };
  return (
    <form
      className={styles.words}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        const words = text.trim();
        if (busy || !words) return;
        if (!alone && !question.trim()) {
          setError("Write the question first.");
          return;
        }
        send(() =>
          onSave({
            text: words,
            to: alone ? "askers" : "everyone",
            ...(alone ? {} : { question: question.trim() }),
          }),
        );
      }}
    >
      <p className={css.from}>
        <Faces ask={ask} />
        <span>
          <b>{who}</b> {ask.people > 1 ? "ask" : "asks"}
          {ask.times > ask.people ? `, ${ask.times} times` : ""}
        </span>
      </p>
      <h1 data-long={ask.question.length > 64 || undefined}>{ask.question}</h1>
      {ask.also.length ? (
        // They get the same answer: he sees how the others put it.
        <p className={css.also}>
          Also asked as “{ask.also.slice(0, 2).join("”, “")}”
        </p>
      ) : null}
      <Voicebox
        label="Your answer"
        text={text}
        onText={(next) => {
          setError("");
          onText(next);
        }}
        starts={starts ? "speak" : undefined}
        voice={voice}
        onVoice={onVoice}
        busy={busy}
        error={error}
        save={alone ? `Send to ${ask.people > 1 ? "them" : who}` : "Send"}
        changed={
          before === null ||
          text.trim() !== before.trim() ||
          alone !== ask.only_them ||
          (!alone && question.trim() !== ask.question)
        }
        hint={
          alone
            ? `Only ${who} ${ask.people > 1 ? "get" : "gets"} it. Owners and admins can see it too.`
            : `${who} ${ask.people > 1 ? "get" : "gets"} it now. Your team can find it later.`
        }
        between={
          <>
            <fieldset className={css.to}>
              <legend className={styles.heard}>Who gets the answer</legend>
              <label>
                <input
                  type="radio"
                  name={id}
                  checked={!alone}
                  disabled={busy}
                  onChange={() => setAlone(false)}
                />
                <Users size={18} aria-hidden="true" />
                Everyone
              </label>
              <label>
                <input
                  type="radio"
                  name={id}
                  checked={alone}
                  disabled={busy}
                  onChange={() => setAlone(true)}
                />
                <Lock size={18} aria-hidden="true" />
                {ask.people > 1 ? `Only these ${ask.people}` : `Only ${who}`}
              </label>
            </fieldset>
            {!alone && text.trim() ? (
              <div className={`${styles.box} ${css.asks}`} data-words="">
                <label className={styles.boxName} htmlFor={`${id}-question`}>
                  Your team sees this question
                </label>
                <textarea
                  ref={field}
                  id={`${id}-question`}
                  className={styles.input}
                  rows={1}
                  maxLength={MAX_QUESTION}
                  value={question}
                  disabled={busy}
                  onChange={(event) => {
                    setError("");
                    setQuestion(event.target.value.replace(/\s*\n\s*/g, " "));
                  }}
                />
              </div>
            ) : null}
          </>
        }
        side={
          onAway ? (
            <button
              type="button"
              className={styles.quiet}
              data-sure={sure || undefined}
              disabled={busy}
              onClick={() => (sure ? send(onAway) : setSure(true))}
            >
              {sure ? "Yes, remove" : "Remove"}
            </button>
          ) : null
        }
      />
    </form>
  );
}

/** It went out: who has it, and the next one that waits. */
export function AskSent({
  ask,
  words,
  waits = false,
  next,
  onNext,
  onDone,
}: {
  ask: TeamAsk;
  words: string;
  /** They have it only after a yes. */
  waits?: boolean;
  next: TeamAsk | null;
  onNext: () => void;
  onDone: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);
  return (
    <section className={styles.words} aria-live="polite">
      <h1 ref={heading} tabIndex={-1}>
        {waits
          ? "Waits for a yes"
          : `${whoOf(ask)} ${ask.people > 1 ? "have" : "has"} it`}
      </h1>
      <ul className={styles.facts}>
        {linesOf(words).map((line, at) => (
          <li key={at} style={{ "--at": at } as React.CSSProperties}>
            {line}
          </li>
        ))}
      </ul>
      {waits ? null : (
        <ul className={css.have}>
          {ask.who.slice(0, 5).map((name, at) => (
            <li key={at} style={{ "--at": at } as React.CSSProperties}>
              <span>
                <Avatar name={name} size={48} />
                <i>
                  <Check size={14} strokeWidth={3} aria-hidden="true" />
                </i>
              </span>
              {first(name)}
            </li>
          ))}
        </ul>
      )}
      <div
        className={styles.dock}
        {...(next
          ? { "data-two": "" }
          : { "data-typed": "", "data-ready": "" })}
      >
        <button
          type="button"
          className={next ? styles.secondary : styles.primary}
          onClick={onDone}
        >
          Done
        </button>
        {next ? (
          <button type="button" className={styles.primary} onClick={onNext}>
            <span>Next: {first(next.who[0] ?? "A teammate")} asks</span>
            <ArrowRight size={18} aria-hidden="true" />
          </button>
        ) : null}
      </div>
    </section>
  );
}

/** A seller's question to his founder: his words, then where it stands. */
export function AskForm({
  begins,
  from,
  onAsked,
  onDone,
}: {
  begins: string;
  from?: Readonly<{ chat?: string; message?: string }>;
  onAsked?: (ask: OwnAsk) => void;
  onDone: () => void;
}) {
  const [question, setQuestion] = useState(begins.slice(0, MAX_QUESTION));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState(false);
  /** The brain had it after all. */
  const [known, setKnown] = useState<Readonly<{
    question: string;
    answer: string;
  }> | null>(null);
  const field = useTall(question);
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const stage = sent ? "sent" : known ? "known" : "ask";
  useEffect(() => {
    if (stage !== "ask") heading.current?.focus({ preventScroll: true });
  }, [stage]);
  const send = async (anyway: boolean) => {
    const words = question.trim();
    if (!words || busy) return;
    setBusy(true);
    setError("");
    try {
      const { ask, known: there } = await askFounder(words, {
        ...from,
        ...(anyway ? { anyway } : {}),
      });
      if (there) setKnown(there);
      else {
        setSent(true);
        if (ask) onAsked?.(ask);
      }
    } catch (problem) {
      setError(said(problem));
    } finally {
      setBusy(false);
    }
  };
  if (sent)
    return (
      <section className={css.form}>
        <h1 ref={heading} tabIndex={-1}>
          <Check size={24} strokeWidth={2.6} aria-hidden="true" />
          Your founder has it
        </h1>
        <p>You get a notice when it is answered.</p>
        <button type="button" className={styles.primary} onClick={onDone}>
          Done
        </button>
      </section>
    );
  if (known)
    return (
      <section className={css.form}>
        <h1 ref={heading} tabIndex={-1}>
          Your founder said this before
        </h1>
        <p>{known.question}</p>
        <blockquote>{known.answer}</blockquote>
        {error ? (
          <p className={styles.fieldError} role="alert">
            {error}
          </p>
        ) : null}
        <div className={styles.two}>
          <button
            type="button"
            className={styles.secondary}
            disabled={busy}
            onClick={() => void send(true)}
          >
            Ask anyway
          </button>
          <button type="button" className={styles.primary} onClick={onDone}>
            That’s it
          </button>
        </div>
      </section>
    );
  return (
    <form
      className={css.form}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void send(false);
      }}
    >
      <div className={styles.box} data-words={question ? "" : undefined}>
        <label className={styles.boxName} htmlFor={id}>
          Your question
        </label>
        <textarea
          ref={field}
          id={id}
          className={styles.input}
          rows={2}
          maxLength={MAX_QUESTION}
          value={question}
          readOnly={busy}
          autoFocus={!begins}
          placeholder="What do you need to know?"
          aria-describedby={`${id}-hint`}
          aria-invalid={error ? true : undefined}
          onChange={(event) => {
            setError("");
            setQuestion(event.target.value.replace(/\s*\n\s*/g, " "));
          }}
        />
      </div>
      <p
        id={`${id}-hint`}
        className={error ? styles.fieldError : styles.hint}
        role="status"
      >
        {error ||
          "Your owner and admins see it with your name. Leave out customers’ names and numbers."}
      </p>
      <button
        type="submit"
        className={styles.primary}
        disabled={busy || !question.trim()}
      >
        {busy ? (
          <LoaderCircle className={styles.spin} size={18} aria-hidden="true" />
        ) : (
          <Send size={18} aria-hidden="true" />
        )}
        Ask
      </button>
    </form>
  );
}

/** A seller's own questions: those answered lately, and those that wait. */
export function YourQuestions({
  asks,
  onChange,
}: {
  asks: readonly OwnAsk[];
  onChange: (next: Brain) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  // An answer the founder put away since is no longer his to read.
  const shown = asks.filter(({ answered, answer }) => !answered || answer);
  if (!shown.length) return null;
  return (
    <section className={css.mine} aria-label="Your questions">
      <h2>Your questions</h2>
      <ul>
        {shown.map((ask) => (
          <li key={ask.id}>
            <strong>{ask.question}</strong>
            {ask.answered ? (
              <>
                <p>{ask.answer}</p>
                <small>
                  {ask.only_you ? <Lock size={14} aria-hidden="true" /> : null}
                  {ask.by ? first(ask.by) : "Your founder"}
                  {ask.answered_at
                    ? `, ${ago(ask.answered_at).toLowerCase()}`
                    : ""}
                  {ask.only_you ? ", only for you" : ""}
                </small>
              </>
            ) : (
              <small>
                Asked {ago(ask.asked_at).toLowerCase()}, no answer yet
                <button
                  type="button"
                  className={styles.quiet}
                  disabled={busy !== null}
                  onClick={() => {
                    setBusy(ask.id);
                    setError("");
                    takeAskBack(ask.id)
                      .then(onChange)
                      .catch((problem: unknown) => setError(said(problem)))
                      .finally(() => setBusy(null));
                  }}
                >
                  <Undo2 size={16} aria-hidden="true" />
                  Take back
                </button>
              </small>
            )}
          </li>
        ))}
      </ul>
      {error ? (
        <p className={styles.fieldError} role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}
