"use client";

/**
 * Founders Brain on Home: a strip right under Team | Me with the brain itself.
 * Those who may answer see what their team waits for, else today's one
 * question, and Answer, which opens it;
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
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import { whoOf } from "../ask-dipak/brain-who";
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
import { SetupStep, usePutOffToday } from "./setup-step";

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

/** Somebody's own training (ask-dipak/training): that they are on it, for the
 *  first frame. Never a day, an answer or a mark. */
const TRAINS = "sx:seller-path";
const readTrains = (): string | null => {
  try {
    return window.localStorage.getItem(TRAINS);
  } catch {
    return null;
  }
};
/** What waits for them there; null where nothing does. */
function training(who: string, brain: Brain): string | null {
  const own = brain.enabled ? brain.training : undefined;
  const words = !own
    ? null
    : own.changed
      ? own.changed === 1
        ? "One answer changed"
        : `${own.changed} answers changed`
      : own.state === "ready"
        ? null
        : `Day ${own.day}: ${own.title}`;
  try {
    if (words) window.localStorage.setItem(TRAINS, who);
    else if (readTrains() === who) window.localStorage.removeItem(TRAINS);
  } catch {
    // Not kept: the strip waits for its read next time.
  }
  return words;
}

/** What it is for: a question of the team, today's, what is new, an answer to
 *  read, or one's own training. */
type Kind = "team" | "today" | "new" | "read" | "train";
type Shown = Readonly<{
  kind: Kind;
  question: string | null;
  /** Who asks it, of the team. */
  who?: string;
}> | null;

/** What the team waits for comes before the guide's next question. */
const teamAsks = (brain: Brain): Shown => {
  const ask =
    brain.enabled &&
    brain.can_edit &&
    brain.asks?.waiting?.find(({ drafted }) => !drafted);
  return ask ? { kind: "team", question: ask.question, who: whoOf(ask) } : null;
};

const LOOK: Record<
  Kind,
  Readonly<{ go: string; Icon: typeof Mic; href: string }>
> = {
  team: {
    go: "Answer",
    Icon: Mic,
    href: "/ask-dipak?view=brain&ask=asks&from=home",
  },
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
  train: {
    go: "Learn",
    Icon: ArrowRight,
    href: "/ask-dipak?view=train&from=home",
  },
};

const kindOf = (counts: KeptBrain): Kind =>
  counts.answered >= counts.total ? "new" : "today";

function Strip({ kind, question, who }: NonNullable<Shown>) {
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
            {kind === "read"
              ? `New answer: ${words}`
              : who
                ? `${who}: ${words}`
                : words}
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

/** The same on Home's plate: the question large, one thing to press, and
 *  "Later" until tomorrow. */
function OneStep({
  who,
  shown,
  children,
}: {
  who: string;
  shown: Shown;
  children: ReactNode;
}) {
  const [off, putOff] = usePutOffToday(`founders-brain:${who}`);
  if (!shown || off) return children;
  const { go, Icon, href } = LOOK[shown.kind];
  return (
    <SetupStep
      sign={<BrainSign size={60} />}
      title={
        shown.kind === "new"
          ? "What is new that your team should know?"
          : (shown.question ?? "One question for you")
      }
      note={shown.kind === "read" ? "New answer" : "For Founders Brain"}
      go={go}
      mark={<Icon size={18} strokeWidth={2.4} aria-hidden="true" />}
      href={href}
      feature="home_founders_brain"
      later={shown.kind === "read" ? null : putOff}
    />
  );
}

function ForPerson({
  who,
  drawn,
  one,
  children,
}: {
  who: string;
  drawn: boolean;
  one: boolean;
  children: ReactNode;
}) {
  const kept = parseKept(useKept(readKept));
  const news = parseNews(useKept(readNews));
  const trains = useKept(readTrains) === who;
  /** The read's answer; undefined until there is one to show. */
  const [read, setRead] = useState<Shown | undefined>(undefined);
  let first: Shown = null;
  if (trains) first = { kind: "train", question: null };
  else if (kept?.who === who && stands(kept))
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
        const learn = training(who, brain);
        if (late.current) return;
        const team = teamAsks(brain);
        if (team) setRead(team);
        else if (learn) setRead({ kind: "train", question: learn });
        else if (stands(counts))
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
  if (one)
    return (
      <OneStep who={who} shown={shown}>
        {children}
      </OneStep>
    );
  return shown ? <Strip {...shown} /> : null;
}

export function FoundersBrainLink({
  drawn,
  one = false,
  children = null,
}: {
  drawn: boolean;
  /** One thing at a time on Home's plate; `children` when it asks nothing. */
  one?: boolean;
  children?: ReactNode;
}) {
  const who = brainWho(useWorkspaceAccess()?.context);
  return who ? (
    <ForPerson key={who} who={who} drawn={drawn} one={one}>
      {children}
    </ForPerson>
  ) : (
    children
  );
}

/** Its place in Home's outline, before the page knows who is looking. */
export function FoundersBrainOutline() {
  const kept = parseKept(useKept(readKept));
  const news = parseNews(useKept(readNews));
  const trains = useKept(readTrains);
  return stands(kept) || unread(news) || trains ? (
    <div className={styles.frame}>
      <div className={`${styles.strip} ${styles.room}`} />
    </div>
  ) : null;
}
