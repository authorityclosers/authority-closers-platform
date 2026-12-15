"use client";
import { Check, Copy, Sparkles, X } from "lucide-react";
import { useState } from "react";
import { haptic } from "../ui/haptics";
import css from "./chat.module.css";

/**
 * Interactive pieces inside an answer, the way ChatGPT and Claude now show
 * more than text (owner, 12 Dec 2026: "interactive UI ... baap level").
 * The model writes a fenced block, ```sx-<kind> with JSON inside; each kind
 * has a strict shape below. Anything that does not fit is shown as plain
 * text, never as HTML. Nothing here changes data: an action only asks, and
 * the server acts after the person's own Confirm.
 * Schema for the model: ~/orch/out/ask-dipak-overnight/INTERACTIVE-BLOCKS.md.
 */
export type BlockKind = "choices" | "script" | "steps" | "compare" | "action";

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
  const list = (value: unknown) => (Array.isArray(value) ? value : []);
  if (kind === "choices") {
    const question = str(data.question, 300);
    const options = list(data.options)
      .slice(0, 5)
      .map((option) => {
        const item = (option ?? {}) as Record<string, unknown>;
        const text =
          typeof option === "string" ? str(option, 200) : str(item.text, 200);
        return text
          ? {
              text,
              correct: item.correct === true ? true : undefined,
              why: str(item.why, 400),
            }
          : undefined;
      })
      .filter((option) => option !== undefined);
    return question && options.length >= 2
      ? { kind, value: { question, options } as Choices }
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
}: {
  kind: string;
  body: string;
  /** Still arriving: show where it will be, not half a card. */
  open?: boolean;
  onAsk?: AskFn;
}) {
  if (open)
    return (
      <span className={css.blockLoading} aria-label="Preparing" role="status">
        <Sparkles size={16} aria-hidden="true" />
        <span />
      </span>
    );
  const block = readBlock(kind, body);
  if (!block) return <span className={css.mdPara}>{body}</span>;
  if (block.kind === "choices")
    return <ChoicesCard value={block.value as Choices} onAsk={onAsk} />;
  if (block.kind === "script")
    return <ScriptCard value={block.value as Script} />;
  if (block.kind === "steps") return <StepsCard value={block.value as Steps} />;
  if (block.kind === "compare")
    return <CompareCard value={block.value as Compare} />;
  return <ActionCard value={block.value as Action} />;
}

function ChoicesCard({ value, onAsk }: { value: Choices; onAsk?: AskFn }) {
  const [picked, setPicked] = useState<number | null>(null);
  const graded = value.options.some((option) => option.correct);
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
                  : undefined;
          return (
            <button
              data-sx-feature="askdipak_answer_blocks_picked"
              key={index}
              type="button"
              className={css.choice}
              data-state={state}
              aria-pressed={chosen}
              disabled={picked !== null}
              onClick={() => {
                setPicked(index);
                haptic(
                  graded ? (option.correct ? "success" : "warning") : "tap",
                );
                // Ungraded: the pick is the person's answer; Dipak replies.
                if (!graded) onAsk?.(option.text);
              }}
            >
              <span className={css.choiceLetter} aria-hidden="true">
                {state === "right" ? (
                  <Check size={14} strokeWidth={3} />
                ) : state === "wrong" ? (
                  <X size={14} strokeWidth={3} />
                ) : (
                  "ABCDE"[index]
                )}
              </span>
              <span>{option.text}</span>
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
