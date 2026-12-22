"use client";

/**
 * Founders Brain: the founder teaches the app the company, one gentle question
 * at a time, by voice or typing, and sees each answer land: his own lines, and
 * the part of the brain that grew. It opens on today's one question (Dipak's
 * guide, a few a day); every question is one tap away. Sellers get his answers
 * first in Ask Dipak and read them here, the new ones on top. Off for every
 * workspace until an operator turns it on: with it off, or for a seller, the
 * menu row draws nothing.
 *
 * Speaking uses Ask Dipak's own mic: the words land in the box to review, and
 * nothing is saved until Save. Where speech isn't supported there is typing.
 * What is shown back is cut from the founder's words, never written for him.
 */

import {
  ArrowRight,
  BrainCircuit,
  Check,
  Keyboard,
  ListChecks,
  LoaderCircle,
  Lock,
  MessageCircleQuestion,
  Mic,
  Plus,
  Square,
} from "lucide-react";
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
import {
  brainWho,
  hasMet,
  keepBrain,
  lastSeen,
  markMet,
  markSeen,
} from "./brain-kept";
import {
  answeredToday,
  linesOf,
  litOf,
  newAnswers,
  partsOf,
  questionsFor,
  type BrainPart,
  type OpenBrain,
} from "./brain-parts";
import { BrainSign } from "./brain-sign";
import {
  MAX_ANSWER,
  readBrain,
  saveAnswer,
  skipQuestion,
  type Brain,
  type BrainQuestion,
} from "./founders-brain-client";
import { askInChat, go } from "./nav";
import { useDictation } from "./use-dictation";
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
    if (brain) keepBrain(who, brain);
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
    if (brain) keepBrain(who, brain);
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
  if (brain?.enabled && brain.can_edit)
    return (
      <Interview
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
      ) : !brain.enabled ? (
        <div className={styles.note}>
          <p>Founders Brain isn’t on for your company yet.</p>
        </div>
      ) : (
        <Answers brain={brain} who={who} />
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
        <BrainSign size={128} lit={[]} working />
      </div>
      <div className={styles.ghost} aria-hidden="true">
        <i />
        <i />
        <i />
      </div>
    </div>
  );
}

/** The language a founder speaks in, kept on this device between visits. */
const VOICE_KEY = "sx.founders-brain.voice";
const VOICES = [
  ["hi-IN", "Hindi / Hinglish", "Hindi"],
  ["en-IN", "English", "English"],
  ["mr-IN", "Marathi", "Marathi"],
] as const;
type Voice = (typeof VOICES)[number][0];
function keptVoice(): Voice {
  try {
    const kept = window.localStorage.getItem(VOICE_KEY);
    return VOICES.find(([key]) => key === kept)?.[0] ?? "hi-IN";
  } catch {
    return "hi-IN";
  }
}

/** The seven parts and how much each knows; the one that just grew lights up. */
function Parts({
  parts,
  grown,
  before,
  onOpen,
  children,
}: {
  parts: readonly BrainPart[];
  grown?: number;
  /** The grown part's count before this answer, to count up from. */
  before?: number;
  onOpen?: (at: number) => void;
  children?: ReactNode;
}) {
  return (
    <div className={styles.parts} data-grown={grown !== undefined || undefined}>
      {parts.map((part) => {
        const mine = grown === part.at;
        const inside = (
          <>
            <part.Icon size={20} aria-hidden="true" />
            <strong>{part.name}</strong>
            <span>
              {mine && before !== undefined ? (
                <Count from={before} to={part.answered} />
              ) : (
                part.answered || null
              )}
            </span>
          </>
        );
        const props = {
          className: styles.part,
          "data-part": part.at,
          "data-known": part.answered > 0 || undefined,
          "data-grown": mine || undefined,
        };
        return onOpen ? (
          <button
            key={part.day}
            type="button"
            {...props}
            onClick={() => onOpen(part.at)}
          >
            {inside}
          </button>
        ) : (
          <div key={part.day} {...props}>
            {inside}
          </div>
        );
      })}
      {children}
    </div>
  );
}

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
 * What a seller reads, from the bell's "Founders Brain updated": what is new
 * since they last looked, in short, then every answer by part. Reading only.
 */
