"use client";

/** A customer's question on paper, and its answer once it is given. */
import type { CSSProperties, ReactNode, Ref } from "react";

import type { Head } from "../welcome/company/company-screens";
import styles from "./training.module.css";

export function QuestionCard({
  ask,
  answer = null,
  small,
  tip,
  titleId,
  heading,
  ref,
}: Head & {
  ask: string;
  /** What was answered: the card turns and shows it. */
  answer?: string | null;
  /** One line under the question. */
  small?: ReactNode;
  /** How far from the left the customer stands, in pixels. */
  tip?: number | null;
  ref?: Ref<HTMLDivElement>;
}) {
  return (
    <div
      ref={ref}
      className={styles.paper}
      data-answered={answer ? "" : undefined}
      data-tip=""
      style={
        typeof tip === "number"
          ? ({ "--tip": `${Math.round(tip)}px` } as CSSProperties)
          : undefined
      }
    >
      <h1
        id={titleId}
        ref={heading}
        tabIndex={-1}
        className={answer ? styles.was : styles.ask}
      >
        {`“${ask}”`}
      </h1>
      {answer ? (
        <p
          className={styles.said}
          role="status"
          data-long={answer.length > 160 || undefined}
        >
          {answer}
        </p>
      ) : null}
      {small ? <p className={styles.asked}>{small}</p> : null}
    </div>
  );
}
