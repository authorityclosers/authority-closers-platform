"use client";

/** One card each: what the company does, its price, its hours, its place and
 *  where a chat should lead. */
import { ChevronRight, Clock, Plus } from "lucide-react";
import {
  useState,
  type CSSProperties,
  type FormEvent,
  type ReactNode,
} from "react";

import { haptic } from "../../ui/haptics";
import type { Count } from "../../welcome/company/company-client";
import flow from "../../welcome/company/company-flow.module.css";
import {
  Heading,
  once,
  Turning,
  type Head,
} from "../../welcome/company/company-screens";
import { emptyPrice, priceOf, type Price } from "../../welcome/company/price";
import { PriceScreen } from "../../welcome/company/price-screen";
import type {
  CardValue,
  Hours,
  NextStep,
  PriceLine,
  TrainingCard,
} from "../client";
import styles from "../training.module.css";
import {
  clockWords,
  DAYS,
  FIRST_MINUTE,
  HALF_HOUR,
  LAST_MINUTE,
  lowestLine,
  minutesOf,
  moveHours,
  spanWords,
  sumWords,
} from "../words";

/** What stands on a card now, also when we only found it. */
export const valueOf = (card: TrainingCard): CardValue | null =>
  card.value ??
  (typeof card.found?.value === "object" ? card.found.value : null) ??
  null;

/** Words the company wrote elsewhere: they stand as they are, and nothing
 *  picked here takes their place unasked. */
export const ownWords = (card: TrainingCard): string | null =>
  card.found
    ? valueOf(card)?.keep
      ? card.found.words
      : null
    : card.state === "done" && !card.value
      ? card.words || null
      : null;

export type Save = (value: CardValue, words: string) => void;
type Parts = Readonly<{
  card: TrainingCard;
  /** The question on its paper card. */
  question: ReactNode;
  busy: boolean;
  save: Save;
}>;

function Row({
  title,
  small,
  busy,
  onTap,
  feature = "ai_training_pick",
}: {
  title: string;
  small?: string | null;
  busy: boolean;
  onTap: () => void;
  feature?: string;
}) {
  return (
    <li>
      <button
        data-sx-feature={feature}
        data-sx-kind="change"
        type="button"
        className={`${flow.row} ${styles.row}`}
        disabled={busy}
        onClick={once(onTap)}
      >
        <span>
          <strong>{title}</strong>
          {small ? <small>{small}</small> : null}
        </span>
        <ChevronRight size={22} aria-hidden="true" />
      </button>
    </li>
  );
}

export function OffersScreen({ card, question, busy, save }: Parts) {
  const first = valueOf(card)?.offers ?? [];
  const [picked, setPicked] = useState<readonly string[]>(first);
  const [own, setOwn] = useState<readonly string[]>(
    first.filter((offer) => !card.choices?.offers?.includes(offer)),
  );
  const [adding, setAdding] = useState(false);
  const [text, setText] = useState("");
  const offers = [...(card.choices?.offers ?? []), ...own];
  const full = picked.length >= 12;
  const add = (event?: FormEvent) => {
    event?.preventDefault();
    const words = text.trim().replace(/\s+/g, " ");
    setText("");
    setAdding(false);
    if (!words) return;
    const there = offers.find(
      (offer) => offer.toLowerCase() === words.toLowerCase(),
    );
    if (!there) setOwn([...own, words]);
    if (!picked.includes(there ?? words) && !full)
      setPicked([...picked, there ?? words]);
  };
  return (
    <>
      {question}
      <ul className={styles.offers} aria-label="What you do">
        {offers.map((offer) => (
          <li key={offer}>
            <button
              data-sx-feature="ai_training_offer"
              data-sx-kind="change"
              type="button"
              aria-pressed={picked.includes(offer)}
              disabled={busy || (full && !picked.includes(offer))}
              onClick={() => {
                haptic("tap");
                setPicked(
                  picked.includes(offer)
                    ? picked.filter((each) => each !== offer)
                    : [...picked, offer],
                );
              }}
            >
              {offer}
            </button>
          </li>
        ))}
        <li data-wide={adding || offers.length % 2 === 0 || undefined}>
          {adding ? (
            <form onSubmit={add}>
              <input
                data-sx-feature="ai_training_offer_words"
                autoFocus
                className={`${flow.field} ${styles.field}`}
                value={text}
                maxLength={60}
                aria-label="What else do you do?"
                placeholder="What else do you do?"
                enterKeyHint="done"
                autoComplete="off"
                onChange={(event) => setText(event.target.value)}
                onBlur={() => add()}
              />
            </form>
          ) : (
            <button
              data-sx-feature="ai_training_offer_add"
              type="button"
              data-add=""
              disabled={busy || full}
              onClick={() => setAdding(true)}
            >
              <Plus size={20} strokeWidth={2.4} aria-hidden="true" />
              Add
            </button>
          )}
        </li>
      </ul>
      <button
        data-sx-feature="ai_training_offers_save"
        data-sx-kind="submit"
        type="button"
        className={`${flow.primary} ${styles.last}`}
        disabled={busy || !picked.length}
        onClick={once(() => save({ offers: picked }, picked.join(", ")))}
      >
        {busy ? <Turning /> : null}
        Next
      </button>
    </>
  );
}

