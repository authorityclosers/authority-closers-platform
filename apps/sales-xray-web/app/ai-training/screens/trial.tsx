"use client";

/** The owner is the customer once: the AI answers with what it was taught. */
import { ArrowUp } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import {
  tryReply,
  tryStatus,
  type AiDraft,
} from "../../leads/ai-replies-client";
import flow from "../../welcome/company/company-flow.module.css";
import {
  Heading,
  once,
  type Head,
} from "../../welcome/company/company-screens";
import type { TrainingView } from "../client";
import styles from "../training.module.css";
import { WHY } from "../words";

const EVERY = 2_000;
const LONGEST = 60_000;

type Draft = AiDraft & { alone?: boolean | null };
type Line = Readonly<{
  asked: string;
  /** Undefined while it writes. */
  answer?: Draft | "late";
}>;

/** The answer once it is written; "late" when that takes too long. */
async function written(
  found: Draft,
  gone: () => boolean,
): Promise<Draft | "late"> {
  const until = Date.now() + LONGEST;
  while (found.status === "queued" && found.replyId && !gone()) {
    if (Date.now() > until) return "late";
    await new Promise((resolve) => setTimeout(resolve, EVERY));
    if (!gone()) found = await tryStatus(found.replyId);
  }
  return found;
}

export function TrialScreen({
  view,
  first = null,
  busy,
  onGood,
  onChange,
  onNext,
  ...head
}: Head & {
  view: TrainingView;
  /** Asked again at once: its answer was changed a moment ago. */
  first?: string | null;
  busy: boolean;
  onGood: () => void;
  /** The card that holds the answer to this question. */
  onChange: (asked: string) => void;
  /** Goes on without a try, where it can't be tried yet. */
  onNext: () => void;
}) {
  const [lines, setLines] = useState<readonly Line[]>(
    first ? [{ asked: first }] : [],
  );
  const [text, setText] = useState("");
  const [refusal, setRefusal] = useState("");
  const gone = useRef(false);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);
  useEffect(() => {
    if (lines.length) end.current?.scrollIntoView?.({ block: "nearest" });
  }, [lines]);
  const last = lines[lines.length - 1];
  const writing = last !== undefined && last.answer === undefined;

  async function ask(words: string) {
    const asked = words.trim();
    if (!asked || writing) return;
    setText("");
    setRefusal("");
    setLines((now) => [...now.slice(-3), { asked }]);
    await send(asked);
  }
  async function send(asked: string) {
    const answer = (found: Draft | "late") =>
      !gone.current &&
      setLines((now) => [...now.slice(0, -1), { asked, answer: found }]);
    try {
      answer(
        await written(await tryReply({ message: asked }), () => gone.current),
      );
    } catch (error) {
      if (gone.current) return;
      setLines((now) => now.slice(0, -1));
      setText(asked);
      setRefusal(
        error instanceof Error && error.message
          ? error.message
          : "Try again in a moment.",
      );
    }
  }

  const again = useRef(() => (first ? send(first) : undefined));
  useEffect(() => {
    const timer = window.setTimeout(() => void again.current(), 0);
    return () => window.clearTimeout(timer);
  }, []);

  if (!view.available || view.paused)
    return (
      <>
        <Heading {...head}>Ask like a customer</Heading>
        <p className={styles.note} data-start="">
          Trying it opens when AI answers are on.
        </p>
        <button
          data-sx-feature="ai_training_trial_next"
          type="button"
          className={`${flow.primary} ${styles.last}`}
          disabled={busy}
          onClick={once(onNext)}
        >
          Next
        </button>
      </>
    );

  const answered =
    last?.answer && last.answer !== "late" && last.answer.status !== "failed"
      ? last.answer
      : null;
  return (
    <>
      <Heading {...head}>Ask like a customer</Heading>
      {lines.length ? (
        <div className={styles.chat} role="log" aria-label="The try">
          {lines.map(({ asked, answer }, index) => (
            <div key={index}>
              <p className={styles.bubble} data-me="">
                {asked}
              </p>
              <Answer answer={answer} />
            </div>
          ))}
          <div ref={end} />
        </div>
      ) : (
        <ul className={flow.rows}>
          {view.trial.starters.slice(0, 3).map((starter) => (
            <li key={starter}>
              <button
                data-sx-feature="ai_training_trial_starter"
                type="button"
                className={`${flow.row} ${styles.row}`}
                onClick={(event) => once(() => void ask(starter))(event)}
              >
                <strong>{starter}</strong>
                <ArrowUp size={20} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {refusal ? (
        <p className={flow.wrong} role="alert">
          {refusal}
        </p>
      ) : null}
      <form
        className={styles.write}
        onSubmit={(event) => {
          event.preventDefault();
          void ask(text);
        }}
      >
        <input
          data-sx-feature="ai_training_trial_words"
          value={text}
          maxLength={600}
          aria-label="Ask it anything"
          placeholder="Ask it anything"
          autoComplete="off"
          enterKeyHint="send"
          onChange={(event) => setText(event.target.value)}
        />
        <button
          data-sx-feature="ai_training_trial_send"
          data-sx-kind="submit"
          type="submit"
          aria-label="Ask"
          disabled={writing || !text.trim()}
        >
          <ArrowUp size={22} strokeWidth={2.6} aria-hidden="true" />
        </button>
      </form>
      {answered && last ? (
        <div className={styles.pair}>
          <button
            data-sx-feature="ai_training_trial_change"
            type="button"
            className={flow.quiet}
            disabled={busy}
            onClick={once(() => onChange(last.asked))}
          >
            <span>Change this answer</span>
          </button>
          <button
            data-sx-feature="ai_training_trial_good"
            data-sx-kind="submit"
            type="button"
            className={flow.primary}
            disabled={busy}
            onClick={once(onGood)}
          >
            Good
          </button>
        </div>
      ) : null}
    </>
  );
}

function Answer({ answer }: { answer: Line["answer"] }) {
  if (answer === undefined)
    return (
      <p className={styles.bubble} data-writing="" role="status">
        <span className={styles.heard}>It is writing</span>
        <i />
        <i />
      </p>
    );
  if (answer === "late" || answer.status === "failed")
    return (
      <p className={styles.bubble} data-left="">
        It could not answer now. Ask it again.
      </p>
    );
  if (answer.draft && !answer.handoff)
    return (
      <>
        <p className={styles.bubble}>{answer.draft}</p>
        {answer.alone === false ? (
          <p className={styles.beside}>A person sends this one</p>
        ) : null}
      </>
    );
  return (
    <p className={styles.bubble} data-left="">
      It leaves this one to you
      <small>{WHY[answer.reason ?? ""] ?? answer.words}</small>
    </p>
  );
}
