"use client";

/**
 * "Talk freely": the founder says it all in one go, and the brain cuts it into
 * answers. Three places, one after the other: he talks (his words show as they
 * are heard and each part of the brain lights as he touches it), the answers
 * (his own words, each with its theme; keep all, or change and drop), and what
 * is still quiet, with about how long it takes.
 *
 * The cutting is done on the phone by fixed rules (brain-talk-sort.ts): no
 * word is added, and nothing leaves the phone before "Keep all".
 */
import {
  Check,
  Keyboard,
  LoaderCircle,
  Lock,
  Mic,
  PencilLine,
  Plus,
  Shuffle,
  Square,
  X,
} from "lucide-react";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { OnlyYou } from "./brain-home";
import { questionsFor, type BrainPart, type OpenBrain } from "./brain-parts";
import { SpokenIn, useTall, type Voice } from "./brain-voice";
import {
  besideEarlier,
  isHidden,
  type HeldTalk,
  type Piece,
} from "./brain-talk-kept";
import { sortTalk, stillQuiet } from "./brain-talk-sort";
import { MAX_ANSWER, MAX_QUESTION } from "./founders-brain-client";
import { MOST_LETTERS, useLongTalk, type Paused } from "./use-long-talk";
import styles from "./founders-brain.module.css";
import css from "./brain-talk.module.css";

const count = (many: number, one: string) =>
  `${many} ${many === 1 ? one : `${one}s`}`;

const clock = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

const WHY: Record<Paused, string> = {
  quiet: "Paused. Tap to go on.",
  away: "Paused while you were away. Tap to go on.",
  offline: "No internet. Your words are kept on this phone.",
  blocked:
    "The microphone is off for this app. Allow it in your phone’s settings, or type.",
  failed: "The microphone did not start. Try again, or type.",
  language: "Your phone can’t hear this language. Pick another, or type.",
  full: "That is a full talk. Tap Done.",
};

