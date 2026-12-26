"use client";
import { Check, Copy, Sparkles, X } from "lucide-react";
import { useState } from "react";
import { haptic } from "../ui/haptics";
import {
  LessonCard,
  MessageCard,
  ObjectionCard,
  PriceCard,
  QuizCard,
  StepCards,
  TableCard,
  type Cards,
  type Lesson,
  type Message,
  type Objection,
  type Price,
  type Quiz,
  type Table,
} from "./answer-cards";
import css from "./chat.module.css";

/**
 * Interactive pieces inside an answer, the way ChatGPT and Claude now show
 * more than text (owner, 12 Dec 2026: "interactive UI ... baap level").
 * The model writes a fenced block, ```sx-<kind> with JSON inside; each kind
 * has a strict shape below. Anything that does not fit is shown as plain
 * text, never as HTML. Nothing here changes data: an action only asks, and
 * the server acts after the person's own Confirm.
 * The server checks each block before it is saved and says which there are
 * (packages/python/ac_platform/ask_dipak/blocks.py); steps, compare and
 * action stay for answers saved before it did.
 */
export type BlockKind =
  | "choices"
  | "message"
  | "cards"
  | "objection"
  | "price"
  | "lesson"
  | "quiz"
  | "table"
  | "script"
  | "steps"
  | "compare"
  | "action";

export type AskFn = (text: string) => void;

const str = (value: unknown, max = 600) =>
  typeof value === "string" && value.trim()
    ? value.trim().slice(0, max)
    : undefined;

type Choices = {
  question: string;
  options: { text: string; correct?: boolean; why?: string }[];
};
type Script = {
  title?: string;
  lines: { who: "you" | "buyer"; text: string }[];
};
const record = (value: unknown) =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const list = (value: unknown) => (Array.isArray(value) ? value : []);
const known = <T,>(items: readonly (T | undefined)[]) =>
  items.filter((item): item is T => item !== undefined);

function readOptions(value: unknown, most: number) {
  return known(
    list(value)
      .slice(0, most)
      .map((option) => {
        const item = record(option);
        const text =
          typeof option === "string" ? str(option, 200) : str(item.text, 200);
        return text
          ? {
              text,
              correct: item.correct === true ? true : undefined,
              why: str(item.why, 400),
            }
          : undefined;
      }),
  );
}

const within = (value: unknown, least: number, most: number) =>
  typeof value === "number" && value >= least && value <= most
    ? value
    : undefined;

type Steps = { title?: string; steps: string[] };
type Compare = { weak: string; better: string; why?: string };
type Action = { id: string; title: string; detail?: string; confirm?: string };

