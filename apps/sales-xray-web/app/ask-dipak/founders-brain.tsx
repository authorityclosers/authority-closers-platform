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

import { ArrowRight, BrainCircuit, Check, GraduationCap } from "lucide-react";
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
import {
  AskForm,
  AskReply,
  AskSent,
  AskedList,
  TeamAsks,
  YourQuestions,
  type AskWords,
} from "./brain-asks";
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
import { ChangePiece, Pieces, Quiet, Talk } from "./brain-talk";
import { LastDay, Over, Stamp } from "./brain-last-day";
import { FromFile, YesDoors, YesList } from "./brain-yes";
import {
  answersOf,
  cutTalk,
  holdTalk,
  newTalk,
  readTalk,
  saysSomething,
  type HeldTalk,
  type Piece,
} from "./brain-talk-kept";
import {
  Voicebox,
  keepVoice,
  keptVoice,
  type Voice,
  type Words,
} from "./brain-voice";
import {
  BrainError,
  MAX_ANSWER,
  addOwn,
  answerAsk,
  archiveOwn,
  changeOwn,
  factKey,
  keepTalk,
  putAskAway,
  readBrain,
  saveAnswer,
  skipQuestion,
  type Brain,
  type BrainQuestion,
  type OwnAnswer,
  type OwnWords,
  type TeamAsk,
} from "./founders-brain-client";
import { askInChat, go } from "./nav";
import { readStanding } from "./training/client";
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
  // A new seller's own days, where the owner started them.
  if (brain?.enabled && brain.training && !brain.can_edit)
    return (
      <button
        data-sx-feature="askdipak_training_open"
        type="button"
        className={styles.row}
        onClick={() => go({ kind: "train" })}
      >
        <GraduationCap size={20} aria-hidden="true" />
        <span className={styles.rowWords}>
          Your training
          <small>
            {brain.training.changed
              ? "An answer changed"
              : brain.training.state === "ready"
                ? "You are ready"
                : `Day ${brain.training.day} of 7`}
          </small>
        </span>
      </button>
    );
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

/** Where a link opens it: today's question at once, something new to say, what
 *  the team asked, or what waits for a yes. */
export type BrainAsk = "today" | "new" | "asks" | "yes" | null;
export const brainAsk = (value: string | null | undefined): BrainAsk =>
  value === "today" || value === "new" || value === "asks" || value === "yes"
    ? value
    : null;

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
  | Readonly<{ kind: "pick" }>
  /** One long talk, its answers, one of them, and what is still quiet. */
  | Readonly<{ kind: "talk"; starts?: boolean }>
  | Readonly<{ kind: "pieces" }>
  | Readonly<{ kind: "piece"; piece: number }>
  | Readonly<{ kind: "quiet" }>
  /** What the team asked, one of them, and that it went out. */
  | Readonly<{ kind: "asked" }>
  | Readonly<{ kind: "reply"; id: string; starts?: boolean }>
  | Readonly<{ kind: "sent" }>
  /** A seller's own question to the founder. */
  | Readonly<{ kind: "wonder"; question: string }>
  /** What waits for a yes, and answers from a file (brain-yes.tsx). */
  | Readonly<{ kind: "yes" }>
  | Readonly<{ kind: "file" }>;

/** An answer that has just landed, for the step that shows it. */
type Learned = Readonly<{
  key: string;
  question: string;
  lines: readonly string[];
  part: number;
  before: number;
  edited: boolean;
  /** An admin's words: the team gets them after a yes. */
  waits: boolean;
}>;

const without = <T,>(all: Readonly<Record<string, T>>, id: string) =>
  Object.fromEntries(Object.entries(all).filter(([key]) => key !== id));

const nameOf = (at: At, parts: readonly BrainPart[]) =>
  at.kind === "part"
    ? (parts[at.part]?.name ?? "Founders Brain")
    : (NAMED[at.kind] ?? "Founders Brain");