/** The talk itself. */
export function Talk({
  brain,
  parts,
  talk,
  voice,
  starts,
  onVoice,
  onTalk,
  onTouch,
  onDone,
}: {
  brain: OpenBrain;
  parts: readonly BrainPart[];
  talk: HeldTalk;
  voice: Voice;
  /** The tap that opened it asked for the microphone. */
  starts: boolean;
  onVoice: (next: Voice) => void;
  /** Every new word, kept at once. */
  onTalk: (lines: readonly string[]) => void;
  /** The parts he has spoken of, the latest last. */
  onTouch: (parts: readonly number[]) => void;
  onDone: (lines: readonly string[]) => void;
}) {
  const {
    supported,
    live,
    lines,
    saying,
    on,
    open,
    paused,
    seconds,
    start,
    stop,
    write,
  } = useLongTalk({ language: voice, begins: talk.lines, onWords: onTalk });
  const [typing, setTyping] = useState(false);
  const [ending, setEnding] = useState(false);
  const begun = useRef(false);
  useEffect(() => {
    if (begun.current || !starts) return;
    begun.current = true;
    if (supported) start();
  }, [starts, supported, start]);
  // Drawn anew, it may listen anew.
  useEffect(
    () => () => {
      begun.current = false;
    },
    [],
  );

  const fresh = useMemo(() => lines.slice(talk.cut), [lines, talk.cut]);
  const found = useMemo(
    () => sortTalk(fresh, brain, talk.home),
    [fresh, brain, talk.home],
  );
  const touched = useMemo(() => {
    const seen = found.filter(({ asked }) => asked).map(({ part }) => part);
    return seen.filter((part, at) => !seen.includes(part, at + 1));
  }, [found]);
  const key = touched.join();
  useEffect(() => {
    onTouch(key ? key.split(",").map(Number) : []);
    // `onTouch` is a new function on each drawing; the parts say when.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  /** Something he has not said yet, in case he runs dry. */
  const [turn, setTurn] = useState(0);
  const said = found.map(({ asked }) => asked).filter(Boolean);
  const asks = useMemo(() => {
    const open = (part: BrainPart) =>
      part.questions.filter((item) => !item.answer && !item.skipped);
    if (talk.home !== null && parts[talk.home]) return open(parts[talk.home]);
    // One of each quiet theme, then the next of each.
    const each = stillQuiet(parts, parts.length).map(({ part }) => open(part));
    return Array.from({ length: 3 }, (_, at) =>
      each.flatMap((some) => some.slice(at, at + 1)),
    ).flat();
  }, [parts, talk.home]);
  const left = asks.filter((item) => !said.includes(item.id));
  const cue = left.length ? left[turn % left.length] : null;

  const heard = [...fresh, ...(saying ? [saying] : [])];
  const words = heard.some((line) => line.trim());
  /** Nothing new yet, but answers of before wait: Done leads back to them. */
  const waits = talk.pieces.some(({ dropped }) => !dropped);
  const box = useRef<HTMLDivElement>(null);
  const length = heard.join(" ").length;
  useLayoutEffect(() => {
    const view = box.current;
    if (view) view.scrollTop = view.scrollHeight;
  }, [length]);

  const byHand = typing || !supported;
  const text = fresh.join("\n");
  const field = useTall(text);
  const fieldId = useId();
  const finish = () => {
    if (!on) {
      onDone(lines);
      return;
    }
    setEnding(true);
    void stop().then(onDone);
  };
  const status = on
    ? !open
      ? "Opening the microphone…"
      : live
        ? "Listening"
        : "Listening. Your words show when you pause."
    : paused
      ? WHY[paused]
      : byHand
        ? text.length >= MOST_LETTERS
          ? "This is as long as one talk can be. What comes after it is left out."
          : "It is sorted into answers for you."
        : words
          ? "Paused. Tap to go on."
          : "Say anything your team should know, in any order.";
  return (
    <section className={`${styles.words} ${css.talk}`} aria-label="Talk freely">
      {byHand ? (
        <div className={styles.box} data-words={text ? "" : undefined}>
          <label className={styles.heard} htmlFor={fieldId}>
            What your team should know
          </label>
          <textarea
            ref={field}
            id={fieldId}
            className={styles.input}
            rows={4}
            autoFocus
            maxLength={MOST_LETTERS}
            value={text}
            placeholder="Type or paste it all here"
            onChange={(event) =>
              write([
                ...lines.slice(0, talk.cut),
                ...(event.target.value ? event.target.value.split("\n") : []),
              ])
            }
          />
        </div>
      ) : words ? (
        <div
          ref={box}
          className={css.said}
          role="log"
          aria-label="What you said"
          tabIndex={0}
        >
          <p>
            {heard.map((line, at) => (
              <span
                key={at}
                data-new={at >= heard.length - 2 || undefined}
                data-live={(saying && at === heard.length - 1) || undefined}
              >
                {line}{" "}
              </span>
            ))}
          </p>
        </div>
      ) : (
        <h1 className={css.begin}>
          {talk.home !== null && parts[talk.home]
            ? parts[talk.home].name
            : "Tell it everything"}
        </h1>
      )}
      {cue ? (
        <button
          type="button"
          className={css.cue}
          data-part={parts.find(({ day }) => day === cue.day)?.at}
          onClick={() => setTurn((now) => now + 1)}
        >
          <span key={cue.id}>{cue.text}</span>
          <Shuffle size={18} aria-label="Another one" />
        </button>
      ) : null}
      <div className={`${styles.dock} ${css.dock}`}>
        <p
          className={
            paused && paused !== "quiet" && paused !== "away" && !on
              ? css.trouble
              : css.status
          }
          role="status"
        >
          {status}
        </p>
        <div className={css.end}>
          {on ? (
            <time className={css.clock}>{clock(seconds)}</time>
          ) : byHand && supported ? (
            <button
              type="button"
              className={styles.quiet}
              onClick={() => setTyping(false)}
            >
              Speak
            </button>
          ) : supported ? (
            <SpokenIn voice={voice} onVoice={onVoice} />
          ) : null}
        </div>
        {byHand ? (
          <span />
        ) : (
          <button
            type="button"
            className={styles.mic}
            aria-pressed={on}
            disabled={ending || paused === "full"}
            onClick={() => (on ? void stop() : start())}
          >
            <span className={styles.micDisc}>
              {on ? (
                <Square size={22} fill="currentColor" aria-hidden="true" />
              ) : (
                <Mic size={30} aria-hidden="true" />
              )}
            </span>
            <span className={styles.micWord}>
              {on ? "Pause" : words ? "Go on" : "Speak"}
            </span>
          </button>
        )}
        <div className={css.end}>
          {words || waits ? (
            <button
              type="button"
              className={styles.primary}
              disabled={ending}
              onClick={finish}
            >
              {ending ? (
                <LoaderCircle
                  className={styles.spin}
                  size={18}
                  aria-hidden="true"
                />
              ) : null}
              Done
            </button>
          ) : byHand ? null : (
            <button
              type="button"
              className={styles.quiet}
              onClick={() => {
                if (on) void stop();
                setTyping(true);
              }}
            >
              <Keyboard size={18} aria-hidden="true" />
              Type
            </button>
          )}
        </div>
      </div>
    </section>
  );
}

/** His talk as answers: keep them all, or see to one first. */
export function Pieces({
  brain,
  parts,
  talk,
  busy,
  error,
  onPiece,
  onChange,
  onMore,
  onKeep,
  onForget,
}: {
  brain: OpenBrain;
  parts: readonly BrainPart[];
  talk: HeldTalk;
  busy: boolean;
  error: string;
  onPiece: (key: number, now: Partial<Piece>) => void;
  onChange: (key: number) => void;
  onMore: () => void;
  onKeep: () => void;
  onForget: () => void;
}) {
  const [open, setOpen] = useState<number | null>(null);
  const [sure, setSure] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);
  const kept = talk.pieces.filter(({ dropped }) => !dropped).length;
  return (
    <section className={`${styles.words} ${css.pieces}`}>
      <h1 ref={heading} tabIndex={-1}>
        {count(kept, "answer")}
      </h1>
      <ul>
        {talk.pieces.map((piece, at) => {
          const part = parts[piece.part];
          const earlier = besideEarlier(piece, brain);
          const hidden = isHidden(piece, brain);
          if (piece.dropped)
            return (
              <li key={piece.key} className={css.dropped}>
                <span>{piece.question}</span>
                <button
                  type="button"
                  className={styles.quiet}
                  disabled={busy}
                  onClick={() => onPiece(piece.key, { dropped: false })}
                >
                  Bring back
                </button>
              </li>
            );
          const shown = open === piece.key;
          return (
            <li
              key={piece.key}
              className={css.piece}
              data-part={piece.part}
              data-open={shown || undefined}
              style={{ "--at": Math.min(at, 8) } as React.CSSProperties}
            >
              <button
                type="button"
                className={css.short}
                aria-expanded={shown}
                disabled={busy}
                onClick={() => setOpen(shown ? null : piece.key)}
              >
                {part ? <part.Icon size={24} aria-hidden="true" /> : null}
                <span>
                  <b>{part?.name}</b>
                  {shown || piece.asked ? (
                    <small>{piece.question}</small>
                  ) : null}
                  <span className={css.his}>{piece.text}</span>
                  {earlier ? <em>Goes {earlier} your earlier answer</em> : null}
                  {hidden && !shown ? (
                    <em>
                      <Lock size={14} aria-hidden="true" />
                      Only you
                    </em>
                  ) : null}
                </span>
              </button>
              {shown ? (
                <div className={css.care}>
                  <OnlyYou
                    on={hidden}
                    disabled={busy}
                    onChange={(onlyYou) => onPiece(piece.key, { onlyYou })}
                  />
                  <span>
                    <button
                      type="button"
                      className={styles.edit}
                      disabled={busy}
                      onClick={() => onChange(piece.key)}
                    >
                      <PencilLine size={18} aria-hidden="true" />
                      Change
                    </button>
                    <button
                      type="button"
                      className={styles.edit}
                      disabled={busy}
                      onClick={() => {
                        setOpen(null);
                        onPiece(piece.key, { dropped: true });
                      }}
                    >
                      <X size={18} aria-hidden="true" />
                      Drop
                    </button>
                  </span>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      <button
        type="button"
        className={`${styles.quiet} ${css.forget}`}
        data-sure={sure || undefined}
        disabled={busy}
        onClick={() => (sure ? onForget() : setSure(true))}
      >
        {sure ? "Yes, throw this talk away" : "Throw this talk away"}
      </button>
      {error ? (
        <p className={styles.fieldError} role="alert">
          {error}
        </p>
      ) : null}
      <div className={`${styles.dock} ${css.bar}`} data-two="">
        <button
          type="button"
          className={styles.secondary}
          disabled={busy}
          onClick={onMore}
        >
          <Mic size={18} aria-hidden="true" />
          Say more
        </button>
        <button
          type="button"
          className={styles.primary}
          disabled={busy || !kept}
          onClick={onKeep}
        >
          {busy ? (
            <LoaderCircle
              className={styles.spin}
              size={18}
              aria-hidden="true"
            />
          ) : (
            <Check size={18} aria-hidden="true" />
          )}
          {kept === 1 ? "Keep it" : "Keep all"}
        </button>
      </div>
    </section>
  );
}

const MINE = "own";

/** One piece: its words, and the question they answer. */
export function ChangePiece({
  brain,
  parts,
  piece,
  onSave,
}: {
  brain: OpenBrain;
  parts: readonly BrainPart[];
  piece: Piece;
  onSave: (now: Partial<Piece>) => void;
}) {
  const [text, setText] = useState(piece.text);
  const [goes, setGoes] = useState(piece.asked ?? MINE);
  const [question, setQuestion] = useState(piece.asked ? "" : piece.question);
  const [part, setPart] = useState(piece.part);
  const words = useTall(text);
  const asks = useTall(question);
  const id = useId();
  // The ones his words fit, as they were when he came here.
  const [offers] = useState(() => {
    const now = brain.questions.find((item) => item.id === piece.asked);
    const fits = questionsFor(piece.text, brain, 3).filter(
      (item) => item.id !== piece.asked,
    );
    return [...(now ? [now] : []), ...fits].slice(0, 3);
  });
  const mine = goes === MINE;
  const ready = Boolean(text.trim()) && (!mine || Boolean(question.trim()));
  return (
    <form
      className={`${styles.words} ${styles.own}`}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (!ready) return;
        const asked = brain.questions.find((item) => item.id === goes);
        onSave({
          text: text.trim(),
          asked: asked?.id ?? null,
          question: asked?.text ?? question.trim(),
          part: asked
            ? (parts.find(({ day }) => day === asked.day)?.at ?? part)
            : part,
        });
      }}
    >
      <h1>Change this answer</h1>
      <div className={styles.box} data-words="">
        <label className={styles.boxName} htmlFor={`${id}-words`}>
          Your words
        </label>
        <textarea
          ref={words}
          id={`${id}-words`}
          className={styles.input}
          rows={1}
          maxLength={MAX_ANSWER}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      </div>
      <fieldset className={styles.goes}>
        <legend>It answers</legend>
        {offers.map((item) => (
          <label key={item.id}>
            <input
              type="radio"
              name={id}
              checked={goes === item.id}
              onChange={() => setGoes(item.id)}
            />
            <span>{item.text}</span>
          </label>
        ))}
        <label>
          <input
            type="radio"
            name={id}
            checked={mine}
            onChange={() => setGoes(MINE)}
          />
          <span>A question of its own</span>
        </label>
      </fieldset>
      {mine ? (
        <>
          <div className={styles.box} data-words={question ? "" : undefined}>
            <label className={styles.boxName} htmlFor={`${id}-question`}>
              Question
            </label>
            <textarea
              ref={asks}
              id={`${id}-question`}
              className={styles.input}
              rows={1}
              maxLength={MAX_QUESTION}
              value={question}
              placeholder="What will someone ask?"
              autoComplete="off"
              onChange={(event) =>
                setQuestion(event.target.value.replace(/\s*\n\s*/g, " "))
              }
            />
          </div>
          <fieldset className={styles.topics}>
            <legend>Theme</legend>
            {parts.map((item) => (
              <label key={item.at} data-part={item.at}>
                <input
                  type="radio"
                  name={`${id}-theme`}
                  checked={part === item.at}
                  onChange={() => setPart(item.at)}
                />
                <item.Icon size={18} aria-hidden="true" />
                {item.name}
              </label>
            ))}
          </fieldset>
        </>
      ) : null}
      <div className={styles.dock} data-typed="" data-ready="">
        <button type="submit" className={styles.primary} disabled={!ready}>
          Done
        </button>
      </div>
    </form>
  );
}

/** Kept: what grew, and the themes it still knows least about. */
export function Quiet({
  parts,
  kept,
  waits = false,
  grew,
  onTalk,
  onDone,
}: {
  parts: readonly BrainPart[];
  kept: number;
  /** The team gets them after a yes. */
  waits?: boolean;
  /** How many answers each part got. */
  grew: ReadonlyMap<number, number>;
  onTalk: (part: number) => void;
  onDone: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);
  const quiet = stillQuiet(parts, 3, grew);
  return (
    <section className={`${styles.words} ${css.quiet}`} aria-live="polite">
      <h1 ref={heading} tabIndex={-1}>
        {count(kept, "answer")}{" "}
        {waits ? (kept === 1 ? "waits for a yes" : "wait for a yes") : "kept"}
      </h1>
      <ul className={css.grew}>
        {[...grew].map(([at, many]) => {
          const part = parts[at];
          return part ? (
            <li key={at} data-part={at}>
              <part.Icon size={18} aria-hidden="true" />
              {part.name}
              <b>
                <Plus size={14} aria-label="plus" />
                {many}
              </b>
            </li>
          ) : null;
        })}
      </ul>
      {quiet.length ? (
        <>
          <h2>Still quiet</h2>
          <ul className={css.rows}>
            {quiet.map(({ part, minutes }) => (
              <li key={part.at}>
                <button
                  type="button"
                  data-part={part.at}
                  aria-label={`Talk about ${part.name}, about ${minutes} min`}
                  onClick={() => onTalk(part.at)}
                >
                  <part.Icon size={22} aria-hidden="true" />
                  <strong>{part.name}</strong>
                  <span>{minutes} min</span>
                  <i className={css.disc}>
                    <Mic size={18} aria-hidden="true" />
                  </i>
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      <div className={styles.dock} data-typed="" data-ready="">
        <button type="button" className={styles.secondary} onClick={onDone}>
          Done
        </button>
      </div>
    </section>
  );
}
