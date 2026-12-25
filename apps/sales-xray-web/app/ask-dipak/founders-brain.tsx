"use client";

/**
 * Founders Brain: the founder teaches the app the company, one gentle question
 * at a time, by voice or typing, and sees each answer land: his own lines, and
 * the part of the brain that grew. It opens on the glass brain with the next
 * question (Dipak's guide, a few a day) and "Ask the brain"; every theme is one
 * tap away (brain-home.tsx). Sellers have the same brain to ask and to read,
 * the new answers on top. Off for every workspace until an operator turns it
 * on: with it off nothing leads here.
 *
 * Speaking uses Ask Dipak's own mic: the words land in the box to review, and
 * nothing is saved until Save. Where speech isn't supported there is typing.
 * What is shown back is cut from the founder's words, never written for him.
 */

import { ArrowRight, BrainCircuit, Check } from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { keepDraft, readDraft } from "../leads/drafts";
import { notify } from "../notice-center";
import { useBackClose } from "../ui/back-close";
import { useWorkspaceAccess } from "../workspace-access";
import { Breadcrumb } from "./bits";
import { BrainGlass } from "./brain-glass";
import {
  Answer,
  Find,
  Hub,
  OnlyYou,
  Own,
  Theme,
  Themes,
  newKept,
  said,
  type Care,
} from "./brain-home";
import { brainWho, keepBrain, lastSeen, markSeen } from "./brain-kept";
import { heardBrain } from "./brain-on";
import {
  answeredToday,
  isPrivate,
  keepsOwn,
  linesOf,
  litOf,
  newAnswers,
  partsOf,
  placeOfTopic,
  questionsFor,
  type BrainPart,
  type OpenBrain,
} from "./brain-parts";
import {
  Voicebox,
  keepVoice,
  keptVoice,
  type Voice,
  type Words,
} from "./brain-voice";
import {
  MAX_ANSWER,
  addOwn,
  archiveOwn,
  changeOwn,
  readBrain,
  saveAnswer,
  skipQuestion,
  type Brain,
  type BrainQuestion,
  type OwnAnswer,
  type OwnWords,
} from "./founders-brain-client";
import { askInChat, go } from "./nav";
import styles from "./founders-brain.module.css";

const lessMotion = () =>
  Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);

