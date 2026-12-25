"use client";

/**
 * What one sale is worth: one amount or a range, on keys of its own, so no
 * phone keyboard covers the question. A computer's keyboard types here too.
 */

import { Delete } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { haptic } from "../../ui/haptics";
import type { Count } from "./company-client";
import styles from "./company-flow.module.css";
import { Heading, Turning, type Head } from "./company-screens";
import {
  grouped,
  press,
  priceAnswer,
  priceWords,
  type Amount,
  type Key,
  type Price,
} from "./price";

const PAD: readonly (readonly [key: Key, label?: string])[] = [
  ["1"],
  ["2"],
  ["3"],
  ["lakh", "Lakh"],
  ["4"],
  ["5"],
  ["6"],
  ["crore", "Crore"],
  ["7"],
  ["8"],
  ["9"],
  ["to", "to"],
  ["."],
  ["0"],
  ["back"],
];
const COUNTS: Record<Count, string> = {
  once: "One time",
  month: "A month",
  year: "A year",
};
/** What a computer's keys mean here. */
const TYPED: Readonly<Record<string, Key>> = {
  Backspace: "back",
  "-": "to",
  l: "lakh",
  c: "crore",
  t: "to",
};

/** How far the amount steps down so that it stays on its line, 0 to 3: the
 *  room its figures and small words need on a 360 px phone. */
function fit({ low, high }: Price): number {
  const each = high ? [low, high] : [low];
  const figures = each.reduce(
    (sum, { digits }) => sum + grouped(digits).length * 0.62 + 0.2,
    1.1,
  );
  const units = each.filter(({ digits, unit }) => unit && digits).length;
  const size = [
    [30, 16],
    [21, 13],
    [16, 12],
  ].findIndex(
    ([px, small]) =>
      figures * px + units * small * 3.1 + (high ? small * 2 : 0) <= 288,
  );
  return size < 0 ? 3 : size;
}

export function PriceScreen({
  ask,
  price,
  counts,
  count,
  busy,
  saving,
  onPrice,
  onCount,
  onDone,
  talk,
  ...head
}: Head & {
  ask: string;
  price: Price;
  counts: readonly Count[];
  count: Count;
  busy: boolean;
  saving: boolean;
  onPrice: (price: Price) => void;
  onCount: (count: Count) => void;
  onDone: (body: { low: number; high?: number; count: Count }) => void;
  talk: ReactNode;
}) {
  const [wrong, setWrong] = useState("");
  const active = price.high ?? price.low;
  const body = priceAnswer(price, count);

  function tap(key: Key) {
    if (busy) return;
    setWrong("");
    onPrice(press(price, key));
  }
  function done() {
    if (busy || !body) return;
    if (typeof body === "string") {
      haptic("error");
      setWrong(body);
    } else onDone(body);
  }

  const latest = useRef({ tap, done });
  useEffect(() => {
    latest.current = { tap, done };
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      // A sheet over the pad has the keys.
      if (document.querySelector("dialog[open]")) return;
      const key = /^[0-9.]$/.test(event.key)
        ? (event.key as Key)
        : TYPED[event.key];
      if (key) {
        event.preventDefault();
        latest.current.tap(key);
      } else if (
        event.key === "Enter" &&
        !(event.target as Element | null)?.closest?.("button, a")
      )
        latest.current.done();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <>
      <Heading {...head}>{ask}</Heading>
      <div className={styles.plate} data-wrong={wrong ? "" : undefined}>
        <span aria-hidden="true" className={styles.line}>
          <span className={styles.sum} data-fit={fit(price)}>
            <i>₹</i>
            <Typed amount={price.low} active={!price.high} />
            {price.high ? (
              <>
                <small>to</small>
                <Typed amount={price.high} active />
              </>
            ) : null}
          </span>
        </span>
        <span className={styles.heard} role="status">
          {priceWords(price, count) || "No amount yet"}
        </span>
        {talk}
      </div>
      {wrong ? (
        <p className={styles.wrong} role="alert">
          {wrong}
        </p>
      ) : null}
      {counts.length > 1 ? (
        <div className={styles.counts} role="group" aria-label="How often">
          {counts.map((each) => (
            <button
              key={each}
              data-sx-feature="welcome_company_price_count"
              data-sx-kind="change"
              type="button"
              aria-pressed={each === count}
              disabled={busy}
              onClick={() => onCount(each)}
            >
              {COUNTS[each]}
            </button>
          ))}
        </div>
      ) : null}
      {/* A click leaves the focus where it was: Enter goes on, and does not
          press the last key again. */}
      <div
        className={styles.pad}
        role="group"
        aria-label="Amount"
        onMouseDown={(event) => event.preventDefault()}
      >
        {PAD.map(([key, label]) => {
          const unit = key === "lakh" || key === "crore";
          return (
            <button
              key={key}
              data-sx-feature="welcome_company_price_key"
              type="button"
              data-word={label ? "" : undefined}
              aria-label={
                key === "back" ? "Delete" : key === "." ? "Point" : undefined
              }
              aria-pressed={unit ? active.unit === key : undefined}
              disabled={
                (key === "." && press(price, key) === price) ||
                (key === "to" && (!!price.high || !body))
              }
              onClick={() => tap(key)}
            >
              {key === "back" ? (
                <Delete size={24} strokeWidth={1.9} aria-hidden="true" />
              ) : (
                (label ?? key)
              )}
            </button>
          );
        })}
        <button
          data-sx-feature="welcome_company_price_save"
          data-sx-kind="submit"
          type="button"
          data-next=""
          disabled={busy || !body}
          onClick={done}
        >
          {saving ? <Turning /> : "Next"}
        </button>
      </div>
    </>
  );
}

function Typed({ amount, active }: { amount: Amount; active: boolean }) {
  const { digits, unit } = amount;
  return (
    <span className={styles.amount}>
      {/* With no figure yet the line still has its height and its place. */}
      <b>{grouped(digits) || "\u200b"}</b>
      {active ? <span className={styles.caret} /> : null}
      {unit && (digits || active) ? <small>{unit}</small> : null}
    </span>
  );
}
