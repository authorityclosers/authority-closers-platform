"use client";

/**
 * Founders Brain's places beside the interview: its first screen with the next
 * question and "Ask the brain", what a search finds, one theme's answers, and
 * the company's own questions. Whoever may not teach it reads the same places
 * without a way to change anything, and never hears that a private answer
 * exists (the server leaves those out).
 */
import {
  ArrowRight,
  AudioLines,
  ChevronRight,
  Keyboard,
  Lock,
  MessageCircleQuestion,
  Mic,
  PencilLine,
  Plus,
  Search,
  Square,
  X,
} from "lucide-react";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import {
  findHere,
  isPrivate,
  knownOf,
  placeOfTopic,
  type BrainPart,
  type OpenBrain,
} from "./brain-parts";
import {
  SpokenIn,
  Voicebox,
  useTall,
  type Voice,
  type Words,
} from "./brain-voice";
import {
  MAX_ANSWER,
  MAX_QUESTION,
  searchBrain,
  type BrainHit,
  type BrainQuestion,
  type OwnAnswer,
  type OwnWords,
} from "./founders-brain-client";
import { LastDay } from "./brain-last-day";
import { useDictation } from "./use-dictation";
import knob from "../ui/knob.module.css";
import styles from "./founders-brain.module.css";

export const said = (problem: unknown) =>
  problem instanceof Error ? problem.message : "Couldn’t save that. Try again.";

/** Who sees an answer: the whole company, or only its owners and admins. */
export function OnlyYou({
  on,
  disabled = false,
  onChange,
}: {
  on: boolean;
  disabled?: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label="Only you"
      className={styles.only}
      disabled={disabled}
      onClick={() => onChange(!on)}
    >
      <Lock size={18} aria-hidden="true" />
      <span>
        Only you
        <small>{on ? "Owners and admins" : "Your team sees it"}</small>
      </span>
      <i className={knob.knob} data-on={on || undefined} aria-hidden="true" />
    </button>
  );
}

/** An answer of either kind, as the lists show it. */
export type Kept = BrainHit;

export const keptOf = (brain: OpenBrain, item: BrainQuestion): Kept => ({
  id: item.id,
  kind: "asked",
  topic: item.part,
  question: item.text,
  answer: item.answer ?? "",
  owner_only: isPrivate(brain, item.id),
});
export const ownOf = (item: OwnAnswer): Kept => ({
  id: item.id,
  kind: "own",
  topic: item.topic,
  question: item.question,
  answer: item.answer,
  owner_only: item.owner_only,
});

/** The latest answers first, the guide's and the company's own, given or
 *  changed after `since`. */
export function newKept(brain: OpenBrain, since: number): Kept[] {
  const when = (at?: string | null) => Date.parse(at ?? "") || 0;
  return [
    ...(brain.own ?? []).map((item) => ({
      at: when(item.updated_at),
      kept: ownOf(item),
    })),
    ...brain.questions
      .filter((item) => item.answer)
      .map((item) => ({
        at: when(item.answered_at),
        kept: keptOf(brain, item),
      })),
  ]
    .filter(({ at }) => at > since)
    .sort((a, b) => b.at - a.at)
    .map(({ kept }) => kept);
}

/** What was found, as the brain has it now: a switch just changed stays so
 *  while the server is asked again. */
function asKept(brain: OpenBrain, hit: BrainHit): Kept {
  if (hit.kind === "own") {
    const item = brain.own?.find(({ id }) => id === hit.id);
    return item ? ownOf(item) : hit;
  }
  const item = brain.questions.find(({ id }) => id === hit.id);
  return item?.answer ? keptOf(brain, item) : hit;
}

/** What may be done with an answer; nothing for someone who only reads. */
export type Care = Readonly<{
  edit: (item: Kept) => void;
  /** Missing where the server keeps no private answers. */
  hide?: (item: Kept, on: boolean) => Promise<void>;
  /** Who said yes to it and its last day, where that is kept. */
  stamp?: (item: Kept) => ReactNode;
}> | null;