/** The Ask Dipak menu's row, for owners and admins where the brain is on. */
export function FoundersBrainRow() {
  const [brain, setBrain] = useState<Brain | null>(null);
  const who = brainWho(useWorkspaceAccess()?.context);
  useEffect(() => {
    let live = true;
    readBrain()
      .then((next) => live && setBrain(next))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  // Home's row draws from the count read here (dashboard/founders-brain-link).
  useEffect(() => {
    if (!brain) return;
    keepBrain(who, brain);
    heardBrain(who, brain);
  }, [brain, who]);
  if (!brain?.enabled || !brain.can_edit) return null;
  return (
    <button
      type="button"
      className={styles.row}
      onClick={() => go({ kind: "brain" })}
    >
      <BrainCircuit size={20} aria-hidden="true" />
      <span className={styles.rowWords}>
        Founders Brain
        <small>
          {brain.answered} of {brain.total} answered
        </small>
      </span>
    </button>
  );
}

/** Words not saved yet stay on this device like every other draft here
 *  (leads/drafts.ts): for one person in one workspace and one question, until
 *  they are saved. Logging out forgets them, and so does another person's
 *  sign-in. */
const NEW_WORDS = "new";
const NEW_QUESTION = "new-question";
const wordsKey = (who: string, question: string) =>
  `founders-brain:${who}:${question}`;
const keptWords = (who: string | null, question: string) =>
  who ? readDraft(wordsKey(who, question)) : "";
const keepWords = (who: string | null, question: string, words: string) => {
  if (who) keepDraft(wordsKey(who, question), words);
};

/** Where a link opens it: today's question at once, or something new to say. */
export type BrainAsk = "today" | "new" | null;

export function FoundersBrainScreen({
  back,
  to = "Ask Dipak",
  ask = null,
}: {
  back: () => void;
  /** Where Back leads, in its own words. */
  to?: string;
  ask?: BrainAsk;
}) {
  const [brain, setBrain] = useState<Brain | null>(null);
  const [failed, setFailed] = useState(false);
  const [round, setRound] = useState(0);
  const who = brainWho(useWorkspaceAccess()?.context);
  // Each saved answer too, so Home's row has the new count on the way back.
  useEffect(() => {
    if (!brain) return;
    keepBrain(who, brain);
    heardBrain(who, brain);
  }, [brain, who]);
  useEffect(() => {
    let live = true;
    readBrain()
      .then((next) => live && setBrain(next))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [round]);
  if (brain?.enabled)
    return (
      <Desk
        brain={brain}
        who={who}
        ask={ask}
        onChange={setBrain}
        back={back}
        to={to}
      />
    );
  return (
    <div className={styles.screen}>
      <Breadcrumb onBack={back} title="Founders Brain">
        {to}
      </Breadcrumb>
      {failed && !brain ? (
        <div className={styles.note} role="alert">
          <p>
            Couldn’t open Founders Brain just now. Check your connection, then
            try again.
          </p>
          <button
            type="button"
            className={styles.secondary}
            onClick={() => {
              setFailed(false);
              setRound((now) => now + 1);
            }}
          >
            Try again
          </button>
        </div>
      ) : brain === null ? (
        <Opening />
      ) : (
        <div className={styles.note}>
          <p>Founders Brain isn’t on for your company yet.</p>
        </div>
      )}
    </div>
  );
}

/** The page's own shape while it is read: the brain, the words, the box. */
function Opening() {
  return (
    <div className={styles.stage} aria-busy="true">
      <span className={styles.heard} role="status">
        Opening…
      </span>
      <div className={styles.brain}>
        <BrainGlass lit={[]} />
      </div>
      <div className={`${styles.words} ${styles.ghost}`} aria-hidden="true">
        <i />
        <i />
        <i />
      </div>
    </div>
  );
}

type At =
  | Readonly<{ kind: "home" }>
  | Readonly<{ kind: "today"; starts?: "speak" | "type" }>
  | Readonly<{ kind: "ask"; id: string }>
  | Readonly<{ kind: "find" }>
  | Readonly<{ kind: "part"; part: number }>
  | Readonly<{ kind: "own"; id?: string; question?: string; part?: number }>
  /** Something new, with a server that has no place for own questions. */
  | Readonly<{ kind: "say" }>
  | Readonly<{ kind: "pick" }>;

/** An answer that has just landed, for the step that shows it. */
type Learned = Readonly<{
  key: string;
  question: string;
  lines: readonly string[];
  part: number;
  before: number;
  edited: boolean;
}>;

const without = <T,>(all: Readonly<Record<string, T>>, id: string) =>
  Object.fromEntries(Object.entries(all).filter(([key]) => key !== id));

const nameOf = (at: At, parts: readonly BrainPart[]) =>
  at.kind === "part"
    ? (parts[at.part]?.name ?? "Founders Brain")
    : at.kind === "find"
      ? "Ask the brain"
      : "Founders Brain";

/** The whole of it for one person: the brain, and beside it where they are. */
function Desk({
  brain,
  who,
  ask,
  onChange,
  back,
  to,
}: {
  brain: OpenBrain;
  who: string | null;
  ask: BrainAsk;
  onChange: (next: Brain) => void;
  back: () => void;
  to: string;
}) {
  const edits = brain.can_edit;
  const modern = keepsOwn(brain);
  const adds: At = modern ? { kind: "own" } : { kind: "say" };
  // Home's own button opens the question at once; Back is the brain itself.
  const [trail, setTrail] = useState<readonly At[]>(() => [
    { kind: "home" },
    ...(edits && ask === "new" ? [adds] : []),
    ...(edits && ask === "today" ? [{ kind: "today" } as const] : []),
  ]);
  const at = trail[trail.length - 1];
  const deeper = trail.length > 1;
  const open = (next: At) => setTrail((now) => [...now, next]);
  const close = useCallback(
    () => setTrail((now) => (now.length > 1 ? now.slice(0, -1) : now)),
    [],
  );
  // The phone's Back steps out of a question, a theme or the search first.
  useBackClose(deeper, close);
  const [learned, setLearned] = useState<Learned | null>(null);
  const screen = useRef<HTMLDivElement>(null);
  // A new place starts at its top.
  const place = `${trail.length}:${at.kind}:${"part" in at ? at.part : ""}:${learned ? "learned" : ""}`;
  const placed = useRef(place);
  useLayoutEffect(() => {
    if (placed.current === place) return;
    placed.current = place;
    screen.current?.scrollIntoView?.({ block: "start" });
  }, [place]);

  const [voice, setVoice] = useState<Voice>(keptVoice);
  const [busy, setBusy] = useState(false);
  /** Answers and skips of this visit; the server's own dates know the rest. */
  const [given, setGiven] = useState(0);
  const [skips, setSkips] = useState(0);
  // Home's "Answer" opens its question even after today's few.
  const [limit, setLimit] = useState(() =>
    ask === "today"
      ? Math.max(brain.per_sitting, answeredToday(brain) + 1)
      : brain.per_sitting,
  );
  const [words, setWords] = useState("");
  const [thought, setThought] = useState(() => keptWords(who, NEW_WORDS));
  /** The question of his own that those words answer. */
  const [asks, setAsks] = useState(() => keptWords(who, NEW_QUESTION));
  const [chosen, setChosen] = useState<string | null>(null);
  const [lastSaved, setLastSaved] = useState<BrainQuestion | null>(null);
  /** Words not saved yet, by question: a look at the list keeps them, and so
   *  do leaving the page and closing the app (keepWords). */
  const [drafts, setDrafts] = useState<Readonly<Record<string, string>>>({});
  /** "Only you", chosen and not saved yet, by question. */
  const [hides, setHides] = useState<Readonly<Record<string, boolean>>>({});
  /** An own answer being changed, or one to a question the search had not. */
  const [ownWords, setOwnWords] = useState<Readonly<Record<string, string>>>(
    {},
  );
  const wordsOf = (item: BrainQuestion) =>
    drafts[item.id] ?? (keptWords(who, item.id) || item.answer || "");
  useEffect(() => {
    for (const item of brain.questions) {
      const words = drafts[item.id];
      if (words !== undefined)
        keepWords(who, item.id, words === item.answer ? "" : words);
    }
  }, [brain, drafts, who]);
  useEffect(() => {
    if (!edits) return;
    keepWords(who, NEW_WORDS, thought);
    keepWords(who, NEW_QUESTION, asks);
  }, [thought, asks, who, edits]);
  // Reading: the line of what is new is drawn once, as the page opens.
  const [since] = useState(() => (edits ? 0 : lastSeen(who)));
  useEffect(() => {
    if (!edits) markSeen(who);
  }, [who, edits]);

  const parts = useMemo(() => partsOf(brain), [brain]);
  const lit = useMemo(() => litOf(parts), [parts]);
  const count = Math.max(answeredToday(brain), given) + skips;
  const today = brain.questions.find((item) => item.id === brain.next);
  const question =
    at.kind === "ask"
      ? brain.questions.find((item) => item.id === at.id)
      : at.kind === "today"
        ? today
        : undefined;
  const resting = at.kind === "today" && Boolean(today) && count >= limit;

  const own =
    at.kind === "own" && at.id
      ? (brain.own?.find((item) => item.id === at.id) ?? null)
      : null;
  /** Where its words wait: never the ones begun for another question. */
  const ownKey =
    own?.id ?? (at.kind === "own" && at.question ? `new:${at.question}` : null);

  const speakIn = (next: Voice) => {
    setVoice(next);
    keepVoice(next);
  };

  /** Runs a save; the brain is seen working for a moment, however quick. */
  async function working<T>(save: () => Promise<T>): Promise<T> {
    setBusy(true);
    try {
      const [next] = await Promise.all([
        save(),
        new Promise((done) => setTimeout(done, lessMotion() ? 0 : 900)),
      ]);
      return next;
    } finally {
      setBusy(false);
    }
  }
  const knownIn = (part: number) =>
    (parts[part]?.answered ?? 0) + (parts[part]?.own.length ?? 0);

  /** Keeps an answer, then shows what of it landed where. */
  const keep = async (item: BrainQuestion, answer: string, words = answer) => {
    const hidden = modern
      ? (hides[item.id] ?? isPrivate(brain, item.id))
      : undefined;
    const next = await working(() => saveAnswer(item.id, answer, hidden));
    const part = parts.find(({ day }) => day === item.day)?.at ?? 0;
    setLearned({
      key: item.id,
      question: item.text,
      lines: linesOf(words),
      part,
      before: parts[part]?.answered ?? 0,
      edited: Boolean(item.answer),
    });
    if (!item.answer) setGiven((now) => now + 1);
    // Saved: nothing of it waits on this device, even if he has left.
    keepWords(who, item.id, "");
    setDrafts((now) => ({ ...now, [item.id]: answer }));
    setHides((now) => without(now, item.id));
    if (at.kind === "say") {
      keepWords(who, NEW_WORDS, "");
      setThought("");
    }
    setLastSaved(item);
    onChange(next);
  };

  const keepOwn = async (item: OwnAnswer | null, own: OwnWords) => {
    const next = await working(async () => {
      if (item) await changeOwn(item.id, own);
      else await addOwn(own);
      return readBrain();
    });
    const part = placeOfTopic(own.topic, brain);
    setLearned({
      key: item?.id ?? "own",
      question: own.question,
      lines: linesOf(own.answer),
      part,
      before: knownIn(part),
      edited: Boolean(item),
    });
    if (ownKey) setOwnWords((now) => without(now, ownKey));
    else {
      keepWords(who, NEW_WORDS, "");
      keepWords(who, NEW_QUESTION, "");
      setThought("");
      setAsks("");
    }
    onChange(next);
  };

  const care: Care = edits
    ? {
        edit: (item) =>
          open(
            item.kind === "own"
              ? { kind: "own", id: item.id }
              : { kind: "ask", id: item.id },
          ),
        hide: modern
          ? async (item, on) => {
              if (item.kind === "own") {
                await changeOwn(item.id, { owner_only: on });
                onChange(await readBrain());
              } else onChange(await saveAnswer(item.id, item.answer, on));
            }
          : undefined,
      }
    : null;

  const goOn = useCallback(() => {
    setLearned(null);
    setChosen(null);
    // An answer opened from a list goes back to it; one of the day goes on to
    // the next open question.
    setTrail((now) => {
      const here = now[now.length - 1].kind;
      return here === "today" || here === "say"
        ? [{ kind: "home" }, { kind: "today" }]
        : now.slice(0, -1);
    });
  }, []);

  const skip = async (item: BrainQuestion) => {
    setBusy(true);
    try {
      const next = await skipQuestion(item.id);
      setSkips((now) => now + 1);
      onChange(next);
    } finally {
      setBusy(false);
    }
  };

  const home = at.kind === "home" && !learned;
  const label = deeper ? nameOf(trail[trail.length - 2], parts) : to;
  const thinking = busy && !home;

  let content: ReactNode;
  if (learned)
    content = (
      <LearnedStep
        learned={learned}
        parts={parts}
        last={!brain.next || count >= limit}
        goesOn={at.kind === "today" || at.kind === "say"}
        onNext={goOn}
        onTry={() => askInChat(learned.question)}
      />
    );
  else if (at.kind === "home") {
    // The first time everything would be new: then the latest few lead in.
    const fresh = since ? newKept(brain, since) : [];
    const latest = edits
      ? []
      : fresh.length
        ? fresh.slice(0, 6)
        : newKept(brain, 0).slice(0, 3);
    content = (
      <Hub
        brain={brain}
        next={today ?? null}
        busy={busy}
        onAnswer={(starts) => {
          setLimit((now) => Math.max(now, count + 1));
          open({ kind: "today", starts });
        }}
        onSkip={() => {
          if (today)
            skip(today).catch((problem: unknown) =>
              notify({
                id: "founders-brain-skip",
                tone: "error",
                title: said(problem),
              }),
            );
        }}
        onAsk={() => {
          setWords("");
          open({ kind: "find" });
        }}
        onAdd={() => open(adds)}
        fresh={
          latest.length ? (
            <section className={styles.fresh} aria-label="New answers">
              <h2>{fresh.length ? `New · ${fresh.length}` : "Latest"}</h2>
              {latest.map((item) => (
                <Answer
                  key={`${item.kind}:${item.id}`}
                  item={item}
                  care={null}
                  part={parts[placeOfTopic(item.topic, brain)]}
                />
              ))}
            </section>
          ) : null
        }
      />
    );
  } else if (at.kind === "find")
    content = (
      <Find
        brain={brain}
        parts={parts}
        words={words}
        onWords={setWords}
        voice={voice}
        onVoice={speakIn}
        care={care}
        onTeach={
          edits && modern ? (question) => open({ kind: "own", question }) : null
        }
        onChat={askInChat}
      />
    );
  else if (at.kind === "part" && parts[at.part])
    content = (
      <Theme
        key={at.part}
        brain={brain}
        part={parts[at.part]}
        care={care}
        onAnswer={(id) => open({ kind: "ask", id })}
        onAdd={
          edits && modern ? () => open({ kind: "own", part: at.part }) : null
        }
      />
    );
  else if (at.kind === "own")
    content = (
      <Own
        key={own?.id ?? "new"}
        item={own}
        question={at.question ?? asks}
        onQuestion={ownKey ? undefined : setAsks}
        topic={at.part ?? null}
        parts={parts}
        brain={brain}
        text={ownKey ? (ownWords[ownKey] ?? own?.answer ?? "") : thought}
        onText={(next) => {
          const from = (now: string) =>
            typeof next === "function" ? next(now) : next;
          if (ownKey)
            setOwnWords((now) => ({
              ...now,
              [ownKey]: from(now[ownKey] ?? own?.answer ?? ""),
            }));
          else setThought(from);
        }}
        voice={voice}
        onVoice={speakIn}
        busy={busy}
        onSave={(words) => keepOwn(own, words)}
        onArchive={
          own
            ? async () => {
                const next = await working(async () => {
                  await archiveOwn(own.id);
                  return readBrain();
                });
                close();
                onChange(next);
              }
            : null
        }
      />
    );
  else if (at.kind === "say")
    content = (
      <Say
        brain={brain}
        text={thought}
        onText={setThought}
        chosen={chosen}
        onChoose={setChosen}
        onOther={() => open({ kind: "pick" })}
        voice={voice}
        onVoice={speakIn}
        busy={busy}
        onSave={keep}
      />
    );
  else if (at.kind === "pick")
    content = (
      <Pick
        brain={brain}
        parts={parts}
        onOpen={(id) => {
          setChosen(id);
          close();
        }}
      />
    );
  else if (!question || resting)
    content = (
      <Rest
        all={!today}
        count={given || answeredToday(brain)}
        tried={lastSaved ?? newAnswers(brain, 0)[0] ?? null}
        onMore={today ? () => setLimit(count + brain.per_sitting) : null}
      />
    );
  else {
    const was = isPrivate(brain, question.id);
    content = (
      <Question
        key={question.id}
        question={question}
        starts={
          at.kind === "today" && given + skips === 0 ? at.starts : undefined
        }
        opens={
          !brain.questions.some(
            (item) => item.day === question.day && item.answer,
          )
        }
        text={wordsOf(question)}
        onText={(next) =>
          setDrafts((now) => ({
            ...now,
            [question.id]:
              typeof next === "function"
                ? next(now[question.id] ?? wordsOf(question))
                : next,
          }))
        }
        place={
          at.kind === "ask"
            ? null
            : count < brain.per_sitting
              ? `${count + 1} of ${brain.per_sitting} today`
              : `${count + 1} today`
        }
        voice={voice}
        onVoice={speakIn}
        busy={busy}
        privacy={
          modern
            ? {
                on: hides[question.id] ?? was,
                was,
                set: (on) => setHides((now) => ({ ...now, [question.id]: on })),
              }
            : null
        }
        onSave={(answer) => keep(question, answer)}
        onSkip={
          question.answer
            ? null
            : async () => {
                await skip(question);
                setTrail([{ kind: "home" }, { kind: "today" }]);
              }
        }
      />
    );
  }

  const picked = learned
    ? learned.part
    : at.kind === "part"
      ? at.part
      : question && !resting
        ? (parts.find(({ day }) => day === question.day)?.at ?? null)
        : null;
  const openPart = (part: number) => {
    // A part that says nothing to a reader has nothing to open.
    if (!edits && !knownIn(part)) return;
    if (at.kind === "part")
      setTrail((now) => [...now.slice(0, -1), { kind: "part", part }]);
    else open({ kind: "part", part });
  };
  return (
    <div className={styles.screen} ref={screen}>
      <div className={styles.top}>
        <Breadcrumb
          onBack={deeper ? close : back}
          title={learned ? "Founders Brain" : nameOf(at, parts)}
        >
          {label}
        </Breadcrumb>
      </div>
      <div
        className={styles.stage}
        data-at={learned ? "learned" : at.kind}
        data-busy={thinking || undefined}
      >
        <div className={styles.brain}>
          <BrainGlass
            lit={lit}
            parts={learned || busy ? undefined : parts}
            picked={picked}
            grown={learned?.part}
            working={thinking}
            onOpen={
              home || at.kind === "part" || at.kind === "find"
                ? openPart
                : undefined
            }
          />
        </div>
        {content}
        {home ? (
          <Themes
            parts={parts}
            edits={edits}
            onOpen={openPart}
            onAdd={() => open(adds)}
          />
        ) : null}
      </div>
    </div>
  );
}

/** Today's few are given, or there is nothing left to answer. */
function Rest({
  all,
  count,
  tried,
  onMore,
}: {
  all: boolean;
  count: number;
  tried: BrainQuestion | null;
  onMore: (() => void) | null;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);
  return (
    <section className={styles.words} aria-labelledby={titleId}>
      <h1 id={titleId} ref={heading} tabIndex={-1}>
        {all ? "Every question is answered" : "Done for today"}
      </h1>
      <p className={styles.lead}>
        {all
          ? "Tap a part to read or change an answer."
          : count > 0
            ? `${count} new ${count === 1 ? "answer" : "answers"}. Your team can ask now.`
            : "The next ones wait for tomorrow."}
      </p>
      <div className={styles.two}>
        {tried ? (
          <button
            type="button"
            className={styles.primary}
            onClick={() => askInChat(tried.text)}
          >
            Try it
          </button>
        ) : null}
        {onMore ? (
          <button type="button" className={styles.secondary} onClick={onMore}>
            Keep going
          </button>
        ) : null}
      </div>
    </section>
  );
}

/** How long the learned step stays before it goes on by itself. */
export const LEARNED_MS = 3200;

/** One figure that rolls up by one as its part lights up. */
function Count({ from, to }: { from: number; to: number }) {
  const [shown, setShown] = useState(from);
  useEffect(() => {
    if (shown === to) return;
    const timer = window.setTimeout(() => setShown(to), lessMotion() ? 0 : 620);
    return () => window.clearTimeout(timer);
  }, [shown, to]);
  return (
    <b key={shown} className={shown === from ? undefined : styles.rolled}>
      {shown}
    </b>
  );
}

/**
 * The step after Save: the founder's own lines, the part that grew and its
 * count, then on by itself; one tap goes on at once. With less motion asked
 * for it waits for that tap.
 */
function LearnedStep({
  learned,
  parts,
  last,
  goesOn,
  onNext,
  onTry,
}: {
  learned: Learned;
  parts: readonly BrainPart[];
  last: boolean;
  /** Another question follows. */
  goesOn: boolean;
  onNext: () => void;
  onTry: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [still] = useState(lessMotion);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    if (still) return;
    const timer = window.setTimeout(onNext, LEARNED_MS);
    return () => window.clearTimeout(timer);
  }, [still, onNext]);
  const part = parts[learned.part];
  const known =
    learned.key === "own"
      ? (part?.answered ?? 0) + (part?.own.length ?? 0)
      : (part?.answered ?? 0);
  return (
    <section
      className={styles.words}
      aria-live="polite"
      data-part={learned.part}
    >
      <h1 ref={heading} tabIndex={-1}>
        {learned.edited ? "Updated" : "Learned"}
        <span className={styles.heard}>
          {" "}
          · {part?.name}, {part?.answered} of {part?.questions.length} answered
        </span>
      </h1>
      {part ? (
        <p className={styles.grew} aria-hidden="true">
          <part.Icon size={20} />
          {part.name}
          <Count from={learned.edited ? known : learned.before} to={known} />
        </p>
      ) : null}
      <ul className={styles.facts}>
        {learned.lines.map((line, index) => (
          <li key={index} style={{ "--at": index } as React.CSSProperties}>
            {line}
          </li>
        ))}
      </ul>
      <div className={styles.dock} data-two="">
        <button type="button" className={styles.secondary} onClick={onTry}>
          Try it
        </button>
        <button
          type="button"
          className={styles.primary}
          data-filling={still ? undefined : ""}
          style={{ "--fill": `${LEARNED_MS}ms` } as React.CSSProperties}
          onClick={onNext}
        >
          <span>{!goesOn ? "Done" : last ? "Finish" : "Next question"}</span>
          <ArrowRight size={18} aria-hidden="true" />
        </button>
      </div>
    </section>
  );
}

/** Where a thought belongs: the seven parts, each folded, with its questions. */
function Pick({
  brain,
  parts,
  onOpen,
}: {
  brain: OpenBrain;
  parts: readonly BrainPart[];
  onOpen: (id: string) => void;
}) {
  const titleId = useId();
  return (
    <section className={styles.all} aria-labelledby={titleId}>
      <h1 id={titleId}>Where does it belong?</h1>
      <p className={styles.lead}>
        {brain.answered} of {brain.total} answered
      </p>
      {parts.map((item) => (
        <details key={item.day} className={styles.fold}>
          <summary data-part={item.at}>
            <item.Icon size={20} aria-hidden="true" />
            <strong>{item.name}</strong>
            <span>
              {item.answered} of {item.questions.length}
            </span>
          </summary>
          <ol className={styles.list}>
            {item.questions.map((question) => (
              <li key={question.id}>
                <button type="button" onClick={() => onOpen(question.id)}>
                  <span
                    className={styles.tick}
                    data-done={!!question.answer || undefined}
                  >
                    {question.answer ? (
                      <Check size={14} aria-hidden="true" />
                    ) : (
                      question.number
                    )}
                  </span>
                  <span>
                    {question.text}
                    {question.skipped ? (
                      <small className={styles.skipped}> · Skipped</small>
                    ) : null}
                  </span>
                </button>
              </li>
            ))}
          </ol>
        </details>
      ))}
    </section>
  );
}

/** One question; keyed by question, so each starts from its answer. */
function Question({
  question,
  opens,
  text,
  onText,
  place,
  voice,
  onVoice,
  busy,
  starts,
  privacy,
  onSave,
  onSkip,
}: {
  question: BrainQuestion;
  /** The first of its part: Dipak's opening line leads in. */
  opens: boolean;
  text: string;
  onText: (next: Words) => void;
  /** Its place in today's few; null for one opened from the list. */
  place: string | null;
  voice: Voice;
  onVoice: (next: Voice) => void;
  busy: boolean;
  starts?: "speak" | "type";
  /** Who may see it; null where the server keeps no private answers. */
  privacy: Readonly<{
    on: boolean;
    set: (on: boolean) => void;
    was: boolean;
  }> | null;
  onSave: (answer: string) => Promise<void>;
  onSkip: (() => Promise<void>) | null;
}) {
  const [error, setError] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!starts) heading.current?.focus({ preventScroll: true });
  }, [starts]);
  const send = (work: () => Promise<void>) =>
    work().catch((problem: unknown) =>
      setError(
        problem instanceof Error
          ? problem.message
          : "Couldn’t save that. Try again.",
      ),
    );
  return (
    <form
      className={styles.words}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        const answer = text.trim();
        if (!busy && answer) void send(() => onSave(answer));
      }}
    >
      <p className={styles.place}>
        {place ? <b>{place}</b> : null}
        <span>{question.part}</span>
      </p>
      <h1
        ref={heading}
        tabIndex={-1}
        data-long={question.text.length > 64 || undefined}
      >
        {question.text}
      </h1>
      {opens && question.intro ? (
        <p className={styles.intro}>“{question.intro}”</p>
      ) : null}
      <Voicebox
        label="Your answer"
        text={text}
        onText={(next) => {
          setError("");
          onText(next);
        }}
        starts={starts}
        between={
          privacy ? (
            <OnlyYou on={privacy.on} disabled={busy} onChange={privacy.set} />
          ) : null
        }
        hint={
          privacy?.on
            ? "Owners and admins only. Your team never sees it."
            : undefined
        }
        changed={
          text.trim() !== (question.answer ?? "").trim() ||
          (privacy !== null && privacy.on !== privacy.was)
        }
        voice={voice}
        onVoice={onVoice}
        busy={busy}
        error={error}
        save="Save"
        side={
          onSkip ? (
            <button
              type="button"
              className={styles.quiet}
              disabled={busy}
              onClick={() => void send(onSkip)}
            >
              Skip
            </button>
          ) : (
            <button
              type="button"
              className={styles.quiet}
              disabled={busy}
              onClick={() => askInChat(question.text)}
            >
              Try it
            </button>
          )
        }
      />
    </form>
  );
}