const AMOUNT = "Tell the price";

/** How the price is told: the whole of it, only "from", or by a person. */
export function PriceWays({
  card,
  question,
  busy,
  save,
  onPad,
}: Parts & { onPad: () => void }) {
  const value = valueOf(card);
  const lines = value?.tell === false ? [] : (value?.lines ?? []);
  const least = lowestLine(lines);
  const from = least ? sumWords(least.low, null, least.count) : "";
  const own = ownWords(card);
  return (
    <>
      {question}
      <ul className={flow.rows} style={{ "--of": 3 } as CSSProperties}>
        <Row
          title={AMOUNT}
          small={spanWords(lines) || own}
          busy={busy}
          onTap={() =>
            lines.length
              ? save({ tell: true, from: false, lines }, spanWords(lines))
              : own
                ? save({ keep: true }, own)
                : onPad()
          }
        />
        {least ? (
          <Row
            title={`Only say “from ${from}”`}
            busy={busy}
            onTap={() =>
              save({ tell: true, from: true, lines }, `From ${from}`)
            }
          />
        ) : null}
        <Row
          title="A person tells it"
          busy={busy}
          onTap={() => save({ tell: false }, "A person tells it")}
        />
      </ul>
      {lines.length || own ? (
        <button
          data-sx-feature="ai_training_price_change"
          type="button"
          className={`${styles.plain} ${styles.middle}`}
          disabled={busy}
          onClick={onPad}
        >
          Change the price
        </button>
      ) : null}
    </>
  );
}

/** The price pad, once for each product of three at most. */
export function PricePad({
  card,
  at,
  said,
  busy,
  onSaid,
  ...head
}: Head & {
  card: TrainingCard;
  /** Which product this is. */
  at: number;
  said: readonly PriceLine[];
  busy: boolean;
  /** Null: this one was skipped. */
  onSaid: (line: PriceLine | null, name: string) => void;
}) {
  const products = card.choices?.products ?? [];
  const several = products.length > 1;
  const name = several ? (products[at] ?? "") : "";
  const counts = card.choices?.counts ?? ["once"];
  const lines = [...said, ...(valueOf(card)?.lines ?? [])];
  const known = lines.find((line) => line.name === name);
  const [price, setPrice] = useState<Price>(
    known
      ? priceOf(known.low, known.high)
      : emptyPrice(card.choices?.unit ?? null),
  );
  const [count, setCount] = useState<Count>(
    known && counts.includes(known.count) ? known.count : counts[0],
  );
  return (
    <>
      <PriceScreen
        {...head}
        ask={name ? `How much is ${name}?` : "How much is it?"}
        price={price}
        counts={counts}
        count={count}
        busy={busy}
        saving={busy}
        talk={null}
        onPrice={setPrice}
        onCount={setCount}
        onDone={(body) =>
          onSaid(
            {
              name,
              low: body.low,
              high: body.high ?? null,
              count: body.count,
            },
            name,
          )
        }
      />
      {several ? (
        <button
          data-sx-feature="ai_training_price_skip"
          type="button"
          className={`${styles.plain} ${styles.middle}`}
          disabled={busy}
          onClick={once(() => onSaid(null, name))}
        >
          Skip
        </button>
      ) : null}
    </>
  );
}

