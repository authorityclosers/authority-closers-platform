"use client";

/**
 * "How many?" The one thing every buyer is asked: it stands over the whole
 * wall, and every price on it changes with it. The company's own steps, or
 * any number typed in.
 */

import { useState } from "react";

import styles from "./pieces.module.css";
import { PIECES_MOST, whole } from "./products-words";

export function Pieces({
  value,
  steps,
  onChange,
  feature,
  beside = false,
  words,
}: {
  value: number;
  steps: readonly number[];
  onChange: (pieces: number) => void;
  /** Where it stands, for the numbers of use. */
  feature: string;
  /** Something else shares the line with its question. */
  beside?: boolean;
  /** In the language of what it stands in. */
  words?: { howMany: string; type: string };
}) {
  const typed = !steps.includes(value);
  const [text, setText] = useState(typed ? String(value) : "");
  return (
    <div
      className={`${styles.pieces} ${beside ? styles.beside : ""}`}
      role="group"
      aria-label={words?.howMany ?? "How many"}
    >
      <span className={styles.ask}>{words?.howMany ?? "How many?"}</span>
      <span className={styles.row}>
        {steps.map((step) => (
          <button
            key={step}
            type="button"
            aria-pressed={!typed && step === value}
            aria-label={step === 1 ? "1 piece" : `${step} pieces`}
            data-sx-feature={feature}
            onClick={() => {
              setText("");
              onChange(step);
            }}
          >
            {step.toLocaleString("en-IN")}
          </button>
        ))}
        <input
          inputMode="numeric"
          autoComplete="off"
          aria-label="Another number of pieces"
          placeholder={words?.type ?? "Type"}
          maxLength={9}
          data-on={typed || undefined}
          data-sx-feature={`${feature}_typed`}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            const next = whole(event.target.value, PIECES_MOST);
            if (next !== null) onChange(next);
          }}
          onBlur={() => {
            if (whole(text, PIECES_MOST) === null) {
              setText("");
              if (typed) onChange(steps[0] ?? 1);
            }
          }}
        />
      </span>
    </div>
  );
}
