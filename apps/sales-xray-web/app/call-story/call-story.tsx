"use client";

/**
 * The story of one call: one thing on each screen, moved by a tap, a swipe or
 * the arrow keys. What it tells comes from story-steps.ts; what can be done
 * (follow-up, WhatsApp, call) from the call's lead. The full report stays one
 * tap away on every step.
 */
import {
  ArrowRight,
  CalendarClock,
  Check,
  GraduationCap,
  Pause,
  Phone,
  Play,
} from "lucide-react";
import Link from "next/link";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
  type TouchEvent,
} from "react";

import { viewHref } from "../ask-dipak/nav";
import { WhatsAppGlyph } from "../leads/whatsapp-glyph";
import { haptic } from "../ui/haptics";
import { StoryFrame } from "./story-frame";
import {
  clock,
  type BetterStep,
  type CustomerStep,
  type Heard,
  type MomentStep,
  type NextStep,
  type ResultStep,
  type Side,
  type StoryStep,
} from "./story-steps";
import { stretchAt, type Land, type Look } from "./voice-land";
import styles from "./call-story.module.css";

export type StoryPerson = Readonly<{
  name: string;
  face: (size: number) => ReactNode;
}>;

export type StoryActions = Readonly<{
  /** Opens the follow-up picker; it saves only when it is told to. */
  followUp?: (() => void) | null;
  /** The follow-up that stands already: "Tomorrow 11:00 am". */
  set?: string | null;
  whatsapp?: string | null;
  call?: Readonly<{
    href: string;
    onClick?: (event: MouseEvent<HTMLElement>) => void;
  }> | null;
}>;

const MORE: Record<StoryStep["key"], string> = {
  result: "How it went",
  moment: "See what decided it",
  customer: "Hear the customer",
  better: "What to say next time",
  next: "What happens next",
};
const LINE = {
  wants: "Wants",
  said: "Brought up",
  fears: "Fears",
  objects: "Objects to",
} as const;
/** A finger that goes this far sideways means the next step. */
const SWIPE = 56;

const placeOf = () => window.history.state as { sxStory?: unknown } | null;
const stepOf = (count: number) => {
  const at = placeOf()?.sxStory;
  return typeof at === "number" ? Math.min(Math.max(0, at), count - 1) : 0;
};