/** The question in small and its answer; a tap opens the rest of it. */
export function Answer({
  item,
  care,
  part,
  big = false,
}: {
  item: Kept;
  care: Care;
  /** Its theme, where the list holds several. */
  part?: BrainPart;
  /** The best one found: in full, in large letters. */
  big?: boolean;
}) {
  const [open, setOpen] = useState(big);
  /** What was just chosen, until the brain has it. */
  const [asked, setAsked] = useState<boolean | null>(null);
  const [error, setError] = useState("");
  const hidden = asked ?? item.owner_only;
  return (
    <article
      className={styles.answer}
      data-part={part?.at}
      data-big={big || undefined}
      data-long={item.answer.length > 220 || undefined}
    >
      <button
        type="button"
        className={styles.short}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <small>
          {part ? <part.Icon size={16} aria-hidden="true" /> : null}
          {item.question}
        </small>
        <span data-open={open || undefined}>{item.answer}</span>
        {hidden && care && !open ? (
          <em>
            <Lock size={14} aria-hidden="true" />
            Only you
          </em>
        ) : null}
      </button>
      {open && care?.stamp ? care.stamp(item) : null}
      {open && care ? (
        <div className={styles.care}>
          {care.hide ? (
            <OnlyYou
              on={hidden}
              disabled={asked !== null}
              onChange={(on) => {
                setError("");
                setAsked(on);
                care.hide!(item, on)
                  .catch((problem: unknown) => setError(said(problem)))
                  .finally(() => setAsked(null));
              }}
            />
          ) : null}
          <button
            type="button"
            className={styles.edit}
            onClick={() => care.edit(item)}
          >
            <PencilLine size={18} aria-hidden="true" />
            Edit
          </button>
        </div>
      ) : null}
      {error ? (
        <p className={styles.fieldError} role="alert">
          {error}
        </p>
      ) : null}
    </article>
  );
}

/** The way into the search, drawn as its field. */
function AskField({ big, onAsk }: { big: boolean; onAsk: () => void }) {
  return (
    <button
      type="button"
      className={styles.askField}
      data-big={big || undefined}
      onClick={onAsk}
    >
      <Search size={20} aria-hidden="true" />
      Ask the brain
    </button>
  );
}