/** Read one block's JSON into its shape, or undefined when it does not fit. */
export function readBlock(kind: string, body: string) {
  let data: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(body);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return undefined;
    data = parsed as Record<string, unknown>;
  } catch {
    return undefined;
  }
  if (kind === "choices") {
    const question = str(data.question, 300);
    const options = readOptions(data.options, 5);
    return question && options.length >= 2
      ? { kind, value: { question, options } as Choices }
      : undefined;
  }
  if (kind === "message") {
    const text = str(data.text, 700);
    return text
      ? { kind, value: { title: str(data.title, 60), text } as Message }
      : undefined;
  }
  if (kind === "cards") {
    const cards = known(
      list(data.cards)
        .slice(0, 6)
        .map((card) => {
          const title = str(record(card).title, 60);
          const text = str(record(card).text, 220);
          return title && text ? { title, text } : undefined;
        }),
    );
    return cards.length >= 2
      ? { kind, value: { title: str(data.title, 60), cards } as Cards }
      : undefined;
  }
  if (kind === "objection") {
    const objection = str(data.objection, 160);
    const answer = str(data.answer, 420);
    return objection && answer
      ? {
          kind,
          value: { objection, answer, why: str(data.why, 200) } as Objection,
        }
      : undefined;
  }
  if (kind === "price")
    return {
      kind,
      value: {
        title: str(data.title, 60),
        price: within(data.price, 1, 1_000_000_000),
        discount: within(data.discount, 0, 50),
        months: Number.isInteger(data.months)
          ? within(data.months, 1, 60)
          : undefined,
      } as Price,
    };
  if (kind === "lesson") {
    const id = str(data.id, 12);
    const title = str(data.title, 200);
    return id && /^[A-Z0-9-]+$/.test(id) && title
      ? { kind, value: { id, title } as Lesson }
      : undefined;
  }
  if (kind === "quiz") {
    const questions = known(
      list(data.questions)
        .slice(0, 4)
        .map((item) => {
          const question = str(record(item).question, 160);
          const options = readOptions(record(item).options, 4);
          return question &&
            options.length >= 2 &&
            options.filter((option) => option.correct).length === 1
            ? { question, options }
            : undefined;
        }),
    );
    return questions.length >= 2
      ? { kind, value: { title: str(data.title, 60), questions } as Quiz }
      : undefined;
  }
  if (kind === "table") {
    const columns = known(
      list(data.columns)
        .slice(0, 3)
        .map((cell) => str(cell, 40)),
    );
    const rows = known(
      list(data.rows)
        .slice(0, 6)
        .map((row) => {
          const label = str(record(row).label, 40);
          const cells = known(
            list(record(row).cells).map((cell) => str(cell, 120)),
          );
          return label && cells.length === columns.length
            ? { label, cells }
            : undefined;
        }),
    );
    return columns.length >= 2 && rows.length
      ? { kind, value: { title: str(data.title, 60), columns, rows } as Table }
      : undefined;
  }
  if (kind === "script") {
    const lines = list(data.lines)
      .slice(0, 12)
      .map((line) => {
        const item = (line ?? {}) as Record<string, unknown>;
        const text = str(item.text, 400);
        const who = item.who === "buyer" ? "buyer" : "you";
        return text ? { who, text } : undefined;
      })
      .filter((line) => line !== undefined) as Script["lines"];
    return lines.length
      ? { kind, value: { title: str(data.title, 120), lines } as Script }
      : undefined;
  }
  if (kind === "steps") {
    const steps = list(data.steps)
      .slice(0, 8)
      .map((step) => str(step, 300))
      .filter((step) => step !== undefined);
    return steps.length
      ? { kind, value: { title: str(data.title, 120), steps } as Steps }
      : undefined;
  }
  if (kind === "compare") {
    const weak = str(data.weak, 400);
    const better = str(data.better, 400);
    return weak && better
      ? { kind, value: { weak, better, why: str(data.why, 400) } as Compare }
      : undefined;
  }
  if (kind === "action") {
    const id = str(data.id, 80);
    const title = str(data.title, 160);
    return id && /^[\w.:-]+$/.test(id) && title
      ? {
          kind,
          value: {
            id,
            title,
            detail: str(data.detail, 300),
            confirm: str(data.confirm, 40),
          } as Action,
        }
      : undefined;
  }
  return undefined;
}

export function AnswerBlock({
  kind,
  body,
  open,
  onAsk,
  answered,
}: {
  kind: string;
  body: string;
  /** Still arriving: show where it will be, not half a card. */
  open?: boolean;
  onAsk?: AskFn;
  /** What the person said next: a choice made earlier shows as made. */
  answered?: string;
}) {
  if (open)
    return (
      <span className={css.blockLoading} aria-label="Preparing" role="status">
        <Sparkles size={16} aria-hidden="true" />
        <span />
      </span>
    );
  const block = readBlock(kind, body);
  if (!block)
    return (
      <span className={css.mdPara} style={{ whiteSpace: "pre-line" }}>
        {plainBlock(body)}
      </span>
    );
  if (block.kind === "choices")
    return (
      <ChoicesCard
        value={block.value as Choices}
        onAsk={onAsk}
        answered={answered}
      />
    );
  if (block.kind === "message")
    return <MessageCard value={block.value as Message} />;
  if (block.kind === "cards")
    return <StepCards value={block.value as Cards} onAsk={onAsk} />;
  if (block.kind === "objection")
    return <ObjectionCard value={block.value as Objection} onAsk={onAsk} />;
  if (block.kind === "price")
    return <PriceCard value={block.value as Price} onAsk={onAsk} />;
  if (block.kind === "lesson")
    return <LessonCard value={block.value as Lesson} />;
  if (block.kind === "quiz")
    return <QuizCard value={block.value as Quiz} onAsk={onAsk} />;
  if (block.kind === "table") return <TableCard value={block.value as Table} />;
  if (block.kind === "script")
    return <ScriptCard value={block.value as Script} />;
  if (block.kind === "steps") return <StepsCard value={block.value as Steps} />;
  if (block.kind === "compare")
    return <CompareCard value={block.value as Compare} />;
  return <ActionCard value={block.value as Action} />;
}

