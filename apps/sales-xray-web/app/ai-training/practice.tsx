"use client";

/**
 * The training chat: one of six customers writes, the AI answers as it would
 * by itself, and the trainer says "Good" or how it should have been said. It
 * knows only what he said yes to. Nothing here reaches a customer.
 */
import {
  ArrowUp,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  Eye,
  Flame,
  HeartCrack,
  Mic,
  RotateCcw,
  Shuffle,
  Square,
  Tag,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";

import { type Voice } from "../ask-dipak/brain-voice";
import { useDictation } from "../ask-dipak/use-dictation";
import { haptic } from "../ui/haptics";
import { oneGreen } from "../ui/one/one";
import flow from "../welcome/company/company-flow.module.css";
import {
  Heading,
  once,
  Turning,
  Waiting,
} from "../welcome/company/company-screens";
import {
  customerSays,
  dropWay,
  keepWords,
  markLine,
  type CustomerId,
  type CustomerSaid,
  type Lesson,
  type PlaceId,
  type Practice,
  type Reply,
  type Tongue,
  type TrainingView,
} from "./client";
import own from "./practice.module.css";
import { useTraining } from "./store";
import { NotYours } from "./training-frame";
import { reasonOf } from "./training-flow";
import styles from "./training.module.css";
import { HUB, leaveFor, markWay } from "./way";
import { WHY } from "./words";
import { written } from "./written";

const WHO: Readonly<
  Record<CustomerId, { name: string; every: string; Icon: LucideIcon }>
> = {
  cold: {
    name: "Just looking",
    every: "For everyone just looking",
    Icon: Eye,
  },
  price: {
    name: "Wants it cheaper",
    every: "For everyone who wants it cheaper",
    Icon: Tag,
  },
  burnt: {
    name: "Cheated before",
    every: "For everyone cheated before",
    Icon: HeartCrack,
  },
  confused: {
    name: "Confused",
    every: "For everyone confused",
    Icon: CircleHelp,
  },
  twisted: {
    name: "Tricky questions",
    every: "For every tricky question",
    Icon: Shuffle,
  },
  angry: { name: "Angry", every: "", Icon: Flame },
};
const PLACE: Readonly<Partial<Record<PlaceId, string>>> = {
  sells: "What you sell",
  price: "Your price",
  hours: "Your hours",
  place: "Your place",
  facts: "Common questions",
  next: "The next step",
};
const TONGUES: readonly (readonly [Tongue, string, Voice])[] = [
  ["mr", "मराठी", "mr-IN"],
  ["hi", "हिंदी", "hi-IN"],
  ["en", "English", "en-IN"],
  ["mix", "Mixed", "hi-IN"],
];
/** What a person answers whatever the AI was taught. */
const BY_RULE = new Set([
  "human",
  "complaint",
  "payment",
  "price",
  "discount",
  "time",
  "close",
  "contract",
  "guarantee",
  "opt_out",
  "may_stop",
  "call_only",
]);
/** Words of one question more often than of a kind of person. */
const ONE_QUESTION: readonly CustomerId[] = ["confused", "twisted", "angry"];

const TONGUE_KEY = "sx.ai-training.tongue";
function keptTongue(): Tongue {
  try {
    const kept = window.localStorage.getItem(TONGUE_KEY);
    return TONGUES.find(([id]) => id === kept)?.[0] ?? "mix";
  } catch {
    return "mix";
  }
}

const customerOf = (practice: Practice, id: CustomerId) =>
  practice.customers.find((one) => one.id === id);

export function PracticeScreen() {
  const { view, failed, denied, retry, set } = useTraining();
  const router = useRouter();
  const titleId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [tongue, setTongue] = useState<Tongue>(() =>
    typeof window === "undefined" ? "mix" : keptTongue(),
  );
  const [kind, setKind] = useState<CustomerId | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => markWay(), []);
  const head = { titleId, heading };
  const leave = () => leaveFor(HUB, (to) => router.replace(to));
  const speak = (next: Tongue) => {
    haptic("tap");
    setTongue(next);
    try {
      window.localStorage.setItem(TONGUE_KEY, next);
    } catch {
      // A private window: it holds for this visit.
    }
  };
  const meet = (id: CustomerId) => {
    haptic("tap");
    setKind(id);
    setRound((now) => now + 1);
  };

  const practice = view?.practice;
  if (view && practice && kind && view.available && !view.paused)
    return (
      <Talk
        key={`${kind}:${round}`}
        view={view}
        practice={practice}
        kind={kind}
        tongue={tongue}
        onView={set}
        onMeet={meet}
        onLeave={() => setKind(null)}
      />
    );
  const open = (lesson: Lesson) => {
    if (lesson.kind === "customer") return meet(lesson.id as CustomerId);
    router.push(
      lesson.kind === "asked"
        ? `${HUB}/asked`
        : `${HUB}/train?card=${encodeURIComponent(lesson.id)}&from=things`,
    );
  };
  return (
    <main
      {...oneGreen(`${flow.page} ${styles.page} ${own.page}`)}
      aria-labelledby={titleId}
    >
      <header className={own.bar}>
        <button
          data-sx-feature="ai_training_back"
          type="button"
          className={flow.back}
          aria-label="Back"
          onClick={leave}
        >
          <ChevronLeft size={26} aria-hidden="true" />
        </button>
      </header>
      <div className={own.start}>
        {denied || view?.canEdit === false ? (
          <NotYours {...head} />
        ) : !view ? (
          <Waiting {...head} failed={failed} onRetry={retry} />
        ) : !practice || !view.available || view.paused ? (
          <>
            <Heading {...head}>Training chat</Heading>
            <p className={styles.note} data-start="">
              It opens when AI answers are on.
            </p>
          </>
        ) : (
          <>
            <Heading {...head}>
              {`It can do ${practice.can} of ${practice.of}`}
            </Heading>
            {practice.next.length ? (
              <section aria-label="Teach next">
                <h2 className={own.label}>Teach next</h2>
                <ul className={own.next}>
                  {practice.next.map((lesson) => {
                    const who =
                      lesson.kind === "customer"
                        ? WHO[lesson.id as CustomerId]
                        : null;
                    const Icon = who?.Icon;
                    return (
                      <li key={`${lesson.kind}:${lesson.id}`}>
                        <button
                          data-sx-feature="ai_training_practice_next"
                          type="button"
                          onClick={once(() => open(lesson))}
                        >
                          {Icon ? (
                            <Icon size={22} aria-hidden="true" />
                          ) : (
                            <CircleHelp size={22} aria-hidden="true" />
                          )}
                          <strong>
                            {who
                              ? who.name
                              : lesson.kind === "asked"
                                ? `${lesson.count} new ${lesson.count === 1 ? "question" : "questions"}`
                                : PLACE[lesson.id as PlaceId]}
                          </strong>
                          <ChevronRight size={20} aria-hidden="true" />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ) : null}
            <section aria-label="Talk with a customer">
              <h2 className={own.label}>Talk with a customer</h2>
              <div
                className={own.tongues}
                role="radiogroup"
                aria-label="Language"
              >
                {TONGUES.map(([id, name]) => (
                  <button
                    key={id}
                    data-sx-feature="ai_training_practice_tongue"
                    data-sx-kind="change"
                    type="button"
                    role="radio"
                    aria-checked={tongue === id}
                    lang={id === "mr" || id === "hi" ? id : undefined}
                    onClick={() => speak(id)}
                  >
                    {name}
                  </button>
                ))}
              </div>
              <ul className={own.people}>
                {practice.customers.map(({ id, good, of, can }) => {
                  const { name, Icon } = WHO[id];
                  return (
                    <li key={id}>
                      <button
                        data-sx-feature="ai_training_practice_customer"
                        type="button"
                        data-can={can ? "" : undefined}
                        onClick={once(() => meet(id))}
                      >
                        <Icon size={24} aria-hidden="true" />
                        <strong>{name}</strong>
                        <span>
                          {can ? (
                            <>
                              <Check
                                size={16}
                                strokeWidth={3}
                                aria-hidden="true"
                              />
                              It can
                            </>
                          ) : (
                            `${good} of ${of} good`
                          )}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
            <Taught ways={practice.ways} onView={set} />
          </>
        )}
      </div>
    </main>
  );
}

type Way = Practice["ways"][number];
const sameWay = (one: Way, other: Way) =>
  one.moment === other.moment && one.words === other.words;

/** What it was taught for everybody of a kind: read here, and taken back. The
 *  way back stands in the row itself: a notice would lie under this screen. */
function Taught({
  ways,
  onView,
}: {
  ways: Practice["ways"];
  onView: (view: TrainingView) => void;
}) {
  // One that was taken back keeps its place, with the way back.
  const [first] = useState<readonly Way[]>(ways);
  const [busy, setBusy] = useState<Way | null>(null);
  const [wrong, setWrong] = useState("");
  const shown = [
    ...first,
    ...ways.filter((way) => !first.some((one) => sameWay(one, way))),
  ];
  if (!shown.length) return null;
  async function change(way: Way, kept: boolean) {
    if (busy) return;
    setBusy(way);
    setWrong("");
    try {
      const { moment: kind, words } = way;
      onView(
        await (kept
          ? dropWay(words)
          : keepWords({
              kind,
              scope: "moment",
              words,
              question: "",
              line: null,
            })),
      );
      haptic("tap");
    } catch (error) {
      haptic("error");
      setWrong(reasonOf(error));
    }
    setBusy(null);
  }
  return (
    <section aria-label="What you taught">
      <h2 className={own.label}>What you taught</h2>
      <ul className={own.taught}>
        {shown.map((way) => {
          const kept = ways.some((one) => sameWay(one, way));
          const turning = busy !== null && sameWay(busy, way);
          return (
            <li
              key={`${way.moment}:${way.words}`}
              data-gone={kept ? undefined : ""}
            >
              <p>
                <span>{kept ? WHO[way.moment].name : "Taken back"}</span>
                {way.words}
              </p>
              <button
                data-sx-feature={
                  kept
                    ? "ai_training_practice_drop"
                    : "ai_training_practice_undo"
                }
                data-sx-kind="change"
                type="button"
                aria-label={kept ? `Take back: ${way.words}` : undefined}
                disabled={busy !== null}
                onClick={once(() => void change(way, kept))}
              >
                {turning ? (
                  <Turning />
                ) : kept ? (
                  <Trash2 size={20} aria-hidden="true" />
                ) : (
                  "Undo"
                )}
              </button>
            </li>
          );
        })}
      </ul>
      {wrong ? (
        <p className={flow.wrong} role="alert">
          {wrong}
        </p>
      ) : null}
    </section>
  );
}

type Turn = Readonly<{
  said: CustomerSaid;
  /** Undefined while it writes. */
  reply?: Reply | "late";
  /** The trainer's yes, or his own words for it. */
  done?: "good" | "taught";
  better?: string;
}>;

function Talk({
  view,
  practice,
  kind,
  tongue,
  onView,
  onMeet,
  onLeave,
}: {
  view: TrainingView;
  practice: Practice;
  kind: CustomerId;
  tongue: Tongue;
  onView: (view: TrainingView) => void;
  onMeet: (kind: CustomerId) => void;
  onLeave: () => void;
}) {
  const { name, every, Icon } = WHO[kind];
  const titleId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const [turns, setTurns] = useState<readonly Turn[]>([]);
  const [asking, setAsking] = useState(true);
  const [text, setText] = useState("");
  const [teaching, setTeaching] = useState(false);
  const [wrong, setWrong] = useState("");
  const [over, setOver] = useState(false);
  const gone = useRef(false);
  const used = useRef<string[]>([]);
  const talk = useRef<string | null>(null);

  const last = turns[turns.length - 1];
  const reply = last?.reply;
  const writing = asking || (last !== undefined && reply === undefined);
  const failed =
    reply === "late" ||
    reply?.status === "failed" ||
    reply?.status === "paused";
  const change = (more: Partial<Turn>) =>
    setTurns((now) =>
      now.map((turn, index) =>
        index === now.length - 1 ? { ...turn, ...more } : turn,
      ),
    );

  async function ask(
    what: { words?: string; line?: string } = {},
    fresh = false,
  ) {
    setAsking(true);
    setTeaching(false);
    setWrong("");
    if (fresh) talk.current = null;
    try {
      const said = await customerSays({
        talk: talk.current,
        kind,
        tongue,
        used: used.current,
        ...what,
      });
      if (gone.current) return;
      talk.current = said.talk;
      if (said.line && !used.current.includes(said.line))
        used.current = [...used.current, said.line];
      if (!said.replyId) {
        setAsking(false);
        setOver(true);
        return;
      }
      setText("");
      setTurns((now) => [...now, { said }]);
      setAsking(false);
      const first: Reply = {
        replyId: said.replyId,
        status: "queued",
        handoff: false,
        words: "",
      };
      const found = await written(first, () => gone.current, 0).catch(
        () => "late" as const,
      );
      if (!gone.current) change({ reply: found });
    } catch (error) {
      if (gone.current) return;
      setAsking(false);
      setWrong(reasonOf(error));
    }
  }
  const begin = useRef(() => void ask());
  useEffect(() => {
    gone.current = false;
    heading.current?.focus({ preventScroll: true });
    const timer = window.setTimeout(() => begin.current(), 0);
    return () => {
      gone.current = true;
      window.clearTimeout(timer);
    };
  }, []);
  useEffect(() => {
    end.current?.scrollIntoView?.({ block: "end" });
  }, [turns, asking, teaching, over, wrong]);

  function good() {
    const line = last?.said.line;
    haptic("tap");
    change({ done: "good" });
    if (line)
      markLine(kind, line, true)
        .then(onView)
        .catch((error: unknown) => {
          if (!gone.current) setWrong(reasonOf(error));
        });
    void ask();
  }
  async function keep(words: string, scope: "question" | "moment") {
    if (!last) return;
    onView(
      await keepWords({
        kind,
        scope,
        words,
        question: last.said.asks,
        line: last.said.line,
      }),
    );
    if (gone.current) return;
    haptic("success");
    change({ done: "taught", better: words });
    setTeaching(false);
  }
  const again = () =>
    last &&
    void ask(
      last.said.line ? { line: last.said.line } : { words: last.said.asks },
      true,
    );

  const him = customerOf(practice, kind);
  if (over) {
    const next =
      practice.next.find((one) => one.kind === "customer" && one.id !== kind)
        ?.id ??
      practice.customers.find((one) => !one.can && one.id !== kind)?.id;
    return (
      <main
        {...oneGreen(`${flow.page} ${styles.page} ${own.page}`)}
        aria-labelledby={titleId}
      >
        <div className={own.over}>
          <span className={flow.haze} aria-hidden="true" />
          <Icon size={64} strokeWidth={1.6} aria-hidden="true" />
          <Heading titleId={titleId} heading={heading}>
            {him?.can
              ? `It can do “${name}”`
              : `${name}: ${him?.good} of ${him?.of} good`}
          </Heading>
        </div>
        <div className={own.foot}>
          <div className={styles.pair}>
            <button
              data-sx-feature="ai_training_practice_end"
              type="button"
              className={flow.quiet}
              onClick={once(onLeave)}
            >
              <span>Done</span>
            </button>
            <button
              data-sx-feature="ai_training_practice_customer"
              type="button"
              className={flow.primary}
              onClick={once(() => onMeet((next ?? kind) as CustomerId))}
            >
              {next ? `Next: ${WHO[next as CustomerId].name}` : "Once more"}
            </button>
          </div>
        </div>
      </main>
    );
  }

  const byRule =
    typeof reply === "object" &&
    reply.handoff &&
    BY_RULE.has(reply.reason ?? "");
  return (
    <main
      {...oneGreen(`${flow.page} ${styles.page} ${own.page}`)}
      data-talk=""
      aria-labelledby={titleId}
    >
      <header className={own.bar}>
        <button
          data-sx-feature="ai_training_back"
          type="button"
          className={flow.back}
          aria-label="Back"
          onClick={onLeave}
        >
          <ChevronLeft size={26} aria-hidden="true" />
        </button>
        <span className={own.face}>
          <Icon size={20} aria-hidden="true" />
        </span>
        <h1 id={titleId} ref={heading} tabIndex={-1}>
          {name}
        </h1>
        {him ? <span>{`${him.good} of ${him.of} good`}</span> : null}
      </header>
      <div className={own.thread} role="log" aria-label="The talk">
        {turns.map((turn) => (
          <TurnLines key={turn.said.replyId} turn={turn} />
        ))}
        {asking && !turns.length ? (
          <p className={styles.bubble} data-writing="" role="status">
            <span className={styles.heard}>{`${name} is writing`}</span>
            <i />
            <i />
          </p>
        ) : null}
        {wrong ? (
          <p className={flow.wrong} role="alert">
            {wrong}
          </p>
        ) : null}
        <div ref={end} />
      </div>
      <div className={own.foot}>
        {teaching && last ? (
          <Teach
            tongue={tongue}
            every={every}
            question={ONE_QUESTION.includes(kind)}
            onKeep={keep}
            onClose={() => setTeaching(false)}
          />
        ) : (
          <>
            <div className={styles.pair}>
              {last?.done === "taught" || failed || (wrong && !writing) ? (
                <>
                  <button
                    data-sx-feature="ai_training_practice_again"
                    type="button"
                    className={flow.quiet}
                    disabled={writing || !last}
                    onClick={(event) => once(again)(event)}
                  >
                    <RotateCcw size={18} strokeWidth={2.2} aria-hidden="true" />
                    <span>Ask it again</span>
                  </button>
                  <button
                    data-sx-feature="ai_training_practice_on"
                    type="button"
                    className={flow.primary}
                    disabled={writing}
                    onClick={(event) => once(() => void ask())(event)}
                  >
                    Go on
                  </button>
                </>
              ) : (
                <>
                  {/* No words of ours change what a rule gives to a person. */}
                  {byRule ? null : (
                    <button
                      data-sx-feature="ai_training_practice_better"
                      type="button"
                      className={flow.quiet}
                      disabled={writing || !last}
                      onClick={once(() => {
                        haptic("tap");
                        setTeaching(true);
                      })}
                    >
                      <span>Say it better</span>
                    </button>
                  )}
                  <button
                    data-sx-feature="ai_training_practice_good"
                    data-sx-kind="submit"
                    type="button"
                    className={flow.primary}
                    disabled={writing || !last}
                    onClick={(event) => once(good)(event)}
                  >
                    Good
                  </button>
                </>
              )}
            </div>
            <form
              className={styles.write}
              onSubmit={(event) => {
                event.preventDefault();
                const words = text.trim();
                if (words && !writing) void ask({ words });
              }}
            >
              <input
                data-sx-feature="ai_training_practice_words"
                value={text}
                maxLength={500}
                aria-label="Write as the customer"
                placeholder="Write as the customer"
                autoComplete="off"
                enterKeyHint="send"
                onChange={(event) => setText(event.target.value)}
              />
              <button
                data-sx-feature="ai_training_practice_send"
                data-sx-kind="submit"
                type="submit"
                aria-label="Send"
                disabled={writing || !text.trim()}
              >
                <ArrowUp size={22} strokeWidth={2.6} aria-hidden="true" />
              </button>
            </form>
          </>
        )}
      </div>
      <p className={styles.heard} role="status">
        {last?.done === "taught" && !writing
          ? `It knows this now. ${view.company}`.trim()
          : ""}
      </p>
    </main>
  );
}

function TurnLines({ turn: { said, reply, done, better } }: { turn: Turn }) {
  const answer = typeof reply === "object" ? reply : null;
  const words = answer?.handoff ? answer.told : answer?.draft;
  return (
    <>
      <p className={own.customer}>{said.words}</p>
      {reply === undefined ? (
        <p
          className={`${styles.bubble} ${own.ours}`}
          data-writing=""
          role="status"
        >
          <span className={styles.heard}>The AI is writing</span>
          <i />
          <i />
        </p>
      ) : words ? (
        <p className={own.ai} data-done={done}>
          {words}
        </p>
      ) : answer?.handoff ? null : (
        <p className={own.ai} data-left="">
          It could not answer now
        </p>
      )}
      {answer?.handoff ? (
        <p className={own.why}>
          {`${answer.reason === "opt_out" ? "The AI stops here" : "A person takes over"}. ${WHY[answer.reason ?? ""] ?? answer.words}`}
        </p>
      ) : null}
      {better ? <p className={own.ai}>{better}</p> : null}
      {done ? (
        <p className={own.why} data-done={done}>
          <Check size={16} strokeWidth={3} aria-hidden="true" />
          {done === "good" ? "Good" : "It knows this now"}
        </p>
      ) : null}
    </>
  );
}

/** How it should have been said: spoken or typed, then for what it counts. */
function Teach({
  tongue,
  every,
  question,
  onKeep,
  onClose,
}: {
  tongue: Tongue;
  /** Empty: only this one question can be taught. */
  every: string;
  question: boolean;
  onKeep: (words: string, scope: "question" | "moment") => Promise<void>;
  onClose: () => void;
}) {
  const [words, setWords] = useState("");
  const [saving, setSaving] = useState<"question" | "moment" | null>(null);
  const [wrong, setWrong] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);
  const { supported, listening, toggle } = useDictation({
    language: TONGUES.find(([id]) => id === tongue)![2],
    onWords: (heard) => {
      if (heard.trim())
        setWords((now) => `${now} ${heard}`.trim().slice(0, 1000));
      else setWrong("We did not hear it. Say it again.");
    },
    onFail: () => {
      setWrong("The microphone is not open. Type it.");
      field.current?.focus();
    },
  });
  useEffect(() => {
    if (!supported) field.current?.focus({ preventScroll: true });
  }, [supported]);
  useEffect(() => {
    const box = field.current;
    if (!box) return;
    box.style.height = "auto";
    box.style.height = `${box.scrollHeight}px`;
  }, [words]);
  async function save(scope: "question" | "moment") {
    if (saving || !words.trim()) return;
    setSaving(scope);
    setWrong("");
    try {
      await onKeep(words.trim(), scope);
    } catch (error) {
      haptic("error");
      setWrong(reasonOf(error));
      setSaving(null);
    }
  }
  const choice = (scope: "question" | "moment", main: boolean) => (
    <button
      key={scope}
      data-sx-feature={`ai_training_practice_keep_${scope}`}
      data-sx-kind="submit"
      type="button"
      className={main ? flow.primary : flow.quiet}
      disabled={saving !== null || listening || !words.trim()}
      onClick={once(() => void save(scope))}
    >
      {saving === scope ? <Turning /> : null}
      <span>{scope === "question" ? "Only for this question" : every}</span>
    </button>
  );
  return (
    <div className={own.teach}>
      <div className={own.box}>
        <textarea
          ref={field}
          data-sx-feature="ai_training_practice_better_words"
          rows={2}
          value={words}
          maxLength={1000}
          aria-label="How should it say it?"
          placeholder="How should it say it?"
          readOnly={saving !== null}
          onChange={(event) =>
            setWords(event.target.value.replace(/\s*\n\s*/g, " "))
          }
        />
        {supported ? (
          <button
            data-sx-feature="ai_training_practice_speak"
            type="button"
            className={flow.talk}
            aria-label={listening ? "Stop" : "Say it"}
            data-on={listening ? "" : undefined}
            disabled={saving !== null}
            onClick={() => {
              haptic("tap");
              setWrong("");
              toggle();
            }}
          >
            {listening ? (
              <Square size={20} fill="currentColor" aria-hidden="true" />
            ) : (
              <Mic size={24} strokeWidth={2.1} aria-hidden="true" />
            )}
          </button>
        ) : null}
      </div>
      {wrong ? (
        <p className={flow.wrong} role="alert">
          {wrong}
        </p>
      ) : null}
      {every ? choice("moment", !question) : null}
      {choice("question", question)}
      <button
        data-sx-feature="ai_training_practice_better_close"
        type="button"
        className={`${styles.plain} ${styles.middle}`}
        disabled={saving !== null}
        onClick={once(onClose)}
      >
        Back to the talk
      </button>
    </div>
  );
}
