"use client";
import {
  ArrowRight,
  Check,
  Copy,
  Mic,
  RotateCcw,
  Send,
  Sparkles,
  X,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { haptic } from "../ui/haptics";
import { PRACTISE } from "./practise";
import { LessonVideo } from "./lesson-video";
import { go } from "./nav";
import chat from "./chat.module.css";
import css from "./answer-cards.module.css";

/**
 * The cards an answer can end with: one big idea, big words, at most two
 * buttons, and the main one goes on with the talk (OpenAI's Apps SDK
 * guidelines ask the same of a card in a chat). The server has checked every
 * value (ask_dipak/blocks.py) and readBlock checks it again; the sums are
 * done here, never by the model.
 */
export type Message = { title?: string; text: string };
export type Cards = {
  title?: string;
  cards: { title: string; text: string }[];
};
export type Objection = { objection: string; answer: string; why?: string };
export type Price = {
  title?: string;
  price?: number;
  discount?: number;
  months?: number;
};
export type Lesson = { id: string; title: string };
export type Quiz = {
  title?: string;
  questions: {
    question: string;
    options: { text: string; correct?: boolean; why?: string }[];
  }[];
};
export type Table = {
  title?: string;
  columns: string[];
  rows: { label: string; cells: string[] }[];
};
type Ask = (text: string) => void;

function Card({
  kind,
  label,
  children,
}: {
  kind: string;
  label?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className={css.card} data-block={kind}>
      {label && <p className={css.label}>{label}</p>}
      {children}
    </div>
  );
}

/** Copies, says so for a moment. */
function useCopy() {
  const [copied, setCopied] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = (text: string) =>
    void navigator.clipboard
      ?.writeText(text)
      .then(() => {
        haptic("success");
        setCopied(true);
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setCopied(false), 1600);
      })
      .catch(() => haptic("error"));
  return [copied, copy] as const;
}

const CopySign = ({ copied }: { copied: boolean }) =>
  copied ? (
    <Check size={20} aria-hidden="true" />
  ) : (
    <Copy size={20} aria-hidden="true" />
  );

/* ── A message to a lead: tap a blank, fill it, send it ─────────────────── */

const BLANK = /\[([^[\]\n]{1,24})\]/g;
/** What clings to a blank ("[day]?"), so that no line starts with a "?". */
const CLINGS = /^[^\s[]{1,3}(?=\s|$)/;

export function MessageCard({ value }: { value: Message }) {
  const [filled, setFilled] = useState<Readonly<Record<string, string>>>({});
  const [copied, copy] = useCopy();
  const root = useRef<HTMLDivElement>(null);
  const parts = value.text.split(BLANK);
  const ready = parts
    .map((part, index) =>
      index % 2 ? filled[part]?.trim() || `[${part}]` : part,
    )
    .join("");
  /** The first blank still open, if any, takes the finger instead. */
  const open = () => {
    const blank = [
      ...(root.current?.querySelectorAll<HTMLInputElement>("input") ?? []),
    ].find((input) => !input.value.trim());
    blank?.focus();
    return Boolean(blank);
  };
  return (
    <Card kind="message" label={value.title ?? "Your message"}>
      <div ref={root} className={css.letter}>
        {parts.map((part, index) =>
          index % 2 ? (
            <span key={index} className={css.blank}>
              <input
                data-sx-feature="askdipak_card_message_blank"
                aria-label={part}
                placeholder={part}
                value={filled[part] ?? ""}
                maxLength={60}
                autoComplete="off"
                enterKeyHint="done"
                style={{
                  width: `calc(${Math.max(2, Math.min(24, (filled[part] || part).length)) + 1}ch + 20px)`,
                }}
                onChange={(event) =>
                  setFilled({ ...filled, [part]: event.target.value })
                }
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !open())
                    event.currentTarget.blur();
                }}
              />
              {CLINGS.exec(parts[index + 1])?.[0]}
            </span>
          ) : index ? (
            part.replace(CLINGS, "")
          ) : (
            part
          ),
        )}
      </div>
      <div className={css.actions}>
        <a
          data-sx-feature="askdipak_card_message_whatsapp"
          className={css.go}
          href={`https://wa.me/?text=${encodeURIComponent(ready)}`}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(event) => {
            if (open()) event.preventDefault();
            else haptic("tap");
          }}
        >
          <Send size={18} aria-hidden="true" />
          Send on WhatsApp
        </a>
        <button
          data-sx-feature="askdipak_card_message_copy"
          type="button"
          className={css.round}
          aria-label={copied ? "Copied" : "Copy the message"}
          onClick={() => copy(ready)}
        >
          <CopySign copied={copied} />
        </button>
      </div>
    </Card>
  );
}

