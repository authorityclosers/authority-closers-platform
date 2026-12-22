"use client";

import { useEffect, useState } from "react";

// Answers type out at a pace a person can read along with (owner, 13 Dec
// 2026: the old 2 words every 36 ms read as a flash, not as typing): one word
// at a time, a beat after a comma and a longer one after a sentence ends.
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

/** The words of a new reply, one at a time; all of them at once for an older
    one, with less motion asked for, or after `finish`. */
export function useTyped(
  whole: string,
  reveal: boolean,
  onRevealed?: () => void,
) {
  const words = whole.match(/\S+\s*/g) ?? [];
  const [shown, setShown] = useState(() =>
    reveal ? Math.min(1, words.length) : words.length,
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
      () => setShown((n) => Math.min(n + 1, words.length)),
      nextDelay,
    );
    return () => clearTimeout(timer);
  }, [complete, shown, nextDelay, words.length]);
  useEffect(() => {
    if (complete && reveal) onRevealed?.();
  }, [complete, reveal, onRevealed]);
  return {
    text: complete ? whole : words.slice(0, shown).join(""),
    complete,
    finish: () => {
      setShown(words.length);
      onRevealed?.();
    },
  };
}
