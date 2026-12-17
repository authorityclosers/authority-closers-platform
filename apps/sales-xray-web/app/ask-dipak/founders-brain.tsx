"use client";

/**
 * Founders Brain v0 (owner's order, 18 Dec 2026). The owner or an admin
 * answers a short interview, one question per screen as in the setup flow;
 * sellers then see the founder's answer first in Ask Dipak, before Dipak's
 * lesson. Off for every workspace until an operator turns it on: with it off,
 * or for a seller, the menu row draws nothing.
 */

import { BrainCircuit, Check, LoaderCircle } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { Breadcrumb } from "./bits";
import {
  MAX_ANSWER,
  firstOpen,
  readBrain,
  saveAnswer,
  type Brain,
} from "./founders-brain-client";
import { go } from "./nav";
import styles from "./founders-brain.module.css";

type Editable = Extract<Brain, { enabled: true }>;

/** The Ask Dipak menu's row, for owners and admins where the brain is on. */
export function FoundersBrainRow() {
  const [brain, setBrain] = useState<Brain | null>(null);
  useEffect(() => {
    let live = true;
    readBrain()
      .then((next) => live && setBrain(next))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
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

export function FoundersBrainScreen({ back }: { back: () => void }) {
  const [brain, setBrain] = useState<Brain | null>(null);
  const [failed, setFailed] = useState(false);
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
      <Breadcrumb onBack={back}>Ask Dipak</Breadcrumb>
      {failed ? (
        <p className={styles.note} role="alert">
          Couldn’t open Founders Brain just now. Check your connection, then try
          again.
        </p>
      ) : brain === null ? (
        <p className={styles.note} aria-busy="true">
          Opening…
        </p>
      ) : !brain.enabled || !brain.can_edit ? (
        <p className={styles.note}>
          Founders Brain isn’t on for your company yet.
        </p>
      ) : (
        <Interview brain={brain} onChange={setBrain} />
      )}
    </div>
  );
}

function Interview({
  brain,
  onChange,
}: {
  brain: Editable;
  onChange: (next: Brain) => void;
}) {
  const [index, setIndex] = useState<number | "done">(() =>
    brain.answered === brain.total ? "done" : firstOpen(brain.questions),
  );
  const heading = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  const question = index === "done" ? null : brain.questions[index];
  useEffect(() => {
    if (index === "done") heading.current?.focus({ preventScroll: true });
  }, [index]);

  if (index === "done" || !question)
    return (
      <section className={styles.body} aria-labelledby={titleId}>
        <p className={styles.eyebrow}>Founders Brain</p>
        <h1 id={titleId} ref={heading} tabIndex={-1}>
          {brain.answered ? "Your answers are in" : "Teach Dipak your way"}
        </h1>
        <p className={styles.lead}>
          When a seller asks something close to one of these, Ask Dipak shows
          your answer first, then Dipak’s lesson. Only your company sees them.
        </p>
        <ol className={styles.list}>
          {brain.questions.map((item, at) => (
            <li key={item.id}>
              <button type="button" onClick={() => setIndex(at)}>
                <span
                  className={styles.tick}
                  data-done={!!item.answer || undefined}
                >
                  {item.answer ? (
                    <Check size={14} aria-hidden="true" />
                  ) : (
                    at + 1
                  )}
                </span>
                <span>{item.text}</span>
              </button>
            </li>
          ))}
        </ol>
      </section>
    );

  return (
    <Question
      key={question.id}
      question={question}
      at={index}
      total={brain.questions.length}
      onSaved={onChange}
      onNext={() =>
        setIndex(index + 1 < brain.questions.length ? index + 1 : "done")
      }
    />
  );
}

/** One question's screen; keyed by question, so each starts from its answer. */
function Question({
  question,
  at,
  total,
  onSaved,
  onNext,
}: {
  question: Editable["questions"][number];
  at: number;
  total: number;
  onSaved: (next: Brain) => void;
  onNext: () => void;
}) {
  const [text, setText] = useState(question.answer ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const fieldId = useId();
  const hintId = useId();
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);

  const save = async () => {
    const answer = text.trim();
    if (!answer) {
      setError("Write your answer, or skip this question.");
      return;
    }
    if (answer === (question.answer ?? "").trim()) {
      onNext();
      return;
    }
    setBusy(true);
    try {
      onSaved(await saveAnswer(question.id, answer));
      onNext();
    } catch (problem) {
      setBusy(false);
      setError(
        problem instanceof Error
          ? problem.message
          : "Couldn’t save that. Try again.",
      );
    }
  };

  return (
    <form
      className={styles.body}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <p className={styles.eyebrow}>
        Founders Brain · Question {at + 1} of {total}
      </p>
      <h1 ref={heading} tabIndex={-1}>
        {question.text}
      </h1>
      <p className={styles.lead}>
        Answer the way you would tell a new seller. A few lines is enough.
      </p>
      <label className={styles.label} htmlFor={fieldId}>
        Your answer
      </label>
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
      <p id={hintId} className={error ? styles.fieldError : styles.hint}>
        {error ||
          "Your sellers see this in Ask Dipak. You can change it later."}
      </p>
      <footer className={styles.actions}>
        <button type="submit" className={styles.primary} disabled={busy}>
          {busy ? (
            <LoaderCircle
              className={styles.spin}
              size={18}
              aria-hidden="true"
            />
          ) : null}
          {at + 1 < total ? "Save and next" : "Save"}
        </button>
        <button
          type="button"
          className={styles.secondary}
          disabled={busy}
          onClick={onNext}
        >
          {question.answer ? "Next" : "Skip for now"}
        </button>
      </footer>
    </form>
  );
}