const USUAL: Hours = { days: [0, 1, 2, 3, 4, 5], start: "10:00", end: "19:00" };

export function HoursScreen({
  card,
  question,
  busy,
  save,
  wordsOf,
}: Parts & { wordsOf: (hours: Hours) => string }) {
  const value = valueOf(card);
  const known = value?.start ? value : card.choices;
  const own = value?.appointment ? "By appointment" : ownWords(card);
  const [asIs, setAsIs] = useState(own !== null);
  const [hours, setHours] = useState<Hours>({
    days: known?.days ?? USUAL.days,
    start: known?.start ?? USUAL.start,
    end: known?.end ?? USUAL.end,
  });
  const [touched, setTouched] = useState(false);
  const change = (next: Partial<Hours>) => {
    setTouched(true);
    setHours({ ...hours, ...next });
  };
  const at = (time: string) =>
    (minutesOf(time) - FIRST_MINUTE) / (LAST_MINUTE - FIRST_MINUTE);
  const sides = [
    ["start", "Opens"],
    ["end", "Closes"],
  ] as const;
  if (asIs && own)
    return (
      <>
        {question}
        <button
          data-sx-feature="ai_training_hours_keep"
          data-sx-kind="submit"
          type="button"
          className={flow.primary}
          disabled={busy}
          onClick={once(() =>
            save(
              value?.appointment ? { appointment: true } : { keep: true },
              own,
            ),
          )}
        >
          {busy ? <Turning /> : null}
          That’s right
        </button>
        <div className={flow.below}>
          <button
            data-sx-feature="ai_training_hours_change"
            type="button"
            className={flow.quiet}
            disabled={busy}
            onClick={() => setAsIs(false)}
          >
            Change
          </button>
        </div>
      </>
    );
  return (
    <>
      {question}
      <div className={flow.plate}>
        <span className={flow.line}>
          <span className={flow.sum} role="status">
            {sides.map(([side], index) => {
              const [time, half] = clockWords(minutesOf(hours[side]));
              return (
                <span key={side} className={styles.time}>
                  {index ? <i>to</i> : null}
                  <b>{time}</b>
                  <small>{half}</small>
                </span>
              );
            })}
          </span>
        </span>
        <Clock size={24} strokeWidth={2.1} aria-hidden="true" />
      </div>
      <div
        className={styles.slide}
        style={
          { "--a": at(hours.start), "--b": at(hours.end) } as CSSProperties
        }
      >
        <span aria-hidden="true" />
        {sides.map(([side, name]) => (
          <input
            key={side}
            data-sx-feature="ai_training_hours_slide"
            type="range"
            min={FIRST_MINUTE}
            max={LAST_MINUTE}
            step={HALF_HOUR}
            value={minutesOf(hours[side])}
            disabled={busy}
            aria-label={name}
            aria-valuetext={clockWords(minutesOf(hours[side])).join(" ")}
            onChange={(event) =>
              change(moveHours(hours, side, Number(event.target.value)))
            }
          />
        ))}
      </div>
      <div className={styles.days} role="group" aria-label="Days">
        {DAYS.map((day, index) => {
          const on = hours.days.includes(index);
          return (
            <button
              key={day}
              data-sx-feature="ai_training_hours_day"
              data-sx-kind="change"
              type="button"
              aria-label={day}
              aria-pressed={on}
              disabled={busy}
              onClick={() => {
                haptic("tap");
                change({
                  days: on
                    ? hours.days.filter((each) => each !== index)
                    : [...hours.days, index].sort((a, b) => a - b),
                });
              }}
            >
              {day[0]}
            </button>
          );
        })}
      </div>
      <button
        data-sx-feature="ai_training_hours_save"
        data-sx-kind="submit"
        type="button"
        className={`${flow.primary} ${styles.last}`}
        disabled={busy || !hours.days.length}
        onClick={once(() => save(hours, wordsOf(hours)))}
      >
        {busy ? <Turning /> : null}
        {value?.start && !touched ? "That’s right" : "Next"}
      </button>
      <button
        data-sx-feature="ai_training_hours_appointment"
        data-sx-kind="change"
        type="button"
        className={`${styles.plain} ${styles.middle}`}
        disabled={busy}
        onClick={once(() => save({ appointment: true }, "By appointment"))}
      >
        By appointment
      </button>
    </>
  );
}