/* ── Steps, one card at a time ──────────────────────────────────────────── */

export function StepCards({ value, onAsk }: { value: Cards; onAsk?: Ask }) {
  const [at, setAt] = useState(0);
  const track = useRef<HTMLOListElement>(null);
  const last = value.cards.length - 1;
  const show = (index: number) => {
    const card = track.current?.children[index] as HTMLElement | undefined;
    if (!card || !track.current) return;
    haptic("tap");
    track.current.scrollTo?.({
      left: card.offsetLeft - track.current.offsetLeft - 20,
      behavior: matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "auto"
        : "smooth",
    });
    setAt(index);
  };
  /** A finger's swipe: the card nearest the start is the one shown. */
  const settle = () => {
    const row = track.current;
    if (!row) return;
    const cards = [...row.children] as HTMLElement[];
    const end = row.scrollLeft + row.clientWidth >= row.scrollWidth - 4;
    const start = row.scrollLeft + row.offsetLeft + 20;
    const near = cards.reduce(
      (best, card, index) =>
        Math.abs(card.offsetLeft - start) <
        Math.abs(cards[best].offsetLeft - start)
          ? index
          : best,
      0,
    );
    setAt(end && row.scrollLeft > 4 ? Math.max(near, at) : near);
  };
  return (
    <div className={css.deck} data-block="cards">
      <p className={css.label}>
        {value.title ?? "Step by step"}
        <span>
          {at + 1} of {last + 1}
        </span>
      </p>
      <ol
        ref={track}
        className={css.track}
        tabIndex={0}
        aria-label={value.title ?? "Step by step"}
        onScroll={settle}
      >
        {value.cards.map((card, index) => (
          <li
            key={index}
            className={css.step}
            aria-current={index === at ? "step" : undefined}
          >
            <b aria-hidden="true">{index + 1}</b>
            <strong>{card.title}</strong>
            <span>{card.text}</span>
          </li>
        ))}
      </ol>
      <div className={css.actions}>
        {at < last || !onAsk ? (
          <button
            data-sx-feature="askdipak_card_steps_next"
            type="button"
            className={css.go}
            onClick={() => show(at < last ? at + 1 : 0)}
          >
            {at < last ? "Next step" : "From the start"}
            {at < last ? (
              <ArrowRight size={18} aria-hidden="true" />
            ) : (
              <RotateCcw size={18} aria-hidden="true" />
            )}
          </button>
        ) : (
          <button
            data-sx-feature="askdipak_card_steps_practise"
            type="button"
            className={css.go}
            onClick={() => {
              haptic("tap");
              onAsk(PRACTISE);
            }}
          >
            <Mic size={18} aria-hidden="true" />
            Practise it
          </button>
        )}
      </div>
    </div>
  );
}

/* ── One objection and what to say ──────────────────────────────────────── */