/** The words of a block we don't know: a newer card still says its piece. */
export function plainBlock(body: string): string {
  const words = (value: unknown): string[] =>
    typeof value === "string"
      ? [value]
      : Array.isArray(value)
        ? value.flatMap(words)
        : value && typeof value === "object"
          ? Object.entries(value).flatMap(([key, item]) =>
              key === "id" || key === "who" ? [] : words(item),
            )
          : [];
  try {
    return words(JSON.parse(body)).join("\n");
  } catch {
    // Broken JSON: what stands in quotes, as the server reads it too.
    return body.includes("{")
      ? [...body.matchAll(/"((?:[^"\\]|\\.)*)"(\s*:)?/g)]
          .filter((match) => !match[2])
          .map((match) => match[1])
          .join("\n")
      : body;
  }
}

/** Whether an answer ends with a card: then the card says what to do next. */
export const endsWithCard = (text: string) =>
  /```sx-[\w-]+[^`]*```\s*$/.test(text);

/** An answer as plain words, for copying and reading aloud. */
export const plainAnswer = (text: string) =>
  text.replace(
    /```sx-[\w-]+[^\S\n]*\n?([\s\S]*?)(?:```|$)/g,
    (_, body: string) => plainBlock(body.trim()),
  );

function ChoicesCard({
  value,
  onAsk,
  answered,
}: {
  value: Choices;
  onAsk?: AskFn;
  answered?: string;
}) {
  const graded = value.options.some((option) => option.correct);
  // An answer is made once it is on its way, not on the tap: with "Not now"
  // in the iPhone's question, nothing was sent and all can be tapped again.
  const [tapped, setPicked] = useState<number | null>(null);
  const before = graded
    ? -1
    : value.options.findIndex((option) => option.text === answered);
  const picked = tapped ?? (before < 0 ? null : before);
  return (
    <span className={css.block} data-block="choices">
      <strong className={css.blockTitle}>{value.question}</strong>
      <span className={css.choiceList} role="group" aria-label={value.question}>
        {value.options.map((option, index) => {
          const chosen = picked === index;
          const state =
            picked === null || !graded
              ? chosen
                ? "chosen"
                : undefined
              : option.correct
                ? "right"
                : chosen
                  ? "wrong"
                  : "rest";
          return (
            <button
              data-sx-feature="askdipak_answer_blocks_picked"
              key={index}
              type="button"
              className={css.choice}
              data-state={state}
              aria-pressed={chosen}
              disabled={picked !== null || (!graded && !onAsk)}
              onClick={() => {
                if (graded) setPicked(index);
                haptic(
                  graded ? (option.correct ? "success" : "warning") : "tap",
                );
                // Ungraded: the pick is the person's answer; Dipak replies.
                if (!graded) onAsk?.(option.text);
              }}
            >
              <span>{option.text}</span>
              {(state === "right" || (chosen && !graded)) && (
                <Check size={20} aria-hidden="true" />
              )}
              {state === "wrong" && <X size={20} aria-hidden="true" />}
            </button>
          );
        })}
      </span>
      {picked !== null && graded && (
        <span className={css.choiceWhy} role="status">
          {value.options[picked].why ??
            value.options.find((option) => option.correct)?.why ??
            (value.options[picked].correct ? "Right." : "Not quite.")}
        </span>
      )}
    </span>
  );
}

function ScriptCard({ value }: { value: Script }) {
  const [copied, setCopied] = useState<number | "all" | null>(null);
  const copy = (text: string, which: number | "all") =>
    void navigator.clipboard
      ?.writeText(text)
      .then(() => {
        haptic("success");
        setCopied(which);
        window.setTimeout(() => setCopied(null), 1600);
      })
      .catch(() => haptic("error"));
  const yours = value.lines.filter((line) => line.who === "you");
  return (
    <span className={css.block} data-block="script">
      <span className={css.blockHead}>
        <strong className={css.blockTitle}>
          {value.title ?? "Say it like this"}
        </strong>
        {yours.length > 0 && (
          <button
            data-sx-feature="askdipak_script_copy_all"
            type="button"
            className={css.blockTool}
            onClick={() =>
              copy(yours.map((line) => line.text).join("\n"), "all")
            }
          >
            {copied === "all" ? <Check size={16} /> : <Copy size={16} />}
            {copied === "all" ? "Copied" : "Copy my lines"}
          </button>
        )}
      </span>
      {value.lines.map((line, index) => (
        <span key={index} className={css.scriptLine} data-who={line.who}>
          <small>{line.who === "you" ? "You" : "Buyer"}</small>
          <span>{line.text}</span>
          {line.who === "you" && (
            <button
              data-sx-feature="askdipak_script_copy_line"
              type="button"
              className={css.lineCopy}
              aria-label={copied === index ? "Copied" : "Copy this line"}
              onClick={() => copy(line.text, index)}
            >
              {copied === index ? <Check size={15} /> : <Copy size={15} />}
            </button>
          )}
        </span>
      ))}
    </span>
  );
}

function StepsCard({ value }: { value: Steps }) {
  const [done, setDone] = useState<ReadonlySet<number>>(new Set());
  return (
    <span className={css.block} data-block="steps">
      <span className={css.blockHead}>
        <strong className={css.blockTitle}>
          {value.title ?? "Your next call"}
        </strong>
        <small className={css.blockCount}>
          {done.size}/{value.steps.length}
        </small>
      </span>
      {value.steps.map((step, index) => {
        const ticked = done.has(index);
        return (
          <button
            data-sx-feature="askdipak_answer_blocks_step"
            key={index}
            type="button"
            role="checkbox"
            aria-checked={ticked}
            className={css.step}
            data-done={ticked || undefined}
            onClick={() => {
              haptic("tap");
              setDone((now) => {
                const next = new Set(now);
                if (next.has(index)) next.delete(index);
                else next.add(index);
                return next;
              });
            }}
          >
            <span className={css.stepBox} aria-hidden="true">
              {ticked && <Check size={14} strokeWidth={3} />}
            </span>
            <span>{step}</span>
          </button>
        );
      })}
    </span>
  );
}

function CompareCard({ value }: { value: Compare }) {
  return (
    <span className={css.block} data-block="compare">
      <span className={css.compareRow} data-tone="weak">
        <small>Less helpful</small>
        <span>{value.weak}</span>
      </span>
      <span className={css.compareRow} data-tone="better">
        <small>Better</small>
        <span>{value.better}</span>
      </span>
      {value.why && <span className={css.choiceWhy}>{value.why}</span>}
    </span>
  );
}

type ActionState = "asking" | "working" | "done" | "cancelled" | "failed";

function ActionCard({ value }: { value: Action }) {
  const [state, setState] = useState<ActionState>("asking");
  const [note, setNote] = useState("");
  const confirm = async () => {
    haptic("tap");
    setState("working");
    try {
      const response = await fetch(
        `/v1/sales-xray/ask-dipak/actions/${encodeURIComponent(value.id)}/confirm`,
        {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
          redirect: "error",
          headers: { accept: "application/json" },
        },
      );
      const body = (await response.json().catch(() => null)) as {
        message?: unknown;
      } | null;
      if (!response.ok) throw new Error(String(response.status));
      setNote(str(body?.message, 200) ?? "Done.");
      setState("done");
      haptic("success");
    } catch (error) {
      setNote(
        (error as Error).message === "404"
          ? "Dipak can't do this from chat yet. Nothing was changed."
          : "That didn't go through. Nothing was changed. Try again.",
      );
      setState("failed");
      haptic("error");
    }
  };
  return (
    <span className={css.block} data-block="action" data-state={state}>
      <span className={css.actionHead}>
        <span className={css.actionMark} aria-hidden="true">
          <Sparkles size={16} />
        </span>
        <span>
          <strong className={css.blockTitle}>{value.title}</strong>
          {value.detail && <small>{value.detail}</small>}
        </span>
      </span>
      {state === "asking" || state === "working" || state === "failed" ? (
        <span className={css.actionButtons}>
          <button
            data-sx-feature="askdipak_answer_blocks_cancel"
            type="button"
            className={css.actionCancel}
            disabled={state === "working"}
            onClick={() => {
              haptic("tap");
              setState("cancelled");
            }}
          >
            Cancel
          </button>
          <button
            data-sx-feature="askdipak_answer_blocks_confirm"
            type="button"
            className={css.actionGo}
            disabled={state === "working"}
            onClick={() => void confirm()}
          >
            {state === "working" ? "Doing it…" : (value.confirm ?? "Confirm")}
          </button>
        </span>
      ) : null}
      {(state === "done" || state === "failed") && (
        <small className={css.actionNote} role="status">
          {state === "done" && <Check size={14} aria-hidden="true" />} {note}
        </small>
      )}
      {state === "cancelled" && (
        <small className={css.actionNote} role="status">
          Cancelled. Nothing was changed.
        </small>
      )}
    </span>
  );
}
