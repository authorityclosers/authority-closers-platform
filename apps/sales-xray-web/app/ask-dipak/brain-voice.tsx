"use client";

/**
 * Founders Brain's answer box: speaking or typing, the big mic under it, and
 * Save once there are words. Speaking uses Ask Dipak's own mic: the words land
 * in the box to review, and nothing is saved until Save. Where speech isn't
 * supported there is typing.
 */
import { Keyboard, LoaderCircle, Mic, Square } from "lucide-react";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  type ReactNode,
} from "react";

import { notify } from "../notice-center";
import { MAX_ANSWER } from "./founders-brain-client";
import { useDictation } from "./use-dictation";
import styles from "./founders-brain.module.css";

/** The language a founder speaks in, kept on this device between visits. */
const VOICE_KEY = "sx.founders-brain.voice";
const VOICES = [
  ["hi-IN", "Hindi / Hinglish", "Hindi"],
  ["en-IN", "English", "English"],
  ["mr-IN", "Marathi", "Marathi"],
] as const;
export type Voice = (typeof VOICES)[number][0];
export function keptVoice(): Voice {
  try {
    const kept = window.localStorage.getItem(VOICE_KEY);
    return VOICES.find(([key]) => key === kept)?.[0] ?? "hi-IN";
  } catch {
    return "hi-IN";
  }
}

export function keepVoice(voice: Voice) {
  try {
    window.localStorage.setItem(VOICE_KEY, voice);
  } catch {
    // A private window keeps nothing; the choice holds for this visit.
  }
}

/** The language he speaks in: his last choice, a tap to change it. */
export function SpokenIn({
  voice,
  onVoice,
  disabled = false,
}: {
  voice: Voice;
  onVoice: (next: Voice) => void;
  disabled?: boolean;
}) {
  return (
    <label className={styles.language}>
      <span aria-hidden="true">
        {VOICES.find(([key]) => key === voice)?.[2]}
      </span>
      <select
        aria-label="Language you speak in"
        value={voice}
        disabled={disabled}
        onChange={(event) => onVoice(event.target.value as Voice)}
      >
        {VOICES.map(([key, name]) => (
          <option key={key} value={key}>
            {name}
          </option>
        ))}
      </select>
    </label>
  );
}

/** New words, or how they follow from the ones in the box now. */
export type Words = string | ((now: string) => string);

/** A box as tall as its words, up to about ten lines. */
export function useTall(text: string) {
  const field = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const box = field.current;
    if (!box) return;
    box.style.height = "auto";
    if (box.scrollHeight)
      box.style.height = `${Math.min(box.scrollHeight, 264)}px`;
  }, [text]);
  return field;
}

/** The answer box, the big mic under it, and Save once there are words. */
export function Voicebox({
  label,
  text,
  onText,
  voice,
  onVoice,
  busy,
  error,
  save,
  side,
  between,
  changed = true,
  starts,
  hint = "Your team gets this in your words. You can change it later.",
}: {
  label: string;
  text: string;
  onText: (next: Words) => void;
  voice: Voice;
  onVoice: (next: Voice) => void;
  busy: boolean;
  error: string;
  /** What Save says. */
  save: string;
  /** Beside the mic while there is nothing to save. */
  side?: ReactNode;
  /** Under the box, above the controls. */
  between?: ReactNode;
  /** The words differ from what is kept already. */
  changed?: boolean;
  /** What the tap that opened it asked for: the microphone, or the keyboard. */
  starts?: "speak" | "type";
  /** Under the box while nothing is being said. */
  hint?: string;
}) {
  const field = useTall(text);
  const fieldId = useId();
  const hintId = useId();
  const { supported, listening, opening, toggle } = useDictation({
    language: voice,
    onWords: (words) => {
      if (words)
        onText((now) =>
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
  // "Answer now" listens at once; "Type" has the keyboard up.
  const begun = useRef(false);
  useEffect(() => {
    if (begun.current || !starts) return;
    begun.current = true;
    if (starts === "speak" && supported) toggle();
    else field.current?.focus({ preventScroll: true });
  }, [starts, supported, toggle, field]);
  const words = Boolean(text.trim());
  const ready = words && changed;
  return (
    <>
      <div
        className={styles.box}
        data-words={words || undefined}
        data-listening={listening || undefined}
      >
        <label className={styles.heard} htmlFor={fieldId}>
          {label}
        </label>
        <textarea
          ref={field}
          id={fieldId}
          className={styles.input}
          rows={1}
          maxLength={MAX_ANSWER}
          value={text}
          placeholder={supported ? label : "Type your answer"}
          readOnly={busy}
          onChange={(event) => onText(event.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={hintId}
        />
      </div>
      <p
        id={hintId}
        className={error ? styles.fieldError : styles.hint}
        role="status"
      >
        {error ||
          (listening
            ? opening
              ? "Opening the microphone…"
              : "Listening… Pause or tap Stop, and your words appear here."
            : hint)}
      </p>
      {between}
      <div
        className={styles.dock}
        data-ready={ready || undefined}
        data-typed={supported ? undefined : ""}
      >
        {/* What is being said isn't in the box yet: nothing but Stop. */}
        {ready && !listening ? null : (
          <div className={styles.side}>{listening ? null : side}</div>
        )}
        {supported ? (
          <button
            type="button"
            className={styles.mic}
            aria-pressed={listening}
            disabled={busy}
            onClick={toggle}
          >
            <span className={styles.micDisc}>
              {listening ? (
                <Square size={22} fill="currentColor" aria-hidden="true" />
              ) : (
                <Mic size={ready ? 22 : 30} aria-hidden="true" />
              )}
            </span>
            <span
              className={ready && !listening ? styles.heard : styles.micWord}
            >
              {listening ? "Stop" : "Speak"}
            </span>
          </button>
        ) : null}
        {ready && !listening ? (
          <button type="submit" className={styles.primary} disabled={busy}>
            {busy ? (
              <LoaderCircle
                className={styles.spin}
                size={18}
                aria-hidden="true"
              />
            ) : null}
            {save}
          </button>
        ) : listening ? (
          <div className={styles.side} />
        ) : supported ? (
          <div className={styles.side}>
            <SpokenIn voice={voice} onVoice={onVoice} disabled={busy} />
          </div>
        ) : (
          <button
            type="button"
            className={styles.secondary}
            onClick={() => field.current?.focus()}
          >
            <Keyboard size={18} aria-hidden="true" />
            Type
          </button>
        )}
      </div>
    </>
  );
}