const unquoted = (text: string) => text.replace(/^[“”"'‘’]+|[“”"'‘’]+$/g, "");

export function ObjectionCard({
  value,
  onAsk,
}: {
  value: Objection;
  onAsk?: Ask;
}) {
  const [copied, copy] = useCopy();
  return (
    <Card kind="objection" label="They say">
      <p className={css.big}>“{unquoted(value.objection)}”</p>
      <p className={css.label}>You say</p>
      <p className={css.say}>{value.answer}</p>
      {value.why && <p className={css.quiet}>{value.why}</p>}
      <div className={css.actions}>
        <button
          data-sx-feature="askdipak_card_objection_practise"
          type="button"
          className={css.go}
          disabled={!onAsk}
          onClick={() => {
            haptic("tap");
            onAsk?.(`${PRACTISE} Start with: “${unquoted(value.objection)}”`);
          }}
        >
          <Mic size={18} aria-hidden="true" />
          Practise this
        </button>
        <button
          data-sx-feature="askdipak_card_objection_copy"
          type="button"
          className={css.round}
          aria-label={copied ? "Copied" : "Copy what to say"}
          onClick={() => copy(value.answer)}
        >
          <CopySign copied={copied} />
        </button>
      </div>
    </Card>
  );
}

/* ── Price, discount, instalments ───────────────────────────────────────── */

const rupees = (value: number) => `₹${value.toLocaleString("en-IN")}`;

/** Whole rupees; the last instalment carries what does not divide. */
export function priceSum(price: number, discount: number, months: number) {
  const total = Math.round((price * (100 - discount)) / 100);
  const each = Math.floor(total / months);
  return { total, off: price - total, each, last: total - each * (months - 1) };
}

function Slide({
  name,
  shown,
  value,
  min,
  max,
  feature,
  onChange,
}: {
  name: string;
  shown: string;
  value: number;
  min: number;
  max: number;
  feature: string;
  onChange: (value: number) => void;
}) {
  return (
    <label className={css.slide}>
      <span>
        {name}
        <b>{shown}</b>
      </span>
      <input
        data-sx-feature={feature}
        type="range"
        min={min}
        max={max}
        value={value}
        aria-valuetext={shown}
        style={
          {
            "--at": `${((value - min) / (max - min)) * 100}%`,
          } as React.CSSProperties
        }
        onChange={(event) => onChange(Number(event.target.value))}
      />
    </label>
  );
}

export function PriceCard({ value, onAsk }: { value: Price; onAsk?: Ask }) {
  // Whole rupees, as the field takes them.
  const [price, setPrice] = useState(Math.round(value.price ?? 0));
  const [discount, setDiscount] = useState(value.discount ?? 0);
  const [months, setMonths] = useState(value.months ?? 1);
  const field = useRef<HTMLInputElement>(null);
  const sum = priceSum(price, discount, months);
  const shown = rupees(months > 1 ? sum.each : sum.total);
  const offer =
    months > 1 && sum.last !== sum.each
      ? `${months - 1} × ${rupees(sum.each)}, last ${rupees(sum.last)}`
      : null;
  return (
    <Card kind="price" label={value.title ?? "Your offer"}>
      <p
        className={css.figure}
        role="status"
        data-long={shown.length > 10 || undefined}
      >
        {shown}
        <span>{months > 1 ? "a month" : "to pay"}</span>
      </p>
      {price > 0 && (
        <p className={css.quiet}>
          {offer ?? `${rupees(sum.total)} in all`}
          {sum.off > 0 && ` · ${rupees(sum.off)} off`}
        </p>
      )}
      <label className={css.amount}>
        <span>Full price</span>
        <input
          data-sx-feature="askdipak_card_price_amount"
          ref={field}
          inputMode="numeric"
          autoComplete="off"
          placeholder="Your price"
          value={price ? price.toLocaleString("en-IN") : ""}
          onChange={(event) =>
            setPrice(Number(event.target.value.replace(/\D/g, "").slice(0, 10)))
          }
        />
      </label>
      <Slide
        name="Discount"
        shown={`${discount}%`}
        value={discount}
        min={0}
        max={50}
        feature="askdipak_card_price_discount"
        onChange={setDiscount}
      />
      <Slide
        name="Instalments"
        shown={months > 1 ? `${months} months` : "One payment"}
        value={months}
        min={1}
        max={Math.max(24, value.months ?? 1)}
        feature="askdipak_card_price_months"
        onChange={setMonths}
      />
      <div className={css.actions}>
        <button
          data-sx-feature="askdipak_card_price_write"
          type="button"
          className={css.go}
          disabled={!onAsk}
          onClick={() => {
            haptic("tap");
            if (!price) {
              field.current?.focus();
              return;
            }
            onAsk?.(
              `Write a short message with this offer: full price ${rupees(price)}` +
                (discount
                  ? `, ${discount}% off, so ${rupees(sum.total)}`
                  : "") +
                (months > 1
                  ? `, in ${months} monthly instalments (${offer ?? `${rupees(sum.each)} each`}).`
                  : ", in one payment."),
            );
          }}
        >
          <Sparkles size={18} aria-hidden="true" />
          Write the message
        </button>
      </div>
    </Card>
  );
}

/* ── One of Dipak's lessons ─────────────────────────────────────────────── */

export function LessonCard({ value }: { value: Lesson }) {
  return (
    <Card kind="lesson" label="Dipak’s lesson">
      <p className={css.big}>{value.title}</p>
      {/* Draws only when the lesson has an approved video. */}
      <LessonVideo id={value.id} />
      <div className={css.actions}>
        <button
          data-sx-feature="askdipak_card_lesson_open"
          type="button"
          className={css.go}
          onClick={() => {
            haptic("tap");
            go({ kind: "lesson", id: value.id });
          }}
        >
          Open the lesson
          <ArrowRight size={18} aria-hidden="true" />
        </button>
      </div>
    </Card>
  );
}

/* ── A short test with a score ──────────────────────────────────────────── */

export function QuizCard({ value, onAsk }: { value: Quiz; onAsk?: Ask }) {
  const [picks, setPicks] = useState<readonly number[]>([]);
  const [at, setAt] = useState(0);
  const count = value.questions.length;
  const right = (index: number) =>
    value.questions[index].options[picks[index]]?.correct === true;
  if (at === count) {
    const missed = value.questions.filter((_, index) => !right(index));
    const score = count - missed.length;
    return (
      <Card kind="quiz" label={value.title ?? "Your score"}>
        <p className={css.figure} role="status">
          {score}/{count}
          <span>{missed.length ? "right" : "all right"}</span>
        </p>
        <div className={css.actions}>
          <button
            data-sx-feature="askdipak_card_quiz_ask"
            type="button"
            className={css.go}
            disabled={!onAsk}
            onClick={() => {
              haptic("tap");
              onAsk?.(
                missed.length
                  ? `I got ${score} of ${count} right. Teach me this one: ${missed[0].question}`
                  : `I got all ${count} right. Give me a harder test.`,
              );
            }}
          >
            <Sparkles size={18} aria-hidden="true" />
            {missed.length ? "Teach me what I missed" : "A harder one"}
          </button>
          <button
            data-sx-feature="askdipak_card_quiz_again"
            type="button"
            className={css.round}
            aria-label="Take it again"
            onClick={() => {
              haptic("tap");
              setPicks([]);
              setAt(0);
            }}
          >
            <RotateCcw size={20} aria-hidden="true" />
          </button>
        </div>
      </Card>
    );
  }
  const { question, options } = value.questions[at];
  const picked = picks[at] ?? null;
  return (
    <Card
      kind="quiz"
      label={
        <>
          {value.title ?? "Quick test"}
          <span>
            {at + 1} of {count}
          </span>
        </>
      }
    >
      <p className={css.big}>{question}</p>
      <div className={chat.choiceList} role="group" aria-label={question}>
        {options.map((option, index) => {
          const state =
            picked === null
              ? undefined
              : option.correct
                ? "right"
                : picked === index
                  ? "wrong"
                  : "rest";
          return (
            <button
              data-sx-feature="askdipak_card_quiz_option"
              key={index}
              type="button"
              className={chat.choice}
              data-state={state}
              aria-pressed={picked === index}
              disabled={picked !== null}
              onClick={() => {
                haptic(option.correct ? "success" : "warning");
                setPicks([...picks.slice(0, at), index]);
              }}
            >
              <span>{option.text}</span>
              {state === "right" && <Check size={20} aria-label="Right" />}
              {state === "wrong" && <X size={20} aria-label="Not this one" />}
            </button>
          );
        })}
      </div>
      {picked !== null && (
        <>
          <p className={css.quiet} role="status">
            {options[picked].why ??
              options.find((option) => option.correct)?.why ??
              (right(at) ? "Right." : "Not quite.")}
          </p>
          <div className={css.actions}>
            <button
              data-sx-feature="askdipak_card_quiz_next"
              type="button"
              className={css.go}
              onClick={() => {
                haptic("tap");
                setAt(at + 1);
              }}
            >
              {at + 1 < count ? "Next question" : "See my score"}
              <ArrowRight size={18} aria-hidden="true" />
            </button>
          </div>
        </>
      )}
    </Card>
  );
}

/* ── Two or three things side by side ───────────────────────────────────── */

export function TableCard({ value }: { value: Table }) {
  return (
    <Card kind="table" label={value.title}>
      <table className={css.table} data-columns={value.columns.length}>
        <thead>
          <tr>
            {value.columns.map((column, index) => (
              <th key={index} scope="col">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        {value.rows.map((row, index) => (
          <tbody key={index}>
            <tr>
              <th scope="rowgroup" colSpan={value.columns.length}>
                {row.label}
              </th>
            </tr>
            <tr>
              {row.cells.map((cell, inner) => (
                <td key={inner}>{cell}</td>
              ))}
            </tr>
          </tbody>
        ))}
      </table>
    </Card>
  );
}
