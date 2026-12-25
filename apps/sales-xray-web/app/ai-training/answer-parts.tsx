"use client";

/**
 * How a question is answered: a tap where the trade knows the answers, else
 * said or typed. What was said stands on the card first; nothing is saved
 * before "Keep it".
 */
import { Keyboard, Mic, RotateCcw, Square, UserRound } from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";

import { keepVoice, keptVoice, SpokenIn } from "../ask-dipak/brain-voice";
import { useDictation } from "../ask-dipak/use-dictation";
import { haptic } from "../ui/haptics";
import flow from "../welcome/company/company-flow.module.css";
import { once, Turning } from "../welcome/company/company-screens";
import type { Source } from "./client";
import styles from "./training.module.css";

/** The longest answer that is kept (the server's own limit). */
const LETTERS = 1000;

export type Said = Readonly<{ words: string; source: Source }>;

export function AnswerParts({
  taps,
  said,
  onSaid,
  known,
  busy,
  saving,
  pass,
  onPass,
  onKeep,
  onPerson,
}: {
  taps: readonly string[];
  /** What was said or typed and is not kept yet: it stands on the card. */
  said: Said | null;
  onSaid: (said: Said | null) => void;
  /** An answer we have from somewhere else: one tap keeps it. */
  known?: Said | null;
  busy: boolean;
  /** What is being saved now: the answer's own words, or "person". */
  saving: string | null;
  /** "Skip", "Later". */
  pass: string;
  onPass: () => void;
  onKeep: (said: Said) => void;
  onPerson: () => void;
}) {
  const [voice, setVoice] = useState(keptVoice);
  const [typing, setTyping] = useState(false);
  const [change, setChange] = useState(false);
  const [text, setText] = useState("");
  const [wrong, setWrong] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);
  const { supported, listening, toggle } = useDictation({
    language: voice,
    onWords: (words) => {
      if (words.trim())
        onSaid({ words: words.trim().slice(0, LETTERS), source: "talk" });
      else setWrong("We did not hear it. Say it again.");
    },
    onFail: () => {
      setWrong("The microphone is not open. Type it.");
      setTyping(true);
    },
  });
  useEffect(() => {
    if (typing) field.current?.focus({ preventScroll: true });
  }, [typing]);
  useLayoutEffect(() => {
    const box = field.current;
    if (!box) return;
    box.style.height = "auto";
    box.style.height = `${box.scrollHeight}px`;
  }, [typing, text]);

  const speak = () => {
    haptic("tap");
    setWrong("");
    onSaid(null);
    toggle();
  };
  const person = (
    <button
      data-sx-feature="ai_training_person"
      data-sx-kind="change"
      type="button"
      className={styles.plain}
      disabled={busy}
      onClick={once(onPerson)}
    >
      {saving === "person" ? (
        <Turning />
      ) : (
        <UserRound size={18} strokeWidth={2.2} aria-hidden="true" />
      )}
      A person tells this
    </button>
  );
  const ready = said ?? (change ? null : known);
  if (ready && !typing)
    return (
      <>
        <button
          data-sx-feature="ai_training_keep"
          data-sx-kind="submit"
          type="button"
          className={flow.primary}
          disabled={busy}
          onClick={once(() => onKeep(ready))}
        >
          {saving ? <Turning /> : null}
          Keep it
        </button>
        <div className={flow.below}>
          <button
            data-sx-feature="ai_training_again"
            type="button"
            className={flow.quiet}
            disabled={busy}
            onClick={() => {
              if (ready.source === "talk") speak();
              else {
                setText(ready.words);
                setChange(true);
                onSaid(null);
                setTyping(true);
              }
            }}
          >
            {ready.source === "talk" ? (
              <>
                <RotateCcw size={18} strokeWidth={2.2} aria-hidden="true" />
                Say it again
              </>
            ) : (
              "Change"
            )}
          </button>
        </div>
        <div className={styles.under}>{person}</div>
      </>
    );

  if (typing) {
    const keep = (event: FormEvent) => {
      event.preventDefault();
      const words = text.trim();
      if (words) onKeep({ words, source: "typed" });
      else setWrong("Tap an answer or say it.");
    };
    return (
      <form className={flow.form} onSubmit={keep} noValidate>
        {/* One line that grows with a long answer; Enter keeps it. */}
        <textarea
          ref={field}
          data-sx-feature="ai_training_type"
          className={`${flow.field} ${styles.field} ${styles.grows}`}
          rows={1}
          value={text}
          onChange={(event) =>
            setText(event.target.value.replace(/\s*\n\s*/g, " "))
          }
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }}
          maxLength={LETTERS}
          aria-label="Your answer"
          placeholder="Your answer"
          enterKeyHint="done"
          autoComplete="off"
          readOnly={busy}
        />
        {wrong ? (
          <p className={flow.wrong} role="alert">
            {wrong}
          </p>
        ) : null}
        <button
          data-sx-feature="ai_training_keep"
          data-sx-kind="submit"
          type="submit"
          className={flow.primary}
          disabled={busy || !text.trim()}
        >
          {saving ? <Turning /> : null}
          Keep it
        </button>
        <div className={styles.under}>
          {supported ? (
            <button
              data-sx-feature="ai_training_speak_instead"
              type="button"
              className={styles.plain}
              disabled={busy}
              onClick={() => setTyping(false)}
            >
              <Mic size={18} strokeWidth={2.2} aria-hidden="true" />
              Say it
            </button>
          ) : null}
          {person}
        </div>
      </form>
    );
  }

  return (
    <>
      {taps.length && !listening ? (
        <ul
          className={flow.rows}
          data-pair={
            taps.length === 2 && taps.every((tap) => tap.length < 13)
              ? ""
              : undefined
          }
          aria-label="Answers"
        >
          {taps.map((tap) => (
            <li key={tap}>
              <button
                data-sx-feature="ai_training_tap_answer"
                data-sx-kind="change"
                type="button"
                className={`${flow.row} ${styles.row}`}
                disabled={busy}
                onClick={once(() => onKeep({ words: tap, source: "typed" }))}
              >
                <strong>{tap}</strong>
                {saving === tap ? <Turning /> : null}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {wrong ? (
        <p className={flow.wrong} role="alert">
          {wrong}
        </p>
      ) : null}
      <div className={styles.say}>
        <button
          data-sx-feature="ai_training_type_open"
          type="button"
          className={styles.plain}
          disabled={busy || listening}
          onClick={() => setTyping(true)}
        >
          <Keyboard size={20} strokeWidth={2} aria-hidden="true" />
          Type
        </button>
        {supported ? (
          <button
            data-sx-feature="ai_training_speak"
            type="button"
            className={`${flow.talk} ${styles.mic}`}
            aria-label={listening ? "Stop" : "Say it"}
            data-on={listening ? "" : undefined}
            disabled={busy}
            onClick={speak}
          >
            {listening ? (
              <Square size={24} fill="currentColor" aria-hidden="true" />
            ) : (
              <Mic size={32} strokeWidth={2.1} aria-hidden="true" />
            )}
          </button>
        ) : (
          <span />
        )}
        <button
          data-sx-feature="ai_training_pass"
          type="button"
          className={styles.plain}
          disabled={busy || listening}
          onClick={once(onPass)}
        >
          {pass}
        </button>
      </div>
      <div className={styles.under}>
        {supported ? (
          <SpokenIn
            voice={voice}
            disabled={busy || listening}
            onVoice={(next) => {
              keepVoice(next);
              setVoice(next);
            }}
          />
        ) : null}
        {person}
      </div>
    </>
  );
}