export function PlaceScreen({ card, question, busy, save }: Parts) {
  const value = valueOf(card);
  const known = value?.place ?? card.choices?.place ?? "";
  const [open, setOpen] = useState<"here" | "we_come" | null>(null);
  const [text, setText] = useState("");
  const begin = (kind: "here" | "we_come") => {
    setText(kind === "here" ? known : (value?.areas ?? ""));
    setOpen(kind);
  };
  if (open) {
    const words = text.trim();
    return (
      <form
        className={flow.form}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (!words) return;
          if (open === "here")
            save({ kind: open, place: words, areas: null }, words);
          else
            save(
              { kind: open, place: null, areas: words },
              `We come to ${words}`,
            );
        }}
      >
        {question}
        <input
          data-sx-feature="ai_training_place_words"
          autoFocus
          className={`${flow.field} ${styles.field}`}
          value={text}
          maxLength={200}
          autoComplete={open === "here" ? "street-address" : "off"}
          enterKeyHint="done"
          aria-label={open === "here" ? "Your address" : "Which areas?"}
          placeholder={open === "here" ? "Your address" : "Which areas?"}
          readOnly={busy}
          onChange={(event) => setText(event.target.value)}
        />
        <button
          data-sx-feature="ai_training_place_save"
          data-sx-kind="submit"
          type="submit"
          className={flow.primary}
          disabled={busy || !words}
        >
          {busy ? <Turning /> : null}
          Next
        </button>
        <button
          data-sx-feature="ai_training_place_other"
          type="button"
          className={`${styles.plain} ${styles.middle}`}
          disabled={busy}
          onClick={() => setOpen(null)}
        >
          Something else
        </button>
      </form>
    );
  }
  return (
    <>
      {question}
      <ul className={flow.rows} style={{ "--of": 3 } as CSSProperties}>
        <Row
          title="At our place"
          small={known || null}
          busy={busy}
          onTap={() =>
            known
              ? save({ kind: "here", place: known, areas: null }, known)
              : begin("here")
          }
        />
        <Row
          title="We come to them"
          small={value?.areas}
          busy={busy}
          onTap={() => begin("we_come")}
        />
        <Row
          title="Only online"
          busy={busy}
          onTap={() =>
            save({ kind: "online", place: null, areas: null }, "Only online")
          }
        />
      </ul>
      {known ? (
        <button
          data-sx-feature="ai_training_place_change"
          type="button"
          className={`${styles.plain} ${styles.middle}`}
          disabled={busy}
          onClick={() => begin("here")}
        >
          Change the address
        </button>
      ) : null}
    </>
  );
}

export function NextScreen({
  card,
  busy,
  save,
  taken,
  ...head
}: Head & Omit<Parts, "question"> & { taken: string | null }) {
  const steps = (card.choices?.steps ?? []).slice(0, 4);
  const on = taken ?? valueOf(card)?.step ?? null;
  return (
    <>
      <Heading {...head}>Where should it lead people?</Heading>
      <ul
        className={flow.rows}
        style={{ "--of": steps.length } as CSSProperties}
      >
        {steps.map(({ id, label }) => (
          <li key={id}>
            <button
              data-sx-feature="ai_training_next_step"
              data-sx-kind="change"
              type="button"
              className={`${flow.row} ${styles.row}`}
              aria-pressed={on === id}
              disabled={busy}
              onClick={once(() => save({ step: id as NextStep }, label))}
            >
              <strong>{label}</strong>
              {taken === id ? (
                <Turning />
              ) : (
                <ChevronRight size={22} aria-hidden="true" />
              )}
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
