"use client";

/**
 * What the AI may use beside what it was taught (Settings, AI answers): what
 * customers told it, the founder's own answers, and what calls said. Each has
 * one switch, off until the owner or an admin turns it on. The founder's
 * answers stand in the words a customer would get, each with its own switch:
 * all off at first. The ones customers usually ask about stand on top, the
 * others behind one row.
 */
import { Brain, ChevronDown, MessagesSquare, Phone } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import training from "../ai-training/training.module.css";
import { LeadsError } from "../leads/leads-client";
import { notify } from "../notice-center";
import look from "../settings/app-screens.module.css";
import { haptic } from "../ui/haptics";
import { DidntLoad } from "../ui/didnt-load";
import { Skeleton } from "../ui/kit";
import { oneGreen } from "../ui/one/one";
import flow from "../welcome/company/company-flow.module.css";
import {
  readKnows,
  switchSource,
  tellAnswer,
  type FounderAnswer,
  type Knows,
  type SourceId,
} from "./client";
import styles from "./memory.module.css";

const SOURCES = [
  {
    id: "chats",
    name: "Each customer’s chat",
    words: "Wish, budget, promises",
    Icon: MessagesSquare,
  },
  {
    id: "brain",
    name: "Founders Brain",
    words: "Founder’s words, no prices",
    Icon: Brain,
  },
  {
    id: "calls",
    name: "Phone calls",
    words: "Google’s AI only. No form or list leads",
    Icon: Phone,
  },
] as const;

export function WhatItUses() {
  const [knows, setKnows] = useState<Knows | null>(null);
  const [failed, setFailed] = useState<"denied" | "lost" | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // Where a row stands is settled when the page opens: a switch moves no row.
  const [first, setFirst] = useState<ReadonlySet<string> | null>(null);
  const [all, setAll] = useState(false);
  const load = useCallback((signal?: AbortSignal) => {
    return readKnows(signal)
      .then((is) => {
        if (signal?.aborted) return;
        setKnows(is);
        setFirst(
          (was) =>
            was ??
            new Set(
              is.answers
                .filter((one) => one.told || one.fits)
                .map((one) => one.id),
            ),
        );
        setFailed(null);
      })
      .catch((error: unknown) => {
        if (signal?.aborted) return;
        setFailed(
          error instanceof LeadsError && error.status === 403
            ? "denied"
            : "lost",
        );
      });
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  async function change(
    id: string,
    act: () => Promise<Knows>,
    off?: string,
    more?: string,
  ) {
    if (busy) return;
    setBusy(id);
    try {
      setKnows(await act());
      haptic("success");
      if (off)
        notify({ id: "ai-uses", tone: "success", title: off, message: more });
    } catch (error) {
      haptic("error");
      const known = error instanceof LeadsError;
      notify({
        id: "ai-uses",
        tone: "error",
        title: "Not saved",
        message: known ? error.message : "Try again.",
      });
      if (known && [404, 409].includes(error.status)) void load();
    }
    setBusy(null);
  }
  const flip = (id: SourceId, on: boolean) =>
    void change(
      id,
      () => switchSource(id, on),
      on ? undefined : "The AI doesn’t use this any more",
      !on && id === "chats"
        ? "What it noted stays on each lead, where you can delete it."
        : undefined,
    );

  if (failed === "denied")
    return (
      <p className={styles.quiet}>Only the owner or an admin sees this.</p>
    );
  if (failed && !knows)
    return <DidntLoad what="This" onRetry={() => void load()} />;
  if (!knows)
    return (
      <div className={styles.uses} role="status" aria-label="Loading">
        <Skeleton height={216} />
      </div>
    );
  const still = !knows.canChange;
  const told = knows.answers.filter((one) => first?.has(one.id));
  const others = knows.answers.filter((one) => !first?.has(one.id));
  const offered = { chats: true, brain: knows.hasBrain, calls: knows.hasCalls };
  const rows = (answers: readonly FounderAnswer[]) =>
    answers.map((one) => (
      <AnswerRow
        key={one.id}
        answer={one}
        disabled={still || busy !== null}
        onTell={(tell) => void change(one.id, () => tellAnswer(one, tell))}
      />
    ));
  return (
    <div {...oneGreen(`${flow.page} ${training.hub}`)}>
      <div className={styles.uses}>
        <ul className={styles.sources} data-still={still || undefined}>
          {SOURCES.filter((one) => offered[one.id]).map(
            ({ id, name, words, Icon }) => (
              <li key={id}>
                <label>
                  <Icon size={22} strokeWidth={2} aria-hidden="true" />
                  <span className={styles.words}>
                    <strong>{name}</strong>
                    <small>{words}</small>
                  </span>
                  <input
                    type="checkbox"
                    role="switch"
                    aria-label={name}
                    className={look.switch}
                    checked={knows[id]}
                    disabled={still || busy !== null}
                    data-sx-feature="ai_uses_source"
                    onChange={(event) => flip(id, event.target.checked)}
                  />
                </label>
              </li>
            ),
          )}
        </ul>
        {still ? (
          <p className={styles.quiet}>
            Only the owner or an admin changes this.
          </p>
        ) : null}
        {knows.brain && knows.answers.length ? (
          <>
            {still || knows.answers.some((one) => one.told) ? null : (
              <p className={styles.quiet}>
                Customers hear none of these yet. Switch on each one they may.
              </p>
            )}
            {told.length ? (
              <>
                <h2>What it may tell customers</h2>
                <ul className={styles.said}>{rows(told)}</ul>
              </>
            ) : null}
            {others.length ? (
              <div className={styles.said}>
                <button
                  type="button"
                  className={styles.more}
                  aria-expanded={all}
                  data-sx-feature="ai_uses_others"
                  onClick={() => {
                    haptic("tap");
                    setAll(!all);
                  }}
                >
                  <strong>Other answers</strong>
                  <span>{others.length}</span>
                  <ChevronDown size={18} aria-hidden="true" />
                </button>
                {all ? <ul>{rows(others)}</ul> : null}
              </div>
            ) : null}
          </>
        ) : knows.brain ? (
          <p className={styles.quiet}>
            No answer is open to the team yet. The AI tells nothing from here.
          </p>
        ) : null}
      </div>
    </div>
  );
}

/** One answer in the words a customer would get. A tap on it shows all of them;
 *  its switch alone decides. */
function AnswerRow({
  answer,
  disabled,
  onTell,
}: {
  answer: FounderAnswer;
  disabled: boolean;
  onTell: (told: boolean) => void;
}) {
  const [whole, setWhole] = useState(false);
  if (!answer.words)
    return (
      <li>
        <span className={styles.words}>
          <strong>{answer.question}</strong>
          <small>Not for customers: prices or inside words</small>
        </span>
      </li>
    );
  return (
    <li>
      <button
        type="button"
        className={styles.words}
        aria-expanded={whole}
        data-sx-feature="ai_uses_words"
        onClick={() => setWhole(!whole)}
      >
        <strong>{answer.question}</strong>
        <small>{answer.words}</small>
      </button>
      <input
        type="checkbox"
        role="switch"
        aria-label={answer.question}
        className={look.switch}
        checked={answer.told}
        disabled={disabled}
        data-sx-feature="ai_uses_answer"
        onChange={(event) => onTell(event.target.checked)}
      />
    </li>
  );
}
