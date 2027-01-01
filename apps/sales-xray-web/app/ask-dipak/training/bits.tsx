"use client";

/** What the owner's training screens share: one piece of work at a time, why it
 *  didn't work, and a field that grows with its words. */
import { useId, useState } from "react";

import { useTall } from "../brain-voice";
import { wordsOf } from "../practice/stage";
import css from "./training.module.css";

export function useWork() {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const run = async (work: () => Promise<void>) => {
    if (busy) return false;
    setBusy(true);
    setProblem(null);
    try {
      await work();
      return true;
    } catch (error) {
      setProblem(wordsOf(error));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, problem, run };
}

export const Problem = ({ words }: { words: string | null }) =>
  words ? (
    <p className={css.problem} role="alert">
      {words}
    </p>
  ) : null;

export function Words({
  label,
  value,
  most,
  placeholder,
  onChange,
}: {
  label: string;
  value: string;
  most: number;
  placeholder?: string;
  onChange: (next: string) => void;
}) {
  const id = useId();
  const tall = useTall(value);
  return (
    <div className={css.field}>
      <label htmlFor={id}>{label}</label>
      <textarea
        ref={tall}
        id={id}
        rows={1}
        maxLength={most}
        value={value}
        placeholder={placeholder}
        autoComplete="off"
        onChange={(event) =>
          onChange(event.target.value.replace(/\s*\n\s*/g, " "))
        }
      />
    </div>
  );
}
