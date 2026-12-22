"use client";

/**
 * Founders Brain on Home: a strip right under Team | Me with the brain itself.
 * Those who may answer see today's one question and Answer, which opens it;
 * once every question has its answer it takes what is new instead. Everyone
 * else sees it only while there is an answer they have not opened yet. Only
 * where an operator has turned it on; on a phone and, in the New layout, on a
 * computer.
 *
 * Its place never moves what is under it (the owner's rule): what this device
 * last read draws it from the first frame, and the question lands in the room
 * kept for it. The very first time, it shows if its read is back before Home
 * has drawn; else it waits for Home's next opening rather than push a screen
 * someone is reading.
 */
import { ArrowRight, Mic } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import {
  brainWho,
  keepBrain,
  lastSeen,
  parseKept,
  readKept,
  type KeptBrain,
} from "../ask-dipak/brain-kept";
import { BrainSign } from "../ask-dipak/brain-sign";
import { readBrain, type Brain } from "../ask-dipak/founders-brain-client";
import { useWorkspaceAccess } from "../workspace-access";
import styles from "./founders-brain-link.module.css";
import glass from "./needs-now.module.css";

const subscribeNothing = () => () => {};

/** What was kept as this row first drew: a later write never adds it. */
function useKept(read: () => string | null): string | null {
  const first = useRef<string | null | undefined>(undefined);
  return useSyncExternalStore(
    subscribeNothing,
    () => {
      if (first.current === undefined) first.current = read();
      return first.current;
    },
    () => null,
  );
}

/** There is something to answer, or everything is answered. */
const stands = (counts: KeptBrain | null): counts is KeptBrain =>
  counts !== null && counts.total > 0;

/** Today's question: where the interview picks up. */
const today = (brain: Brain): string | null =>
  brain.enabled
    ? (brain.questions.find((question) => question.id === brain.next)?.text ??
      null)
    : null;

/** For someone who only reads the answers: when the newest one was given.
 *  Never a question or an answer. */
const NEWS = "sx:founders-brain:news";
type News = Readonly<{ who: string; at: number }>;

function readNews(): string | null {
  try {
    return window.localStorage.getItem(NEWS);
  } catch {
    return null;
  }
}

function parseNews(raw: string | null): News | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<News> | null;
    return value && typeof value.who === "string" && Number(value.at) > 0
      ? (value as News)
      : null;
  } catch {
    return null;
  }
}

/** Given since they last opened the answers. */
const unread = (news: News | null): news is News =>
  news !== null && news.at > lastSeen(news.who);

/** The newest answer's question, while it is still to be read. */
function newest(who: string, brain: Brain): string | null {
  if (!brain.enabled || brain.can_edit) return null;
  let at = 0;
  let question: string | null = null;
  for (const item of brain.questions) {
    const given = item.answer ? Date.parse(item.answered_at ?? "") : NaN;
    if (given > at) [at, question] = [given, item.text];
  }
  const news = { who, at };
  try {
    if (question) window.localStorage.setItem(NEWS, JSON.stringify(news));
    else window.localStorage.removeItem(NEWS);
  } catch {
    // Not kept: the strip waits for its read next time.
  }
  return unread(news) ? question : null;
}

/** What it is for: today's question, what is new, or an answer to read. */
type Kind = "today" | "new" | "read";
type Shown = Readonly<{ kind: Kind; question: string | null }> | null;

const LOOK: Record<
  Kind,
  Readonly<{ go: string; Icon: typeof Mic; href: string }>
> = {
  today: {
    go: "Answer",
    Icon: Mic,
    href: "/ask-dipak?view=brain&ask=today&from=home",
  },
  new: {
    go: "Say it",
    Icon: Mic,
    href: "/ask-dipak?view=brain&ask=new&from=home",
  },
  read: {
    go: "Read",
    Icon: ArrowRight,
    href: "/ask-dipak?view=brain&from=home",
  },
};

const kindOf = (counts: KeptBrain): Kind =>
  counts.answered >= counts.total ? "new" : "today";

function Strip({ kind, question }: NonNullable<Shown>) {
  const { go, Icon, href } = LOOK[kind];
  const words =
    kind === "new" ? "What is new that your team should know?" : question;
  return (
    <div className={styles.frame}>
      <Link
        data-sx-feature="home_founders_brain_open"
        className={`${styles.strip} ${glass.glass}`}
        href={href}
      >
        <span className={styles.sign}>
          <BrainSign glass />
        </span>
        {words ? (
          <span className={styles.question}>
            {kind === "read" ? `New answer: ${words}` : words}
          </span>
        ) : (
          <span className={styles.wait} aria-hidden="true">
            <i />
            <i />
          </span>
        )}
        <span className={`${glass.go} ${glass.glass} ${styles.answer}`}>
          <Icon size={16} strokeWidth={2.4} aria-hidden="true" />
          <span>{go}</span>
        </span>
      </Link>
    </div>
  );
}

function ForPerson({ who, drawn }: { who: string; drawn: boolean }) {
  const kept = parseKept(useKept(readKept));
  const news = parseNews(useKept(readNews));
  /** The read's answer; undefined until there is one to show. */
  const [read, setRead] = useState<Shown | undefined>(undefined);
  let first: Shown = null;
  if (kept?.who === who && stands(kept))
    first = { kind: kindOf(kept), question: null };
  else if (news?.who === who && unread(news))
    first = { kind: "read", question: null };
  const waits = first !== null;
  const late = useRef(false);
  useEffect(() => {
    late.current = drawn && !waits;
  }, [drawn, waits]);
  useEffect(() => {
    let live = true;
    readBrain()
      .then((brain) => {
        if (!live) return;
        const counts = keepBrain(who, brain);
        const question = newest(who, brain);
        if (late.current) return;
        if (stands(counts))
          setRead({ kind: kindOf(counts), question: today(brain) });
        else setRead(question ? { kind: "read", question } : null);
      })
      .catch(() => {
        // What was kept stays; Home is never held up by it.
      });
    return () => {
      live = false;
    };
  }, [who]);
  const shown = read === undefined ? first : read;
  return shown ? <Strip {...shown} /> : null;
}

export function FoundersBrainLink({ drawn }: { drawn: boolean }) {
  const who = brainWho(useWorkspaceAccess()?.context);
  return who ? <ForPerson key={who} who={who} drawn={drawn} /> : null;
}

/** Its place in Home's outline, before the page knows who is looking. */
export function FoundersBrainOutline() {
  const kept = parseKept(useKept(readKept));
  const news = parseNews(useKept(readNews));
  return stands(kept) || unread(news) ? (
    <div className={styles.frame}>
      <div className={`${styles.strip} ${styles.room}`} />
    </div>
  ) : null;
}