/** The first screen: how much it knows, the next question, the search. */
export function Hub({
  brain,
  next,
  busy,
  fresh,
  onAnswer,
  onSkip,
  onAsk,
  onAdd,
  onTalk = null,
  waits = "",
  team = null,
  onWonder = null,
}: {
  brain: OpenBrain;
  /** Where the interview goes on; null once all are answered. */
  next: BrainQuestion | null;
  busy: boolean;
  /** What is new, for someone who reads. */
  fresh?: ReactNode;
  onAnswer: (by: "speak" | "type") => void;
  onSkip: () => void;
  onAsk: () => void;
  onAdd: () => void;
  /** One long talk about everything; not with an older server. */
  onTalk?: (() => void) | null;
  /** Such a talk was begun and is not kept yet: what the button says. */
  waits?: string;
  /** What the team asked, or a seller's own questions. */
  team?: ReactNode;
  /** A seller asks what the brain does not know. */
  onWonder?: (() => void) | null;
}) {
  const titleId = useId();
  const known = knownOf(brain);
  if (!brain.can_edit)
    return (
      <section className={styles.words} aria-labelledby={titleId}>
        <h1 id={titleId}>
          {known ? "Ask your founder’s brain" : "The brain is still empty"}
        </h1>
        <p className={styles.lead}>
          {known
            ? `${known} ${known === 1 ? "answer" : "answers"}, in your founder’s own words`
            : "No answers yet. They show here once your founder adds them."}
        </p>
        {known ? <AskField big onAsk={onAsk} /> : null}
        {onWonder ? (
          <button type="button" className={styles.add} onClick={onWonder}>
            <MessageCircleQuestion size={20} aria-hidden="true" />
            Ask your founder something new
          </button>
        ) : null}
        {team}
        {fresh}
      </section>
    );
  return (
    <section className={styles.words} aria-labelledby={titleId}>
      <p className={styles.known}>
        {known ? (
          <>
            It knows <b>{brain.answered}</b> of {brain.total} answers
            {brain.own?.length ? ` and ${brain.own.length} of your own` : ""}
          </>
        ) : (
          "Your first answer lights it up"
        )}
      </p>
      <h1 id={titleId} data-long={(next?.text.length ?? 0) > 64 || undefined}>
        {next ? next.text : "Every question is answered"}
      </h1>
      {next ? (
        <div className={styles.go}>
          <button
            type="button"
            className={styles.quiet}
            disabled={busy}
            onClick={() => onAnswer("type")}
          >
            <Keyboard size={18} aria-hidden="true" />
            Type
          </button>
          <button
            type="button"
            className={styles.mic}
            disabled={busy}
            onClick={() => onAnswer("speak")}
          >
            <span className={styles.micDisc}>
              <Mic size={30} aria-hidden="true" />
            </span>
            <span className={styles.micWord}>Answer now</span>
          </button>
          <button
            type="button"
            className={styles.quiet}
            disabled={busy}
            onClick={onSkip}
          >
            Skip
          </button>
        </div>
      ) : (
        <button type="button" className={styles.primary} onClick={onAdd}>
          <Plus size={18} aria-hidden="true" />
          Add your own question
        </button>
      )}
      {onTalk ? (
        <button
          type="button"
          className={styles.freely}
          disabled={busy}
          onClick={onTalk}
        >
          <AudioLines size={20} aria-hidden="true" />
          {waits || "Or talk freely"}
        </button>
      ) : null}
      {team}
      {known ? (
        <AskField big={false} onAsk={onAsk} />
      ) : (
        <p className={styles.promise}>
          <Lock size={16} aria-hidden="true" />
          Only people in your company see the answers
        </p>
      )}
    </section>
  );
}

/** The seven themes, one line each, and the way to add what is missing. */
export function Themes({
  parts,
  edits,
  onOpen,
  onAdd,
}: {
  parts: readonly BrainPart[];
  edits: boolean;
  onOpen: (part: number) => void;
  onAdd: () => void;
}) {
  const shown = parts.filter(
    (part) => edits || part.answered + part.own.length > 0,
  );
  if (!shown.length) return null;
  return (
    <section className={styles.themes} aria-label="What it knows">
      <ul>
        {shown.map((part) => {
          const known = part.answered + part.own.length;
          return (
            <li key={part.day}>
              <button
                type="button"
                data-part={part.at}
                data-known={known > 0 || undefined}
                onClick={() => onOpen(part.at)}
              >
                <part.Icon size={22} aria-hidden="true" />
                <strong>{part.name}</strong>
                <span>
                  {edits
                    ? `${part.answered} of ${part.questions.length}${
                        part.own.length ? ` and ${part.own.length} own` : ""
                      }`
                    : known}
                </span>
                <ChevronRight size={18} aria-hidden="true" />
              </button>
            </li>
          );
        })}
      </ul>
      {edits ? (
        <button type="button" className={styles.add} onClick={onAdd}>
          <Plus size={20} aria-hidden="true" />
          Add your own question and answer
        </button>
      ) : null}
    </section>
  );
}

