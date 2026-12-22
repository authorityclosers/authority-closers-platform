"use client";

/**
 * Founders Brain on the owner's Home: a strip right under Team | Me with the
 * brain itself, today's one question, and Answer, which opens that question.
 * On a phone's Team view and, in the New layout, on a computer's. Only for
 * those who may answer, where an operator has turned it on, and only while a
 * question is open.
 *
 * Its place never moves what is under it (the owner's rule): what this device
 * last read draws it from the first frame, and the question lands in the room
 * kept for it. The very first time, it shows if its read is back before Home
 * has drawn; else it waits for Home's next opening rather than push a screen
 * someone is reading.
 */
import { Mic } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import {
  brainWho,
  keepBrain,
  parseKept,
  readKept,
  type KeptBrain,
} from "../ask-dipak/brain-kept";
import { readBrain, type Brain } from "../ask-dipak/founders-brain-client";
import { useWorkspaceAccess } from "../workspace-access";
import { BrainMark } from "./brain-mark";
import styles from "./founders-brain-link.module.css";
import glass from "./needs-now.module.css";

const subscribeNothing = () => () => {};

/** What was kept as this row first drew: a later write never adds it. */
function useKeptBrain(): KeptBrain | null {
  const first = useRef<string | null | undefined>(undefined);
  return parseKept(
    useSyncExternalStore(
      subscribeNothing,
      () => {
        if (first.current === undefined) first.current = readKept();
        return first.current;
      },
      () => null,
    ),
  );
}

/** A question is still open. */
const asks = (counts: KeptBrain | null) =>
  counts !== null && counts.answered < counts.total;

/** Today's question: where the interview picks up. */
const today = (brain: Brain): string | null =>
  brain.enabled
    ? (brain.questions.find((question) => question.id === brain.next)?.text ??
      null)
    : null;

function Strip({ question }: { question: string | null }) {
  return (
    <Link
      data-sx-feature="home_founders_brain_open"
      className={`${styles.strip} ${glass.glass}`}
      href="/ask-dipak?view=brain&ask=today&from=home"
    >
      <span className={styles.sign}>
        <BrainMark />
      </span>
      {question ? (
        <span className={styles.question}>{question}</span>
      ) : (
        <span className={styles.wait} aria-hidden="true">
          <i />
          <i />
        </span>
      )}
      <span className={`${glass.go} ${glass.glass} ${styles.answer}`}>
        <Mic size={16} strokeWidth={2.4} aria-hidden="true" />
        <span>Answer</span>
      </span>
    </Link>
  );
}

function ForPerson({ who, drawn }: { who: string; drawn: boolean }) {
  const kept = useKeptBrain();
  const mine = kept?.who === who ? kept : null;
  /** The read's answer; undefined until there is one to show. */
  const [read, setRead] = useState<KeptBrain | null | undefined>(undefined);
  const [question, setQuestion] = useState<string | null>(null);
  const late = useRef(false);
  useEffect(() => {
    late.current = drawn && !mine;
  }, [drawn, mine]);
  useEffect(() => {
    let live = true;
    readBrain()
      .then((brain) => {
        if (!live) return;
        const next = keepBrain(who, brain);
        if (late.current) return;
        setRead(next);
        setQuestion(today(brain));
      })
      .catch(() => {
        // The last count stays; Home is never held up by it.
      });
    return () => {
      live = false;
    };
  }, [who]);
  const counts = read === undefined ? mine : read;
  return asks(counts) ? <Strip question={question} /> : null;
}

export function FoundersBrainLink({ drawn }: { drawn: boolean }) {
  const who = brainWho(useWorkspaceAccess()?.context);
  return who ? <ForPerson key={who} who={who} drawn={drawn} /> : null;
}

/** Its place in Home's outline, before the page knows who is looking. */
export function FoundersBrainOutline() {
  return asks(useKeptBrain()) ? (
    <div className={`${styles.strip} ${styles.room}`} />
  ) : null;
}