function Answers({ brain, who }: { brain: OpenBrain; who: string | null }) {
  const titleId = useId();
  const parts = partsOf(brain);
  // The line is drawn once, as the page opens: reading doesn't empty it.
  const [since] = useState(() => lastSeen(who));
  useEffect(() => markSeen(who), [who]);
  // The first time everything would be new: then the latest few lead in.
  const fresh = since ? newAnswers(brain, since) : [];
  const latest = fresh.length
    ? fresh.slice(0, 6)
    : newAnswers(brain, 0).slice(0, 3);
  const known = parts.filter((part) => part.answered);
  return (
    <section className={styles.stage} aria-labelledby={titleId}>
      <div className={styles.brain}>
        <BrainSign size={112} lit={litOf(parts)} />
      </div>
      <h1 id={titleId}>Your founder’s answers</h1>
      {known.length === 0 ? (
        <p className={styles.lead}>
          No answers yet. They show here once your founder adds them.
        </p>
      ) : (
        <>
          <button
            type="button"
            className={styles.primary}
            onClick={() => askInChat("")}
          >
            <MessageCircleQuestion size={18} aria-hidden="true" />
            Ask a question
          </button>
          {latest.length ? (
            <section className={styles.fresh} aria-label="New answers">
              <h2>{fresh.length ? `New · ${fresh.length}` : "Latest"}</h2>
              {latest.map((item) => (
                <Short key={item.id} item={item} />
              ))}
            </section>
          ) : null}
          <section className={styles.fresh} aria-label="All answers">
            <h2>All answers</h2>
            {known.map((part) => (
              <details key={part.day} className={styles.fold}>
                <summary data-part={part.at}>
                  <part.Icon size={20} aria-hidden="true" />
                  <strong>{part.name}</strong>
                  <span>{part.answered}</span>
                </summary>
                {part.questions
                  .filter((item) => item.answer)
                  .map((item) => (
                    <Short key={item.id} item={item} />
                  ))}
              </details>
            ))}
          </section>
        </>
      )}
    </section>
  );
}

/** An answer in two lines under its question; a tap opens the rest. */
function Short({ item }: { item: BrainQuestion }) {
  const [open, setOpen] = useState(false);
  return (
    <button
      type="button"
      className={styles.short}
      aria-expanded={open}
      onClick={() => setOpen(!open)}
    >
      <small>{item.text}</small>
      <span data-open={open || undefined}>{item.answer}</span>
    </button>
  );
}

type At =
  | Readonly<{ kind: "today" }>
  | Readonly<{ kind: "ask"; id: string }>
  | Readonly<{ kind: "all"; part?: number; pick?: boolean }>
  | Readonly<{ kind: "say" }>;

/** An answer that has just landed, for the step that shows it. */
type Learned = Readonly<{
  question: BrainQuestion;
  lines: readonly string[];
  part: number;
  before: number;
  edited: boolean;
}>;