const NAMED: Partial<Record<At["kind"], string>> = {
  find: "Ask the brain",
  talk: "Talk freely",
  pieces: "Answers",
  piece: "Answers",
  asked: "Team asks",
  reply: "Team asks",
  sent: "Team asks",
  wonder: "Question",
  yes: "Your yes",
  file: "From a file",
};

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
    ...(edits && ask === "asks" && brain.asks?.waiting
      ? [{ kind: "asked" } as const]
      : []),
    ...(brain.yes && ask === "yes" ? [{ kind: "yes" } as const] : []),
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
  const place = `${trail.length}:${at.kind}:${"part" in at ? at.part : "id" in at ? at.id : ""}:${learned ? "learned" : ""}`;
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
  /** A last day, chosen and not saved yet, by question. */
  const [lasts, setLasts] = useState<Readonly<Record<string, string | null>>>(
    {},
  );
  /** Only the owner may switch the training on: he alone sees its door. */
  const [canTrain, setCanTrain] = useState(false);
  const asksTrain = edits && !brain.yes;
  useEffect(() => {
    if (!asksTrain) return;
    let live = true;
    readStanding()
      .then((now) => live && setCanTrain(Boolean(now.can_switch)))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [asksTrain]);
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

  /** The long talk, on this phone until it is kept. */
  const [talk, setTalk] = useState<HeldTalk>(() => readTalk(who));
  const hold = (next: HeldTalk) => {
    setTalk(next);
    holdTalk(who, next);
  };
  const [touched, setTouched] = useState<readonly number[]>([]);
  const [talkError, setTalkError] = useState("");
  /** What the last kept talk gave each part. */
  const [grew, setGrew] = useState<ReadonlyMap<number, number>>(new Map());
  /** The team's question that was just answered. */
  const [sent, setSent] = useState<Readonly<{
    ask: TeamAsk;
    words: string;
    part: number | null;
  }> | null>(null);
  const [replies, setReplies] = useState<Readonly<Record<string, string>>>({});
  const waiting = brain.asks?.waiting ?? [];
  /** Without those an admin answered already: these wait for a yes. */
  const unanswered = waiting.filter(({ drafted }) => !drafted);
  /** What he saves is a draft until somebody says yes to it. */
  const needsYes = Boolean(brain.yes && !brain.yes.approves);
  /** The server knows the long talk and the team's questions. */
  const talks = edits && Boolean(brain.asks);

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

  const lastDayOf = (id: string) => brain.yes?.facts[id]?.last_day ?? null;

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
    const next = await working(() =>
      saveAnswer(item.id, answer, hidden, lasts[item.id]),
    );
    const part = parts.find(({ day }) => day === item.day)?.at ?? 0;
    setLearned({
      key: item.id,
      question: item.text,
      lines: linesOf(words),
      part,
      before: parts[part]?.answered ?? 0,
      edited: Boolean(item.answer),
      waits: needsYes,
    });
    if (!item.answer) setGiven((now) => now + 1);
    // Saved: nothing of it waits on this device, even if he has left.
    keepWords(who, item.id, "");
    setDrafts((now) => ({ ...now, [item.id]: answer }));
    setHides((now) => without(now, item.id));
    setLasts((now) => without(now, item.id));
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
      waits: needsYes,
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

  /** His talk is cut and only waits for "Keep all". */
  const ready = talk.lines.slice(talk.cut).some((line) => line.trim())
    ? 0
    : talk.pieces.filter(({ dropped }) => !dropped).length;

  const talkAbout = (home: number | null, starts = true) => {
    setTalkError("");
    setTouched([]);
    if (!saysSomething(talk)) hold(newTalk(home));
    setTrail([{ kind: "home" }, { kind: "talk", starts }]);
  };

  /** The whole talk at once: all of it lands, or nothing does. */
  const keepAll = async () => {
    setTalkError("");
    const answers = answersOf(talk, parts, brain);
    try {
      const next = await working(() => keepTalk(talk.id, answers));
      const landed = new Map<number, number>();
      for (const piece of talk.pieces)
        if (!piece.dropped)
          landed.set(piece.part, (landed.get(piece.part) ?? 0) + 1);
      setGrew(landed);
      setGiven((now) => now + answers.length);
      hold(newTalk());
      setTouched([]);
      onChange(next);
      setTrail([{ kind: "home" }, { kind: "quiet" }]);
    } catch (problem) {
      setTalkError(said(problem));
    }
  };

  const reply = async (item: TeamAsk, words: AskWords, change: boolean) => {
    const about =
      words.to === "everyone"
        ? placeOfTopic(`${words.question} ${words.text}`.toLowerCase(), brain)
        : null;
    const next = await working(() =>
      answerAsk(item.id, {
        ...words,
        ...(about === null ? {} : { topic: parts[about]?.name ?? "" }),
        ...(change ? { change } : {}),
      }).catch(async (problem: unknown) => {
        // Another admin was first: he reads that answer before his own goes over it.
        if (!(problem instanceof BrainError) || problem.status !== 409)
          throw problem;
        const now = await readBrain().catch(() => null);
        const there = now?.enabled
          ? now.asks?.answered?.find(({ id }) => id === item.id)
          : undefined;
        if (!now || !there) throw problem;
        onChange(now);
        throw new Error(
          `${there.by ?? "A teammate"} answered this already: “${there.answer}”. Send yours to put it in its place.`,
        );
      }),
    );
    keepWords(who, `ask-${item.id}`, "");
    setReplies((now) => without(now, item.id));
    setSent({ ask: item, words: words.text, part: about });
    onChange(next);
    setTrail((now) => [
      ...now.slice(0, -1).filter(({ kind }) => kind !== "sent"),
      { kind: "sent" },
    ]);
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
        stamp: brain.yes
          ? (item) => <Stamp fact={brain.yes?.facts[factKey(item)]} />
          : brain.over
            ? (item) => <Over day={brain.over?.[factKey(item)]} />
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
        onTalk={
          talks
            ? () =>
                ready
                  ? setTrail([{ kind: "home" }, { kind: "pieces" }])
                  : talkAbout(null)
            : null
        }
        waits={
          ready
            ? ready === 1
              ? "1 answer waits to be kept"
              : `${ready} answers wait to be kept`
            : saysSomething(talk)
              ? "Go on with your talk"
              : ""
        }
        team={
          edits ? (
            <TeamAsks
              asks={unanswered}
              onAnswer={(id) => open({ kind: "reply", id, starts: true })}
              onAll={() => open({ kind: "asked" })}
            />
          ) : brain.asks ? (
            <YourQuestions asks={brain.asks.mine ?? []} onChange={onChange} />
          ) : null
        }
        onWonder={
          !edits && brain.asks
            ? () => open({ kind: "wonder", question: "" })
            : null
        }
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
  } else if (at.kind === "talk")
    content = (
      <Talk
        key={talk.id}
        brain={brain}
        parts={parts}
        talk={talk}
        starts={Boolean(at.starts)}
        voice={voice}
        onVoice={speakIn}
        onTalk={(lines) => hold({ ...talk, lines })}
        onTouch={setTouched}
        onDone={(lines) => {
          const cut = cutTalk({ ...talk, lines }, brain);
          hold(cut);
          setTouched([]);
          setTrail([{ kind: "home" }, { kind: "pieces" }]);
        }}
      />
    );
  else if (at.kind === "pieces")
    content = (
      <Pieces
        brain={brain}
        parts={parts}
        talk={talk}
        busy={busy}
        error={talkError}
        onPiece={(key, now) => hold(withPiece(talk, key, now))}
        onChange={(piece) => open({ kind: "piece", piece })}
        onMore={() => talkAbout(null)}
        onKeep={() => void keepAll()}
        onForget={() => {
          hold(newTalk());
          setTrail([{ kind: "home" }]);
        }}
      />
    );
  else if (at.kind === "piece") {
    const piece = talk.pieces.find(({ key }) => key === at.piece);
    content = piece ? (
      <ChangePiece
        key={piece.key}
        brain={brain}
        parts={parts}
        piece={piece}
        onSave={(now) => {
          hold(withPiece(talk, piece.key, now));
          close();
        }}
      />
    ) : null;
  } else if (at.kind === "quiet")
    content = (
      <Quiet
        parts={parts}
        waits={needsYes}
        kept={[...grew.values()].reduce((sum, many) => sum + many, 0)}
        grew={grew}
        onTalk={(part) => talkAbout(part)}
        onDone={() => setTrail([{ kind: "home" }])}
      />
    );
  else if (at.kind === "asked")
    content = (
      <AskedList
        waiting={waiting}
        answered={brain.asks?.answered ?? []}
        onOpen={(id) =>
          open({
            kind: "reply",
            id,
            starts: waiting.some((item) => item.id === id),
          })
        }
      />
    );
  else if (at.kind === "reply") {
    const done = brain.asks?.answered?.find(({ id }) => id === at.id);
    const item = waiting.find(({ id }) => id === at.id) ?? done;
    const before = done?.answer ?? "";
    const draft = `ask-${at.id}`;
    content = item ? (
      <AskReply
        key={item.id}
        ask={item}
        starts={Boolean(at.starts)}
        text={replies[item.id] ?? (keptWords(who, draft) || before)}
        onText={(next) =>
          setReplies((all) => {
            const now = all[item.id] ?? (keptWords(who, draft) || before);
            const words = typeof next === "function" ? next(now) : next;
            keepWords(who, draft, words === before ? "" : words);
            return { ...all, [item.id]: words };
          })
        }
        voice={voice}
        onVoice={speakIn}
        busy={busy}
        onSave={(words) => reply(item, words, Boolean(done))}
        onAway={
          done
            ? null
            : async () => {
                onChange(await working(() => putAskAway(item.id)));
                close();
              }
        }
      />
    ) : (
      // Another admin answered it, or it was taken back, a moment ago.
      <AskedList
        waiting={waiting}
        answered={brain.asks?.answered ?? []}
        onOpen={(id) => open({ kind: "reply", id })}
      />
    );
  } else if (at.kind === "sent" && sent)
    content = (
      <AskSent
        key={sent.ask.id}
        ask={sent.ask}
        words={sent.words}
        waits={needsYes}
        next={unanswered[0] ?? null}
        onNext={() =>
          setTrail((now) => [
            ...now.slice(0, -1),
            { kind: "reply", id: unanswered[0].id, starts: true },
          ])
        }
        onDone={close}
      />
    );
  else if (at.kind === "yes")
    content = (
      <YesList
        owner={Boolean(brain.yes?.owner)}
        onChanged={() => {
          readBrain()
            .then(onChange)
            .catch(() => {});
        }}
      />
    );
  else if (at.kind === "file")
    content = (
      <FromFile
        onKept={() => {
          setTrail([{ kind: "home" }, { kind: "yes" }]);
          readBrain()
            .then(onChange)
            .catch(() => {});
        }}
      />
    );
  else if (at.kind === "wonder")
    content = (
      <section className={styles.words}>
        <AskForm
          begins={at.question}
          onAsked={() => {
            readBrain()
              .then(onChange)
              .catch(() => {});
          }}
          onDone={() => setTrail([{ kind: "home" }])}
        />
      </section>
    );
  else if (at.kind === "find")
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
        onFounder={
          !edits && brain.asks
            ? (question) => open({ kind: "wonder", question })
            : null
        }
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
        lastDay={
          brain.yes
            ? own
              ? (brain.yes.facts[`own:${own.id}`]?.last_day ?? null)
              : null
            : undefined
        }
        over={Boolean(own && brain.over?.[`own:${own.id}`])}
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
        lastDay={
          brain.yes
            ? {
                was: lastDayOf(question.id),
                day:
                  lasts[question.id] !== undefined
                    ? lasts[question.id]
                    : lastDayOf(question.id),
                set: (day) =>
                  setLasts((now) => ({ ...now, [question.id]: day })),
              }
            : null
        }
        over={Boolean(brain.over?.[question.id])}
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

  const picked =
    at.kind === "sent"
      ? (sent?.part ?? null)
      : learned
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
            lit={
              at.kind === "talk" || at.kind === "pieces"
                ? spoken(
                    lit,
                    at.kind === "talk"
                      ? touched
                      : talk.pieces
                          .filter(({ dropped }) => !dropped)
                          .map(({ part }) => part),
                  )
                : lit
            }
            parts={
              learned || busy || !NAMES_SHOW.has(at.kind) ? undefined : parts
            }
            picked={picked}
            grown={
              learned?.part ??
              (at.kind === "talk"
                ? touched.at(-1)
                : at.kind === "sent"
                  ? (sent?.part ?? undefined)
                  : undefined)
            }
            working={thinking}
            onOpen={
              home || at.kind === "part" || at.kind === "find"
                ? openPart
                : undefined
            }
          />
        </div>
        {content}
        {home && (brain.yes || canTrain) ? (
          <YesDoors
            yes={brain.yes ?? null}
            onYes={() => open({ kind: "yes" })}
            onFile={() => open({ kind: "file" })}
            onTrain={() => go({ kind: "train" })}
          />
        ) : null}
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

/** Where the parts of the glass carry their names. */
const NAMES_SHOW: ReadonlySet<At["kind"]> = new Set([
  "home",
  "today",
  "ask",
  "find",
  "part",
  "own",
  "say",
  "pick",
  "quiet",
]);

/** While he talks the parts he speaks of shine, the rest stand back. */
const spoken = (lit: readonly number[], parts: readonly number[]) =>
  lit.map((level, at) => (parts.includes(at) ? 1 : Math.min(level, 0.12)));

const withPiece = (
  talk: HeldTalk,
  key: number,
  now: Partial<Piece>,
): HeldTalk => ({
  ...talk,
  pieces: talk.pieces.map((piece) =>
    piece.key === key ? { ...piece, ...now } : piece,
  ),
});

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
        {learned.waits
          ? "Waits for a yes"
          : learned.edited
            ? "Updated"
            : "Learned"}
        <span className={styles.heard}>
          {" "}
          · {part?.name}, {part?.answered} of {part?.questions.length} answered
        </span>
      </h1>
      {learned.waits ? (
        <p className={styles.lead}>Your team gets it after that.</p>
      ) : null}
      {part && !learned.waits ? (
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
  lastDay,
  over,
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
  /** The day it ends; null where the training is off. */
  lastDay: Readonly<{
    day: string | null;
    was: string | null;
    set: (day: string | null) => void;
  }> | null;
  /** Its last day is over: saving it as it is brings it back. */
  over: boolean;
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
          <>
            {privacy ? (
              <OnlyYou on={privacy.on} disabled={busy} onChange={privacy.set} />
            ) : null}
            {lastDay ? (
              <LastDay
                day={lastDay.day}
                disabled={busy}
                onChange={lastDay.set}
              />
            ) : null}
          </>
        }
        hint={
          privacy?.on
            ? "Owners and admins only. Your team never sees it."
            : undefined
        }
        changed={
          over ||
          text.trim() !== (question.answer ?? "").trim() ||
          (privacy !== null && privacy.on !== privacy.was) ||
          (lastDay !== null && lastDay.day !== lastDay.was)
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