/** One theme: what it knows, then what is still open. */
export function Theme({
  brain,
  part,
  care,
  onAnswer,
  onAdd,
}: {
  brain: OpenBrain;
  part: BrainPart;
  care: Care;
  onAnswer: (id: string) => void;
  onAdd: (() => void) | null;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, [part.at]);
  const known = [
    ...part.own.map(ownOf),
    ...part.questions
      .filter((item) => item.answer)
      .map((item) => keptOf(brain, item)),
  ];
  const open = care ? part.questions.filter((item) => !item.answer) : [];
  return (
    <section
      className={`${styles.words} ${styles.theme}`}
      aria-labelledby={titleId}
      data-part={part.at}
    >
      <header>
        <h1 id={titleId} ref={heading} tabIndex={-1}>
          {part.name}
        </h1>
        <span>
          {care
            ? `${part.answered} of ${part.questions.length} answered`
            : `${known.length} ${known.length === 1 ? "answer" : "answers"}`}
        </span>
      </header>
      {known.length ? (
        <div className={styles.answers}>
          {known.map((item) => (
            <Answer key={`${item.kind}:${item.id}`} item={item} care={care} />
          ))}
        </div>
      ) : care ? null : (
        <p className={styles.lead}>No answers here yet.</p>
      )}
      {open.length ? (
        <>
          <h2>To answer</h2>
          <ul className={styles.open}>
            {open.map((item) => (
              <li key={item.id}>
                <button type="button" onClick={() => onAnswer(item.id)}>
                  <span>
                    {item.text}
                    {item.skipped ? <small> · Skipped</small> : null}
                  </span>
                  <Mic size={20} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {onAdd ? (
        <button type="button" className={styles.add} onClick={onAdd}>
          <Plus size={20} aria-hidden="true" />
          Add your own
        </button>
      ) : null}
    </section>
  );
}

/** The server is asked once the typing rests this long. */
export const REST_MS = 260;
/** On a slow line what this screen finds by itself stands in by now. */
const SLOW_MS = 1800;

/** "Ask the brain": what it finds is the answer itself, the best one large. */
export function Find({
  brain,
  parts,
  words,
  onWords,
  voice,
  onVoice,
  care,
  onTeach,
  onChat,
  onFounder = null,
}: {
  brain: OpenBrain;
  parts: readonly BrainPart[];
  words: string;
  onWords: (words: string) => void;
  voice: Voice;
  onVoice: (next: Voice) => void;
  care: Care;
  /** Answer it now, where one may. */
  onTeach: ((question: string) => void) | null;
  onChat: (question: string) => void;
  /** Someone who only reads may ask the founder. */
  onFounder?: ((question: string) => void) | null;
}) {
  const field = useRef<HTMLInputElement>(null);
  const fieldId = useId();
  const asked = words.trim();
  const [heard, setHeard] = useState<{
    asked: string;
    hits: readonly BrainHit[] | null;
  } | null>(null);
  useLayoutEffect(() => field.current?.focus({ preventScroll: true }), []);
  useEffect(() => {
    if (asked.length < 2) return;
    const controller = new AbortController();
    let slow = 0;
    const timer = window.setTimeout(() => {
      slow = window.setTimeout(
        () =>
          setHeard((now) =>
            now?.asked === asked ? now : { asked, hits: null },
          ),
        SLOW_MS,
      );
      searchBrain(asked, controller.signal)
        .then(({ hits }) => setHeard({ asked, hits }))
        // An older server, or no line: what this screen finds stands.
        .catch(() => {
          if (!controller.signal.aborted) setHeard({ asked, hits: null });
        })
        .finally(() => window.clearTimeout(slow));
    }, REST_MS);
    return () => {
      window.clearTimeout(timer);
      window.clearTimeout(slow);
      controller.abort();
    };
    // Asked again after a change here, so a switch shows as it is kept.
  }, [asked, brain]);
  /** New words; begun afresh, nothing found before stays under them. */
  const say = (next: string) => {
    if (next.trim().length < 2) setHeard(null);
    onWords(next);
  };
  const { supported, listening, toggle } = useDictation({
    language: voice,
    onWords: (next) => {
      if (next) onWords(next.slice(0, 200));
    },
    onFail: () => field.current?.focus(),
  });
  const settled = heard?.asked === asked;
  // What was found stands until the next answer is here, so nothing jumps
  // while one types. The server's word is the last: it knows the meaning.
  const hits = (heard ? (heard.hits ?? findHere(heard.asked, brain)) : []).map(
    (hit) => asKept(brain, hit),
  );
  const latest = newKept(brain, -1).slice(0, 4);
  return (
    <section className={`${styles.words} ${styles.find}`}>
      <form
        role="search"
        className={styles.field}
        data-listening={listening || undefined}
        onSubmit={(event) => {
          event.preventDefault();
          field.current?.blur();
        }}
      >
        <Search size={22} aria-hidden="true" />
        <label className={styles.heard} htmlFor={fieldId}>
          Ask the brain
        </label>
        <input
          ref={field}
          id={fieldId}
          type="search"
          enterKeyHint="search"
          autoComplete="off"
          maxLength={200}
          value={words}
          placeholder={listening ? "Listening…" : "Ask the brain"}
          onChange={(event) => say(event.target.value)}
        />
        {words ? (
          <button
            type="button"
            aria-label="Clear"
            onClick={() => {
              say("");
              field.current?.focus();
            }}
          >
            <X size={20} aria-hidden="true" />
          </button>
        ) : supported ? (
          <span className={styles.speaks}>
            {listening ? null : <SpokenIn voice={voice} onVoice={onVoice} />}
            <button
              type="button"
              aria-label={listening ? "Stop" : "Speak"}
              aria-pressed={listening}
              onClick={toggle}
            >
              {listening ? (
                <Square size={18} fill="currentColor" aria-hidden="true" />
              ) : (
                <Mic size={20} aria-hidden="true" />
              )}
            </button>
          </span>
        ) : null}
      </form>
      <div aria-live="polite" className={styles.found}>
        {asked.length < 2 ? (
          latest.length ? (
            <>
              <h2>Latest answers</h2>
              <ul className={styles.open}>
                {latest.map((item) => (
                  <li key={`${item.kind}:${item.id}`}>
                    <button
                      type="button"
                      onClick={() => onWords(item.question.slice(0, 200))}
                    >
                      <span>{item.question}</span>
                      <ArrowRight size={18} aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            </>
          ) : null
        ) : hits.length ? (
          hits.map((item, at) => (
            <Answer
              // The best one opens large, so it is a new one when it changes.
              key={`${item.kind}:${item.id}:${at === 0}`}
              item={item}
              care={care}
              part={parts[placeOfTopic(item.topic, brain)]}
              big={at === 0}
            />
          ))
        ) : settled ? (
          <div className={styles.none}>
            <h1>No answer to that yet</h1>
            <div className={styles.two}>
              {onTeach ? (
                <button
                  type="button"
                  className={styles.primary}
                  onClick={() => onTeach(asked)}
                >
                  Answer it now
                </button>
              ) : onFounder ? (
                <button
                  type="button"
                  className={styles.primary}
                  onClick={() => onFounder(asked)}
                >
                  Ask your founder
                </button>
              ) : null}
              <button
                type="button"
                className={
                  onTeach || onFounder ? styles.secondary : styles.primary
                }
                onClick={() => onChat(asked)}
              >
                <MessageCircleQuestion size={18} aria-hidden="true" />
                Ask Dipak
              </button>
            </div>
          </div>
        ) : (
          <div className={styles.ghost} aria-hidden="true">
            <i />
            <i />
            <i />
          </div>
        )}
      </div>
    </section>
  );
}

/** A question of the company's own with its answer: new, or one to change. */
export function Own({
  item,
  question: begins,
  topic: starts,
  parts,
  brain,
  text,
  onText,
  onQuestion,
  voice,
  onVoice,
  busy,
  lastDay,
  over = false,
  onSave,
  onArchive,
}: {
  item: OwnAnswer | null;
  /** What was asked and had no answer. */
  question: string;
  /** The part it was added from. */
  topic: number | null;
  parts: readonly BrainPart[];
  brain: OpenBrain;
  text: string;
  onText: (next: Words) => void;
  /** The question as it is typed, to keep it like the answer. */
  onQuestion?: (question: string) => void;
  voice: Voice;
  onVoice: (next: Voice) => void;
  busy: boolean;
  /** The day it ends, null for none; missing where the training is off. */
  lastDay?: string | null;
  /** Its last day is over: saving it as it is brings it back. */
  over?: boolean;
  onSave: (words: OwnWords) => Promise<void>;
  onArchive: (() => Promise<void>) | null;
}) {
  const [question, setQuestion] = useState(item?.question ?? begins);
  const [topic, setTopic] = useState<number>(
    item ? placeOfTopic(item.topic, brain) : (starts ?? 2),
  );
  const [hidden, setHidden] = useState(item?.owner_only ?? false);
  const [last, setLast] = useState(lastDay ?? null);
  const [error, setError] = useState("");
  const [sure, setSure] = useState(false);
  const questionId = useId();
  const questionField = useTall(question);
  const group = useId();
  const asked = question.trim();
  const words = text.trim();
  // The topic's own words stay as they are kept until another is picked.
  const moved = !item || placeOfTopic(item.topic, brain) !== topic;
  const changed =
    !item ||
    asked !== item.question ||
    words !== item.answer ||
    hidden !== item.owner_only ||
    last !== (lastDay ?? null) ||
    over ||
    moved;
  return (
    <form
      className={`${styles.words} ${styles.own}`}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (busy || !words) return;
        if (!asked) {
          setError("Write the question first.");
          return;
        }
        onSave({
          question: asked,
          answer: words.slice(0, MAX_ANSWER),
          topic: moved ? (parts[topic]?.name ?? "") : item.topic,
          owner_only: hidden,
          // A day that is over is no last day: unchanged, it is left alone.
          ...(lastDay === undefined || last === lastDay
            ? {}
            : { last_day: last }),
        }).catch((problem: unknown) => setError(said(problem)));
      }}
    >
      <h1>{item ? "Change this answer" : "Your own question"}</h1>
      <div className={styles.box}>
        <label className={styles.boxName} htmlFor={questionId}>
          Question
        </label>
        <textarea
          ref={questionField}
          id={questionId}
          className={styles.input}
          rows={1}
          enterKeyHint="next"
          value={question}
          maxLength={MAX_QUESTION}
          placeholder="What will someone ask?"
          autoComplete="off"
          disabled={busy}
          autoFocus={!item && !begins}
          onChange={(event) => {
            setError("");
            // A question is one line of words, however many rows it takes.
            const next = event.target.value.replace(/\s*\n\s*/g, " ");
            setQuestion(next);
            onQuestion?.(next);
          }}
        />
      </div>
      <Voicebox
        label="Your answer"
        text={text}
        onText={(next) => {
          setError("");
          onText(next);
        }}
        voice={voice}
        onVoice={onVoice}
        busy={busy}
        error={error}
        save="Save"
        changed={changed}
        hint={
          hidden
            ? "Owners and admins only. Your team never sees it."
            : undefined
        }
        between={
          <>
            <fieldset className={styles.topics}>
              <legend>Theme</legend>
              {parts.map((part) => (
                <label key={part.at} data-part={part.at}>
                  <input
                    type="radio"
                    name={group}
                    checked={topic === part.at}
                    disabled={busy}
                    onChange={() => setTopic(part.at)}
                  />
                  <part.Icon size={18} aria-hidden="true" />
                  {part.name}
                </label>
              ))}
            </fieldset>
            <OnlyYou on={hidden} disabled={busy} onChange={setHidden} />
            {lastDay === undefined ? null : (
              <LastDay day={last} disabled={busy} onChange={setLast} />
            )}
          </>
        }
        side={
          onArchive ? (
            <button
              type="button"
              className={styles.quiet}
              data-sure={sure || undefined}
              disabled={busy}
              onClick={() => {
                if (sure)
                  onArchive().catch((problem: unknown) =>
                    setError(said(problem)),
                  );
                else setSure(true);
              }}
            >
              {sure ? "Yes, put away" : "Put away"}
            </button>
          ) : null
        }
      />
    </form>
  );
}