function Interview({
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
  const [trail, setTrail] = useState<readonly At[]>(() => [
    { kind: ask === "new" ? "say" : "today" },
  ]);
  const at = trail[trail.length - 1];
  const deeper = trail.length > 1;
  const open = (next: At) => setTrail((now) => [...now, next]);
  const close = useCallback(
    () => setTrail((now) => (now.length > 1 ? now.slice(0, -1) : now)),
    [],
  );
  // The phone's Back steps out of a chosen question or the list first.
  useBackClose(deeper, close);

  const [voice, setVoice] = useState<Voice>(keptVoice);
  const [learned, setLearned] = useState<Learned | null>(null);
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
  const [met, setMet] = useState(
    () => ask !== null || brain.answered > 0 || hasMet(who),
  );
  const [thought, setThought] = useState(() => keptWords(who, NEW_WORDS));
  const [chosen, setChosen] = useState<string | null>(null);
  const [lastSaved, setLastSaved] = useState<BrainQuestion | null>(null);
  /** Words not saved yet, by question: a look at the list keeps them, and so
   *  do leaving the page and closing the app (keepWords). */
  const [drafts, setDrafts] = useState<Readonly<Record<string, string>>>({});
  const wordsOf = (item: BrainQuestion) =>
    drafts[item.id] ?? (keptWords(who, item.id) || item.answer || "");
  useEffect(() => {
    for (const item of brain.questions) {
      const words = drafts[item.id];
      if (words !== undefined)
        keepWords(who, item.id, words === item.answer ? "" : words);
    }
  }, [brain, drafts, who]);
  useEffect(() => keepWords(who, NEW_WORDS, thought), [thought, who]);

  const parts = useMemo(() => partsOf(brain), [brain]);
  const count = Math.max(answeredToday(brain), given) + skips;
  const today = brain.questions.find((item) => item.id === brain.next);
  const question =
    at.kind === "ask"
      ? brain.questions.find((item) => item.id === at.id)
      : at.kind === "today"
        ? today
        : undefined;
  const resting = at.kind === "today" && Boolean(today) && count >= limit;

  const speakIn = (next: Voice) => {
    setVoice(next);
    try {
      window.localStorage.setItem(VOICE_KEY, next);
    } catch {
      // A private window keeps nothing; the choice holds for this visit.
    }
  };

  /** Keeps an answer, then shows what of it landed where. */
  const keep = async (item: BrainQuestion, answer: string, words = answer) => {
    setBusy(true);
    try {
      // The brain is seen working for a moment, however quick the server is.
      const [next] = await Promise.all([
        saveAnswer(item.id, answer),
        new Promise((done) => setTimeout(done, lessMotion() ? 0 : 900)),
      ]);
      const part = parts.find(({ day }) => day === item.day);
      setLearned({
        question: item,
        lines: linesOf(words),
        part: part?.at ?? 0,
        before: part?.answered ?? 0,
        edited: Boolean(item.answer),
      });
      if (!item.answer) setGiven((now) => now + 1);
      // Saved: nothing of it waits on this device, even if he has left.
      keepWords(who, item.id, "");
      setDrafts((now) => ({ ...now, [item.id]: answer }));
      if (at.kind === "say") {
        keepWords(who, NEW_WORDS, "");
        setThought("");
      }
      setLastSaved(item);
      onChange(next);
    } finally {
      setBusy(false);
    }
  };

  const goOn = useCallback(() => {
    setLearned(null);
    setThought("");
    setChosen(null);
    // A changed answer goes back to where it was opened from; a new one on to
    // the next open question.
    setTrail((now) =>
      learned?.edited && now.length > 1
        ? now.slice(0, -1)
        : [{ kind: "today" }],
    );
  }, [learned]);

  const meet = !met && !learned;
  const lit = litOf(parts);
  const label = meet
    ? to
    : at.kind === "all" || !deeper
      ? deeper
        ? "Founders Brain"
        : to
      : trail[trail.length - 2].kind === "all"
        ? "All questions"
        : "Founders Brain";

  let content: ReactNode;
  if (learned)
    content = (
      <LearnedStep
        learned={learned}
        parts={parts}
        last={!brain.next || count >= limit}
        onNext={goOn}
        onTry={() => askInChat(learned.question.text)}
      />
    );
  else if (meet)
    content = (
      <Meet
        onStart={() => {
          markMet(who);
          setMet(true);
        }}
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
        onOther={() => open({ kind: "all", pick: true })}
        voice={voice}
        onVoice={speakIn}
        busy={busy}
        onSave={keep}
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
  else
    content = (
      <Question
        key={question.id}
        question={question}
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
        onSave={(answer) => keep(question, answer)}
        onSkip={
          question.answer
            ? null
            : async () => {
                setBusy(true);
                try {
                  const next = await skipQuestion(question.id);
                  setSkips((now) => now + 1);
                  onChange(next);
                  setTrail([{ kind: "today" }]);
                } finally {
                  setBusy(false);
                }
              }
        }
      />
    );

  return (
    <div className={styles.screen}>
      <div className={styles.top}>
        <Breadcrumb onBack={deeper ? close : back} title="Founders Brain">
          {label}
        </Breadcrumb>
        {at.kind !== "all" && !meet && !learned ? (
          <button
            type="button"
            className={styles.allOpen}
            onClick={() => open({ kind: "all" })}
          >
            <ListChecks size={18} aria-hidden="true" />
            All questions
          </button>
        ) : null}
      </div>
      {at.kind === "all" && !learned ? (
        <All
          brain={brain}
          parts={parts}
          part={at.part}
          pick={at.pick}
          onOpen={(id) => {
            if (at.pick) {
              setChosen(id);
              close();
            } else open({ kind: "ask", id });
          }}
        />
      ) : (
        <div
          className={styles.stage}
          data-learned={learned ? "" : undefined}
          data-busy={busy || undefined}
        >
          <div className={styles.brain}>
            <BrainSign
              key={learned ? learned.question.id : "brain"}
              size={128}
              lit={lit}
              grown={learned?.part}
              working={busy}
            />
          </div>
          {content}
          {!learned && !meet && !deeper ? (
            <section className={styles.knows} aria-label="What it knows">
              <h2>What it knows</h2>
              <Parts
                parts={parts}
                onOpen={(part) => open({ kind: "all", part })}
              >
                {at.kind === "say" ? null : (
                  <button
                    type="button"
                    className={styles.part}
                    data-add=""
                    aria-label="Add something new"
                    onClick={() => open({ kind: "say" })}
                  >
                    <Plus size={20} aria-hidden="true" />
                    <strong>Add</strong>
                  </button>
                )}
              </Parts>
            </section>
          ) : null}
        </div>
      )}
    </div>
  );
}

/** The first visit, before the first answer: what this is, in three lines. */
function Meet({ onStart }: { onStart: () => void }) {
  const titleId = useId();
  return (
    <section className={styles.words} aria-labelledby={titleId}>
      <h1 id={titleId}>Teach your team once</h1>
      <ul className={styles.meet}>
        <li>
          <Mic size={20} aria-hidden="true" />
          Answer one question at a time, by voice or typing
        </li>
        <li>
          <MessageCircleQuestion size={20} aria-hidden="true" />A seller asks,
          and your answer comes first, in your words
        </li>
        <li>
          <Lock size={20} aria-hidden="true" />
          Shown only to people in your company
        </li>
      </ul>
      <button type="button" className={styles.primary} onClick={onStart}>
        Start
        <ArrowRight size={18} aria-hidden="true" />
      </button>
    </section>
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

/**
 * The step after Save: the founder's own lines, the part that grew and its
 * count, then on by itself; one tap goes on at once. With less motion asked
 * for it waits for that tap.
 */
function LearnedStep({
  learned,
  parts,
  last,
  onNext,
  onTry,
}: {
  learned: Learned;
  parts: readonly BrainPart[];
  last: boolean;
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
  return (
    <section className={styles.words} aria-live="polite">
      <h1 ref={heading} tabIndex={-1}>
        {learned.edited ? "Updated" : "Learned"}
        <span className={styles.heard}>
          {" "}
          · {part?.name}, {part?.answered} of {part?.questions.length} answered
        </span>
      </h1>
      <ul className={styles.facts} data-part={learned.part}>
        {learned.lines.map((line, index) => (
          <li key={index} style={{ "--at": index } as React.CSSProperties}>
            <Check size={16} strokeWidth={3} aria-hidden="true" />
            <span>{line}</span>
          </li>
        ))}
      </ul>
      <Parts
        parts={parts}
        grown={learned.part}
        before={learned.edited ? undefined : learned.before}
      />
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
          <span>
            {learned.edited ? "Done" : last ? "Finish" : "Next question"}
          </span>
          <ArrowRight size={18} aria-hidden="true" />
        </button>
      </div>
    </section>
  );
}

/** The seven parts, each folded to a line, with its questions. */
function All({
  brain,
  parts,
  part,
  pick = false,
  onOpen,
}: {
  brain: OpenBrain;
  parts: readonly BrainPart[];
  part?: number;
  /** Choosing where a thought belongs, not opening a question. */
  pick?: boolean;
  onOpen: (id: string) => void;
}) {
  const titleId = useId();
  return (
    <section className={styles.all} aria-labelledby={titleId}>
      <h1 id={titleId}>{pick ? "Where does it belong?" : "All questions"}</h1>
      <p className={styles.lead}>
        {brain.answered} of {brain.total} answered
      </p>
      {parts.map((item) => (
        <details
          key={item.day}
          className={styles.fold}
          open={item.at === part || undefined}
        >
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

/** New words, or how they follow from the ones in the box now. */
type Words = string | ((now: string) => string);

/** The answer box, the big mic under it, and Save once there are words. */
function Voicebox({
  label,
  text,
  onText,
  voice,
  onVoice,
  busy,
  error,
  save,
  side,
  between,
  changed = true,
}: {
  label: string;
  text: string;
  onText: (next: Words) => void;
  voice: Voice;
  onVoice: (next: Voice) => void;
  busy: boolean;
  error: string;
  /** What Save says. */
  save: string;
  /** Beside the mic while there is nothing to save. */
  side?: ReactNode;
  /** Under the box, above the controls. */
  between?: ReactNode;
  /** The words differ from what is kept already. */
  changed?: boolean;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const fieldId = useId();
  const hintId = useId();
  const { supported, listening, opening, toggle } = useDictation({
    language: voice,
    onWords: (words) => {
      if (words)
        onText((now) =>
          [now.trim(), words].filter(Boolean).join(" ").slice(0, MAX_ANSWER),
        );
    },
    onFail: () =>
      notify({
        id: "founders-brain-mic",
        tone: "info",
        title: "Please type your answer",
        message:
          "The microphone isn’t available, or access was declined. Your words are kept.",
      }),
  });
  // The box is as tall as its words, up to about ten lines.
  useLayoutEffect(() => {
    const box = field.current;
    if (!box) return;
    box.style.height = "auto";
    if (box.scrollHeight)
      box.style.height = `${Math.min(box.scrollHeight, 264)}px`;
  }, [text]);
  const words = Boolean(text.trim());
  const ready = words && changed;
  return (
    <>
      <div
        className={styles.box}
        data-words={words || undefined}
        data-listening={listening || undefined}
      >
        <label className={styles.heard} htmlFor={fieldId}>
          {label}
        </label>
        <textarea
          ref={field}
          id={fieldId}
          className={styles.input}
          rows={1}
          maxLength={MAX_ANSWER}
          value={text}
          placeholder={supported ? label : "Type your answer"}
          readOnly={busy}
          onChange={(event) => onText(event.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={hintId}
        />
      </div>
      <p
        id={hintId}
        className={error ? styles.fieldError : styles.hint}
        role="status"
      >
        {error ||
          (listening
            ? opening
              ? "Opening the microphone…"
              : "Listening… Pause or tap Stop, and your words appear here."
            : "Your team gets this in your words. You can change it later.")}
      </p>
      {between}
      <div
        className={styles.dock}
        data-ready={ready || undefined}
        data-typed={supported ? undefined : ""}
      >
        {/* What is being said isn't in the box yet: nothing but Stop. */}
        {ready && !listening ? null : (
          <div className={styles.side}>{listening ? null : side}</div>
        )}
        {supported ? (
          <button
            type="button"
            className={styles.mic}
            aria-pressed={listening}
            disabled={busy}
            onClick={toggle}
          >
            <span className={styles.micDisc}>
              {listening ? (
                <Square size={22} fill="currentColor" aria-hidden="true" />
              ) : (
                <Mic size={ready ? 22 : 30} aria-hidden="true" />
              )}
            </span>
            <span
              className={ready && !listening ? styles.heard : styles.micWord}
            >
              {listening ? "Stop" : "Speak"}
            </span>
          </button>
        ) : null}
        {ready && !listening ? (
          <button type="submit" className={styles.primary} disabled={busy}>
            {busy ? (
              <LoaderCircle
                className={styles.spin}
                size={18}
                aria-hidden="true"
              />
            ) : null}
            {save}
          </button>
        ) : listening ? (
          <div className={styles.side} />
        ) : supported ? (
          <div className={styles.side}>
            <label className={styles.language}>
              <span aria-hidden="true">
                {VOICES.find(([key]) => key === voice)?.[2]}
              </span>
              <select
                aria-label="Language you speak in"
                value={voice}
                disabled={busy}
                onChange={(event) => onVoice(event.target.value as Voice)}
              >
                {VOICES.map(([key, name]) => (
                  <option key={key} value={key}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          </div>
        ) : (
          <button
            type="button"
            className={styles.secondary}
            onClick={() => field.current?.focus()}
          >
            <Keyboard size={18} aria-hidden="true" />
            Type
          </button>
        )}
      </div>
    </>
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
  onSave: (answer: string) => Promise<void>;
  onSkip: (() => Promise<void>) | null;
}) {
  const [error, setError] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);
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
      <h1 ref={heading} tabIndex={-1}>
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
        changed={text.trim() !== (question.answer ?? "").trim()}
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