/**
 * Something nobody asked: said or typed, then added to the question it fits
 * (the founder confirms or picks another), after what is kept there already.
 */
function Say({
  brain,
  text,
  onText,
  chosen,
  onChoose,
  onOther,
  voice,
  onVoice,
  busy,
  onSave,
}: {
  brain: OpenBrain;
  text: string;
  onText: (next: string) => void;
  chosen: string | null;
  onChoose: (id: string) => void;
  onOther: () => void;
  voice: Voice;
  onVoice: (next: Voice) => void;
  busy: boolean;
  onSave: (item: BrainQuestion, answer: string, words: string) => Promise<void>;
}) {
  const [error, setError] = useState("");
  const name = useId();
  const words = text.trim();
  const picked = brain.questions.find((item) => item.id === chosen);
  const fits = words ? questionsFor(words, brain) : [];
  const offers = picked
    ? [picked, ...fits.filter((item) => item.id !== picked.id)].slice(0, 3)
    : fits;
  const target = picked ?? offers[0];
  const now = useRef(text);
  useEffect(() => {
    now.current = text;
  }, [text]);
  const whole = target?.answer ? `${target.answer}\n\n${words}` : words;
  return (
    <form
      className={styles.words}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (busy || !words) return;
        if (!target) {
          onOther();
          return;
        }
        if (whole.length > MAX_ANSWER) {
          setError("That answer is full. Pick another question for this.");
          return;
        }
        onSave(target, whole, words).catch((problem: unknown) =>
          setError(
            problem instanceof Error
              ? problem.message
              : "Couldn’t save that. Try again.",
          ),
        );
      }}
    >
      <h1>What should your team know?</h1>
      <Voicebox
        label="Say or type it"
        text={text}
        onText={(next) => {
          setError("");
          onText(typeof next === "function" ? next(now.current) : next);
        }}
        voice={voice}
        onVoice={onVoice}
        busy={busy}
        error={error}
        save={target ? "Add" : "Choose where"}
        between={
          words && !busy ? (
            <fieldset className={styles.goes}>
              <legend>Goes with</legend>
              {offers.map((item) => (
                <label key={item.id}>
                  <input
                    type="radio"
                    name={name}
                    checked={item.id === target?.id}
                    onChange={() => {
                      setError("");
                      onChoose(item.id);
                    }}
                  />
                  <span>{item.text}</span>
                </label>
              ))}
              <button type="button" className={styles.quiet} onClick={onOther}>
                {offers.length ? "Another question" : "Choose a question"}
              </button>
            </fieldset>
          ) : null
        }
      />
    </form>
  );
}