export function CallStory({
  steps,
  land,
  name,
  people,
  audioSrc,
  reportHref,
  actions,
  onLeave,
  onStep,
  still,
  sheets,
}: {
  steps: readonly StoryStep[];
  land: Land;
  name: string | null;
  people: Readonly<Record<Side, StoryPerson | null>>;
  audioSrc: string | null;
  reportHref: string;
  actions: StoryActions;
  /** Back on the first step. */
  onLeave: () => void;
  onStep?: (key: StoryStep["key"]) => void;
  still?: boolean;
  sheets?: ReactNode;
}) {
  const [asked, setAt] = useState(() =>
    typeof window === "undefined" ? 0 : stepOf(steps.length),
  );
  const [turned, setTurned] = useState<"on" | "back">("on");
  // A step can go away when the call's own facts arrive.
  const at = Math.min(asked, steps.length - 1);
  const step = steps[at];
  const last = at === steps.length - 1;
  const {
    ref: player,
    events,
    stop,
    ...sound
  } = useSound(audioSrc, land.durationMs);

  useEffect(() => {
    const onPop = () => {
      const next = stepOf(steps.length);
      setAt((before) => {
        setTurned(next < before ? "back" : "on");
        return next;
      });
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [steps.length]);

  const go = useCallback(
    (to: number) => {
      if (to < 0 || to >= steps.length || to === at) return;
      haptic("tap");
      if (to === at - 1 && stepOf(steps.length) === at && at > 0) {
        window.history.back();
        return;
      }
      window.history.pushState({ ...placeOf(), sxStory: to }, "");
      setTurned(to < at ? "back" : "on");
      setAt(to);
    },
    [at, steps.length],
  );
  const back = () => (at > 0 ? go(at - 1) : onLeave());

  // The step's words take the focus; what was playing belongs to the step.
  const heading = useRef<HTMLHeadingElement>(null);
  const first = useRef(true);
  useEffect(() => {
    stop();
    onStep?.(step.key);
    if (first.current) first.current = false;
    else heading.current?.focus({ preventScroll: true });
    // onStep is a new function on every draw of the page around it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step.key, stop]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey) return;
      if (document.querySelector("dialog[open]")) return;
      if (
        event.target instanceof HTMLElement &&
        event.target.closest("input, textarea, select, [contenteditable]")
      )
        return;
      if (event.key === "ArrowRight") go(at + 1);
      else if (event.key === "ArrowLeft") go(at - 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [at, go]);

  const finger = useRef<{ x: number; y: number } | null>(null);
  const onTouchStart = (event: TouchEvent) => {
    const touch = event.touches[0];
    finger.current =
      event.touches.length === 1 &&
      !(event.target as HTMLElement).closest("dialog")
        ? { x: touch.clientX, y: touch.clientY }
        : null;
  };
  const onTouchEnd = (event: TouchEvent) => {
    const from = finger.current;
    finger.current = null;
    if (!from) return;
    const touch = event.changedTouches[0];
    const x = touch.clientX - from.x;
    if (
      Math.abs(x) < SWIPE ||
      Math.abs(x) < 1.4 * Math.abs(touch.clientY - from.y)
    )
      return;
    go(at + (x < 0 ? 1 : -1));
  };

  const hear = (heard: Heard) => ({
    playing: sound.from === heard.startMs,
    failed: sound.failed,
    onPlay: audioSrc ? () => sound.toggle(heard.startMs) : null,
  });
  const after = last ? null : steps[at + 1];
  const onwards = !after
    ? null
    : after.key === "moment" && !after.decided
      ? "Hear a moment"
      : MORE[after.key];
  const title = { ref: heading, tabIndex: -1, className: styles.title };
  const forward = (
    <button
      type="button"
      className={styles.round}
      aria-label={onwards ?? undefined}
      data-sx-feature="call_story_next"
      onClick={() => go(at + 1)}
    >
      <ArrowRight size={24} aria-hidden="true" />
    </button>
  );
  const main = onwards ? (
    <button
      type="button"
      className={styles.main}
      data-sx-feature="call_story_next"
      onClick={() => go(at + 1)}
    >
      {onwards}
      <ArrowRight size={20} aria-hidden="true" />
    </button>
  ) : (
    <Link
      href={reportHref}
      className={styles.main}
      data-sx-feature="call_story_full_report"
    >
      Full report
      <ArrowRight size={20} aria-hidden="true" />
    </Link>
  );

  return (
    <>
      <StoryFrame
        land={land}
        look={lookOf(step, land)}
        playing={sound.at}
        label={`The call as two rows of voices over time. Step ${at + 1} of ${steps.length}.`}
        still={still}
        name={name}
        full={{ href: reportHref, label: "Full report" }}
        stepKey={step.key}
        turned={turned}
        onBack={back}
        onTap={(way) => go(at + way)}
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
        foot={
          step.key === "moment" && audioSrc ? (
            <>
              <button
                type="button"
                className={styles.main}
                data-sx-feature="call_story_play"
                aria-pressed={sound.from === step.heard.startMs}
                onClick={() => sound.toggle(step.heard.startMs)}
              >
                {sound.from === step.heard.startMs ? (
                  <>
                    <Pause size={20} aria-hidden="true" /> Pause
                  </>
                ) : (
                  <>
                    <Play size={20} aria-hidden="true" /> Hear it
                  </>
                )}
              </button>
              {last ? null : forward}
            </>
          ) : step.key === "next" ? (
            <NextFoot actions={actions} reportHref={reportHref} />
          ) : (
            main
          )
        }
      >
        {step.key === "result" ? (
          <Result
            step={step}
            title={title}
            onNext={
              steps.at(-1)?.key === "next" ? () => go(steps.length - 1) : null
            }
          />
        ) : step.key === "moment" ? (
          <Decided
            step={step}
            title={title}
            people={people}
            {...hear(step.heard)}
          />
        ) : step.key === "customer" ? (
          <Customer step={step} title={title} people={people} hear={hear} />
        ) : step.key === "better" ? (
          <Better step={step} title={title} />
        ) : (
          <Next step={step} title={title} people={people} actions={actions} />
        )}
      </StoryFrame>
      {audioSrc ? (
        <audio ref={player} src={audioSrc} preload="none" {...events} />
      ) : null}
      {sheets}
    </>
  );
}

function lookOf(step: StoryStep, land: Land): Look {
  if (step.key === "result") return { at: "whole", tone: step.tone };
  if (step.key === "moment")
    return {
      at: "moment",
      from: stretchAt(land, step.heard.startMs),
      to: stretchAt(land, Math.max(step.heard.startMs, step.heard.endMs - 1)),
      side: step.heard.side,
    };
  if (step.key === "customer")
    return {
      at: "side",
      side: "customer",
      marks: step.lines.flatMap(({ heard }) =>
        heard ? [stretchAt(land, heard.startMs)] : [],
      ),
    };
  if (step.key === "better") {
    const heard = step.change?.heard ?? step.well?.heard;
    return {
      at: "side",
      side: "seller",
      marks: heard ? [stretchAt(land, heard.startMs)] : [],
    };
  }
  return { at: "after" };
}

/* ---------- The steps ---------- */

type Title = Readonly<{
  ref: React.RefObject<HTMLHeadingElement | null>;
  tabIndex: number;
  className: string;
}>;
type People = Readonly<Record<Side, StoryPerson | null>>;

/** A long name goes by its first word inside a sentence. */
const shortName = (name: string) =>
  name.length > 22 ? (name.split(/\s+/)[0] ?? name) : name;

/** Hindi and Marathi words, for the letters' height and a reader's voice. */
const tongue = (text: string) =>
  /[\u0900-\u097f]/.test(text) ? "hi" : undefined;

/** Each letter group has room: a long title is set smaller, never cut. */
const sized = (text: string) =>
  text.length > 64 ? "long" : text.length > 30 ? "middle" : undefined;

function Result({
  step,
  title,
  onNext,
}: {
  step: ResultStep;
  title: Title;
  onNext: (() => void) | null;
}) {
  return (
    <>
      {step.named ? null : <p className={styles.over}>How it went</p>}
      <h1 {...title} data-size={sized(step.title)} data-tone={step.tone}>
        {step.title}
      </h1>
      {step.money ? (
        <p className={styles.money} data-tone={step.tone}>
          {step.money.amount ? <strong>{step.money.amount}</strong> : null}
          <span>{step.money.words}</span>
        </p>
      ) : null}
      {step.meaning ? <p className={styles.plain}>{step.meaning}</p> : null}
      {step.next && onNext ? (
        <button
          type="button"
          className={styles.then}
          data-sx-feature="call_story_do_next"
          onClick={onNext}
        >
          <CalendarClock size={20} aria-hidden="true" />
          <span>
            <strong>
              {step.next.date ? dayWords(step.next.date) : "Next"}
            </strong>{" "}
            {step.next.text}
          </span>
        </button>
      ) : null}
    </>
  );
}

function Decided({
  step,
  title,
  people,
  failed,
}: {
  step: MomentStep;
  title: Title;
  people: People;
  failed: boolean;
}) {
  const { heard } = step;
  return (
    <>
      <p className={styles.over}>
        {step.decided ? "The moment that decided it" : "A moment to hear"}{" "}
        <b>{clock(heard.startMs)}</b>
      </p>
      <h1
        {...title}
        data-size={quoteSize(heard.words)}
        data-quote=""
        lang={tongue(heard.words)}
      >
        <q>{heard.words}</q>
      </h1>
      <Who side={heard.side} people={people} />
      <p className={styles.plain}>{step.why ?? step.title}</p>
      {failed ? <NoSound /> : null}
    </>
  );
}

const quoteSize = (words: string) =>
  words.length > 110 ? "long" : words.length > 48 ? "middle" : undefined;

function Who({ side, people }: { side: Side | null; people: People }) {
  const person = side ? people[side] : null;
  if (!person) return null;
  return (
    <p className={styles.who}>
      {person.face(28)}
      <span>{person.name}</span>
    </p>
  );
}

function NoSound() {
  return (
    <p className={styles.trouble} role="alert">
      The recording did not play here. Try again, or hear it in the full report.
    </p>
  );
}

function Customer({
  step,
  title,
  people,
  hear,
}: {
  step: CustomerStep;
  title: Title;
  people: People;
  hear: (heard: Heard) => {
    playing: boolean;
    failed: boolean;
    onPlay: (() => void) | null;
  };
}) {
  const failed = step.lines.some(
    (line) => line.heard && hear(line.heard).failed,
  );
  return (
    <>
      <h1 {...title} className={styles.small}>
        {people.customer
          ? `What ${shortName(people.customer.name)} said`
          : "What the customer said"}
      </h1>
      <ul className={styles.lines} data-count={step.lines.length}>
        {step.lines.map((line) => {
          const sound = line.heard ? hear(line.heard) : null;
          const words = line.own ? <q>{line.text}</q> : line.text;
          return (
            <li key={line.kind} data-kind={line.kind} lang={tongue(line.text)}>
              <span className={styles.kind}>
                {LINE[line.kind]}
                {line.guess ? <i>a guess</i> : null}
              </span>
              {sound?.onPlay && line.heard ? (
                <button
                  type="button"
                  data-sx-feature="call_story_play"
                  aria-pressed={sound.playing}
                  onClick={sound.onPlay}
                >
                  <span>{words}</span>
                  <small>
                    {sound.playing ? (
                      <Pause size={16} aria-hidden="true" />
                    ) : (
                      <Play size={16} aria-hidden="true" />
                    )}
                    {clock(line.heard.startMs)}
                  </small>
                </button>
              ) : (
                <p>{words}</p>
              )}
            </li>
          );
        })}
      </ul>
      {failed ? <NoSound /> : null}
    </>
  );
}

function Better({ step, title }: { step: BetterStep; title: Title }) {
  const { change, well, lesson } = step;
  if (!change)
    return (
      <>
        <p className={styles.over}>This went well</p>
        <h1 {...title} data-size={sized(well?.text ?? "")}>
          {well?.text}
        </h1>
      </>
    );
  return (
    <>
      {well ? (
        <p className={styles.well}>
          <Check size={20} aria-hidden="true" />
          <span>{well.text}</span>
        </p>
      ) : null}
      <div className={styles.say}>
        <p className={styles.over}>
          {change.kind === "say" ? "Say this next time" : "Do this next time"}
        </p>
        <h1
          {...title}
          data-size={quoteSize(change.text)}
          data-quote=""
          lang={tongue(change.text)}
        >
          {change.kind === "say" ? <q>{change.text}</q> : change.text}
        </h1>
      </div>
      {change.was ? <p className={styles.plain}>{change.was}</p> : null}
      {lesson ? (
        <Link
          href={viewHref({ kind: "lesson", id: lesson.id })}
          className={styles.then}
          data-sx-feature="call_story_lesson"
        >
          <GraduationCap size={20} aria-hidden="true" />
          <span>
            <strong>Ask Dipak</strong> {lesson.title}
          </span>
        </Link>
      ) : null}
    </>
  );
}

function Next({
  step,
  title,
  people,
  actions,
}: {
  step: NextStep;
  title: Title;
  people: People;
  actions: StoryActions;
}) {
  const when = step.date ? dayWords(step.date) : null;
  const gone = step.date ? dayGone(step.date) : false;
  const who =
    step.who === "customer"
      ? `${people.customer?.name ?? "The customer"} promised`
      : step.who === "seller"
        ? "Promised to the customer"
        : gone
          ? "It was set for"
          : "What happens next";
  const big = when ?? step.title ?? "No next step in this call";
  return (
    <>
      <p className={styles.over}>{who}</p>
      <h1 {...title} data-size={sized(big)}>
        {big}
      </h1>
      {when && step.title ? <p className={styles.plain}>{step.title}</p> : null}
      {gone && !actions.set ? (
        <p className={styles.over}>This day has passed.</p>
      ) : null}
      {actions.set ? (
        <p className={styles.well}>
          <Check size={20} aria-hidden="true" />
          <span>
            Follow-up set <strong>{actions.set}</strong>
          </span>
        </p>
      ) : null}
    </>
  );
}

function NextFoot({
  actions,
  reportHref,
}: {
  actions: StoryActions;
  reportHref: string;
}) {
  const { followUp, set, whatsapp, call } = actions;
  const wide =
    followUp && !set ? "follow" : whatsapp ? "whatsapp" : call ? "call" : null;
  return (
    <>
      {wide === "follow" ? (
        <button
          type="button"
          className={styles.main}
          data-sx-feature="call_story_follow_up"
          onClick={followUp!}
        >
          <CalendarClock size={20} aria-hidden="true" />
          Set follow-up
        </button>
      ) : null}
      {whatsapp ? (
        <a
          href={whatsapp}
          target="_blank"
          rel="noreferrer"
          className={wide === "whatsapp" ? styles.main : styles.round}
          data-brand="whatsapp"
          aria-label="WhatsApp"
          data-sx-feature="call_story_whatsapp"
        >
          <WhatsAppGlyph size={24} />
          {wide === "whatsapp" ? "WhatsApp" : null}
        </a>
      ) : null}
      {call ? (
        <Link
          {...call}
          className={wide === "call" ? styles.main : styles.round}
          aria-label="Call"
          data-sx-feature="call_story_call"
        >
          <Phone size={22} aria-hidden="true" />
          {wide === "call" ? "Call" : null}
        </Link>
      ) : null}
      <Link
        href={reportHref}
        className={wide ? styles.quiet : styles.main}
        data-sx-feature="call_story_full_report"
      >
        Full report
        <ArrowRight size={20} aria-hidden="true" />
      </Link>
    </>
  );
}

/** A date the report gives as one ("2026-12-26", with or without a time). */
function dayOf(date: string): { at: Date; plain: boolean } | null {
  const plain = /^\d{4}-\d{2}-\d{2}$/.test(date);
  if (!plain && !/^\d{4}-\d{2}-\d{2}T\d/.test(date)) return null;
  const at = new Date(plain ? `${date}T00:00:00` : date);
  return Number.isNaN(at.getTime()) ? null : { at, plain };
}

/** Whether that day, or that time of it, lies behind us. */
export function dayGone(date: string, now = new Date()): boolean {
  const day = dayOf(date);
  if (!day) return false;
  const end = new Date(day.at);
  if (day.plain) end.setHours(23, 59, 59);
  return end < now;
}

/** "2026-12-26" as "Saturday 26 December", with the time when it has one. */
export function dayWords(date: string, now = new Date()): string {
  const read = dayOf(date);
  if (!read) return date;
  const { at, plain } = read;
  const start = (day: Date) =>
    new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
  const days = Math.round((start(at) - start(now)) / 86_400_000);
  const day =
    days === 0
      ? "Today"
      : days === 1
        ? "Tomorrow"
        : new Intl.DateTimeFormat("en-GB", {
            weekday: "long",
            day: "numeric",
            month: "long",
            // Another year is said, or an old call reads like this week's.
            year:
              at.getFullYear() === now.getFullYear() ? undefined : "numeric",
          }).format(at);
  if (plain) return day;
  const time = new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
  })
    .format(at)
    .replace(/\u202f/g, " ")
    .toLowerCase();
  return `${day}, ${time}`;
}

/* ---------- The recording ---------- */

/** The call's recording, played from a second. It starts only on a tap. */
function useSound(src: string | null, durationMs: number) {
  const ref = useRef<HTMLAudioElement>(null);
  const [from, setFrom] = useState<number | null>(null);
  const [at, setAt] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const stop = useCallback(() => {
    ref.current?.pause();
    setFrom(null);
    setAt(null);
  }, []);
  const toggle = (startMs: number) => {
    const player = ref.current;
    if (!player || !src) return;
    if (from === startMs) return stop();
    setFailed(false);
    setFrom(startMs);
    player.currentTime = startMs / 1000;
    void player.play().catch((error: unknown) => {
      // Stopped again before it began is no failure.
      if (error instanceof DOMException && error.name === "AbortError") return;
      stop();
      setFailed(true);
    });
  };
  return {
    ref,
    from,
    at,
    failed,
    toggle,
    stop,
    events: {
      onTimeUpdate: () => {
        const player = ref.current;
        if (player && !player.paused)
          setAt(Math.min(1, (player.currentTime * 1000) / durationMs));
      },
      onEnded: stop,
      onError: () => {
        if (from === null) return;
        stop();
        setFailed(true);
      },
    },
  } as const;
}
