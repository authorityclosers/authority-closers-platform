"use client";

/**
 * "Did a price come up?" after a call (24 Dec 2026): No, they said a budget or
 * I quoted, then the amount as sellers write it, read back in words. Optional:
 * Save never waits for it, and it goes with the same Save. An amount the call's
 * report heard is offered with the words it came from, never filled in. A
 * company that said what it sells is asked in its trade's words, the answer that
 * fits it first; as many taps, at the same place.
 */

import { useId, useState } from "react";

import pick from "./interest-pick.module.css";
import styles from "./price-ask.module.css";
import {
  bareNumber,
  PRICE_TEXT_MAX,
  priceWords,
  readBack,
  typedAmount,
  typedWords,
  unitChoices,
  type HeardPrice,
  type PriceAnswer,
  type PriceDraft,
} from "./price-talk";
import type { TradeWords } from "./trade-words";

const ANSWERS: { said: PriceAnswer; label: string }[] = [
  { said: "none", label: "No" },
  { said: "budget", label: "They said a budget" },
  { said: "quoted", label: "I quoted" },
];

/** The answers under a trade's own question, the fitting one first after the way
 *  out. "No" answers no "Which fee did you tell them?"; and short, so that they
 *  take no more rows than the usual ones. */
function answersFor(words: TradeWords | null): typeof ANSWERS {
  if (!words?.said) return ANSWERS;
  const none = { said: "none", label: "None" } as const;
  const budget = { said: "budget", label: "Their budget" } as const;
  const quoted = { said: "quoted", label: "I quoted" } as const;
  return words.said === "budget"
    ? [none, budget, quoted]
    : [none, quoted, budget];
}

export function PriceAsk({
  value,
  heard,
  onChange,
  correcting = false,
  words = null,
}: {
  value: PriceDraft;
  /** What the report heard, once it is read. */
  heard: readonly HeardPrice[];
  onChange: (next: PriceDraft) => void;
  /** On the lead's own price: there is no "No" to say. */
  correcting?: boolean;
  /** The trade's words, as far as they are known. */
  words?: TradeWords | null;
}) {
  const id = useId();
  // The words it opened with stay: read late, they would change what the seller
  // is about to tap. The next question has them.
  const [spoken] = useState(words);
  // What the report heard shows from the start or after a tap here, never in
  // between: read late, it would push down what the seller is about to tap.
  const [shown, setShown] = useState(heard);
  const change = (next: PriceDraft) => {
    setShown(heard);
    onChange(next);
  };
  const { said, text } = value;
  const amount = typedAmount(text);
  const bare = bareNumber(text);
  const open = said === "budget" || said === "quoted";
  const offers = said === "none" ? [] : shown.filter((item) => !taken(item));
  function taken(item: HeardPrice) {
    return item.said === said && item.amount === amount;
  }
  return (
    <div className={pick.pick} data-sx-feature="after_call_price">
      <span className={pick.label} id={`${id}-label`}>
        {correcting
          ? "Who said it?"
          : `${spoken?.ask ?? "Did a price come up?"} (optional)`}
      </span>
      <div className={pick.pills} role="group" aria-labelledby={`${id}-label`}>
        {(correcting ? ANSWERS : answersFor(spoken))
          .filter((item) => !correcting || item.said !== "none")
          .map((item) => (
            <button
              key={item.said}
              type="button"
              className={pick.pill}
              aria-pressed={said === item.said}
              onClick={() =>
                change({
                  said: said === item.said && !correcting ? null : item.said,
                  text,
                })
              }
            >
              {item.label}
            </button>
          ))}
      </div>
      {open ? (
        <div className={styles.amount}>
          <input
            className={pick.input}
            aria-label={said === "quoted" ? "What you quoted" : "Their budget"}
            aria-describedby={`${id}-back`}
            autoComplete="off"
            enterKeyHint="done"
            placeholder="50k, 2.5 lakh, 1 cr"
            maxLength={PRICE_TEXT_MAX}
            value={text}
            onChange={(event) => change({ said, text: event.target.value })}
          />
          <div className={styles.back} id={`${id}-back`} aria-live="polite">
            {bare ? (
              unitChoices(bare).map((unit) => (
                <button
                  key={unit.label}
                  type="button"
                  className={styles.unit}
                  aria-label={unit.text}
                  onClick={() => change({ said, text: unit.text })}
                >
                  {unit.label}
                </button>
              ))
            ) : amount !== null ? (
              <strong>{readBack(amount)}</strong>
            ) : typedWords(text) ? (
              "Kept as you wrote it"
            ) : null}
          </div>
        </div>
      ) : null}
      {offers.map((item) => (
        <button
          key={`${item.said}-${item.amount}`}
          type="button"
          className={styles.heard}
          data-sx-feature="after_call_price_heard"
          onClick={() =>
            change({ said: item.said, text: priceWords(item.amount) })
          }
        >
          <strong>
            {item.said === "quoted" ? "Use quoted" : "Use budget"}{" "}
            {priceWords(item.amount)}
          </strong>
          <span>“{item.quote}”</span>
        </button>
      ))}
    </div>
  );
}
