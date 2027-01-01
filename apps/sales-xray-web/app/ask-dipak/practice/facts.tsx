"use client";

/**
 * How a talk with the company's own buyer went, in two parts. Facts: each
 * price, total, date and promise in the seller's own words, by rule, with what
 * is approved beside it. Conversation: the five things as in every role play.
 * The facts are there with the AI off too.
 */
import { Check, CircleHelp, X } from "lucide-react";
import type { ReactNode } from "react";

import type { FactSaid, PlayFacts, PlayScore } from "./client";
import styles from "./practice.module.css";
import { Ring, type Piece } from "./ring";
import { Main, Stage } from "./stage";

const ICON = { right: Check, wrong: X, unsure: CircleHelp } as const;
const SAYS = { right: "Right", wrong: "Wrong", unsure: "Not sure" } as const;

/** The first thing to say better: a must-know before the rest. */
export function firstWrong(facts: PlayFacts): FactSaid | null {
  const wrong = facts.said.filter(({ state }) => state === "wrong");
  return wrong.find(({ must }) => must) ?? wrong[0] ?? null;
}

const approved = (one: FactSaid) => one.approved.trim().replace(/[.\s]+$/, "");

function Fact({ one }: { one: FactSaid }) {
  const Icon = ICON[one.state];
  return (
    <li className={styles.thing} data-fact={one.state}>
      <span className={styles.mark}>
        <Icon size={16} strokeWidth={3} aria-hidden="true" />
      </span>
      <span className={styles.rowWords}>
        <strong>“{one.said}”</strong>
        <span>
          {one.state === "right"
            ? SAYS.right
            : `${SAYS[one.state]}. ${
                one.approved ? `Approved: ${approved(one)}` : "Look it up"
              }.`}
        </span>
      </span>
    </li>
  );
}

export function FactsScore({
  data,
  facts,
  conversation,
  manager,
  back,
  onAgain,
  onRetry,
}: {
  data: PlayScore;
  facts: PlayFacts;
  /** The five things, once they are marked. */
  conversation: ReactNode;
  /** Whether somebody else sees the marks of the conversation. */
  manager: boolean;
  back: () => void;
  onAgain: () => void;
  onRetry: () => void;
}) {
  const wrong = firstWrong(facts);
  const right = facts.said.filter(({ state }) => state === "right").length;
  const all = facts.said.filter(({ state }) => state !== "unsure").length;
  const pieces: Piece[] = Array.from({ length: 5 }, (_, at) =>
    !all
      ? "clear"
      : at < Math.floor((5 * right) / all)
        ? "good"
        : wrong
          ? "learn"
          : "clear",
  );
  return (
    <Stage
      screen="score"
      title={
        <>
          <small className={styles.kind}>Practice with {data.buyer}</small>
          {facts.again
            ? "Practise again"
            : wrong
              ? "One thing to put right"
              : right
                ? "Your facts were right"
                : "Well practised"}
        </>
      }
      lead={
        wrong
          ? wrong.approved
            ? `Next time say: ${approved(wrong)}`
            : `Leave this out: “${wrong.said}”`
          : (data.score?.try_next ?? null)
      }
      object={
        <Ring pieces={pieces}>
          {all ? (
            <>
              <strong>{right}</strong>
              <span>of {all}</span>
            </>
          ) : null}
        </Ring>
      }
      tight
      onBack={back}
    >
      <h2 className={styles.part}>Facts</h2>
      {facts.said.length ? (
        <ul className={styles.things}>
          {facts.said.map((one, at) => (
            <Fact key={at} one={one} />
          ))}
        </ul>
      ) : (
        <p className={styles.partNote}>
          {facts.checks
            ? "You named no price, date or promise."
            : "No approved price, date or promise here yet."}
        </p>
      )}
      <h2 className={styles.part}>Conversation</h2>
      {conversation ?? (
        <p className={styles.partNote}>
          {data.state === "off"
            ? "No marks: the AI is off now. The facts above need none."
            : data.state === "tomorrow"
              ? "That was the last score for today. The next one is tomorrow."
              : "No marks came back this time."}
        </p>
      )}
      <Main feature="practice_score_try_again" onClick={onAgain}>
        Try the same buyer again
      </Main>
      {data.state === "later" ? (
        <button
          data-sx-feature="practice_score_retry"
          type="button"
          className={styles.again}
          onClick={onRetry}
        >
          Ask for the marks again
        </button>
      ) : null}
      <p className={styles.small}>
        Practice only. The facts are checked by rule
        {conversation ? ", the conversation by AI: it can be wrong" : ""}.
        {manager && conversation
          ? " Your manager sees the marks, never the talk."
          : ""}
      </p>
    </Stage>
  );
}
