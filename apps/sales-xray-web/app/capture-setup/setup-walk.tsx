"use client";

/**
 * Phone setup, one ask per screen (owner, 20 Nov 2026: style C "See what to
 * tap", "implement this and make it live on the next version"). Each screen
 * asks one thing: a picture of the exact phone screen that comes next with the
 * button to press ringed, a headline, one sentence, one green button pinned in
 * thumb reach and a quiet Not now. Granted screens are skipped, coming back
 * from Android's question lands on the next screen, and the screen is kept on
 * this phone so closing the app resumes.
 *
 * The walk only shows and moves; what each button asks of Android, and what
 * Not now remembers, is the gate's (permissions-gate.tsx), so the rules of
 * what holds the app stay in one place (permissions-rules.ts).
 *
 * The consent screen shows the sealed words exactly as the server has them,
 * in full, with equal Turn on and Not now and nothing pre-ticked.
 */

import {
  BarChart3,
  BatteryCharging,
  Bell,
  Check,
  ChevronLeft,
  FolderOpen,
  History,
  Phone,
  PhoneCall,
  Settings2,
  UsersRound,
  X,
  type LucideIcon,
} from "lucide-react";
import {
  Fragment,
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";

import type { SetupStatus } from "../leads/native-phone";
import { Button } from "../ui/kit";
import { playChime, playPlead, primeChime } from "./chime";
import walk from "./setup-walk.module.css";
import {
  ASK_STEPS as ASK_ORDER,
  CALL_STEPS,
  WALK_STEP_KEY,
  WALK_WELCOMED_KEY,
  askSteps,
  isAsk,
  nextStep,
  readKey,
  resumeAt,
  writeKey,
  type AskStep,
  type WalkStep,
} from "./setup-walk-steps";
import {
  ALL_SET,
  ALMOST_SET,
  PLEA,
  WELCOME,
  batteryLines,
  folderPath,
  stepWords,
  welcomeLine,
  type StepWords,
} from "./setup-walk-words";
import {
  DoneArt,
  ShieldArt,
  WalkArt,
  type ArtProps,
} from "./walk-art/walk-art";

/** The folder to choose ("MIUI › sound_recorder › call_rec") as a chip on a
 *  line of its own, whole: a folder's name may hold a space ("Call
 *  Recordings"). The comma after it is only read out, so no line starts with
 *  one. Same words, same text. */
function withPath(line: string, path: string): ReactNode {
  const at = path ? line.indexOf(`${path}, `) : -1;
  if (at < 0) return line;
  return (
    <>
      {line.slice(0, at)}
      <span className={walk.path}>
        {path.split(" › ").map((name, index, names) => (
          <Fragment key={index}>
            {index ? " " : null}
            <span>{index < names.length - 1 ? `${name} ›` : name}</span>
          </Fragment>
        ))}
      </span>
      <span className={walk.spoken}>, </span>
      {line.slice(at + path.length + 2)}
    </>
  );
}

/** The page's layout: top bar, the step, and its buttons pinned at the foot. */
export function WalkFrame({
  titleId,
  progress,
  onBack,
  onClose,
  stage,
  badge,
  art,
  glyph,
  screen,
  overlay,
  title,
  children,
  actions,
}: {
  titleId: string;
  /** "Step N of M" (index from 0); none on the welcome and the end. */
  progress?: { index: number; total: number } | null;
  onBack?: () => void;
  onClose?: () => void;
  /** The phone picture: one fixed stage at the top of every step, so the
   *  eye never jumps as screens change (owner, 12 Dec 2026). */
  stage?: ReactNode;
  /** A small picture above the title where a screen has no phone picture
   *  (consent's shield, the end's tick), so the title starts a screen the
   *  same way everywhere. */
  badge?: ReactNode;
  art?: ReactNode;
  /** The step's own moving glyph, on the title's line. */
  glyph?: AskStep;
  /** Which screen this is: a new one slides in. */
  screen?: string;
  /** Over the page, outside the sliding screen: the granted tick. */
  overlay?: ReactNode;
  title: string;
  children?: ReactNode;
  actions: ReactNode;
}) {
  return (
    <>
      <div className={walk.top}>
        {onBack ? (
          <button
            data-sx-feature="capture_setup_walk_back"
            type="button"
            className={walk.iconButton}
            aria-label="Back"
            onClick={onBack}
          >
            <ChevronLeft size={24} aria-hidden="true" />
          </button>
        ) : (
          <span className={walk.spacer} />
        )}
        {progress && progress.total > 1 ? (
          <div className={walk.progress}>
            <ol
              className={walk.dots}
              aria-label={`Step ${progress.index + 1} of ${progress.total}`}
            >
              {Array.from({ length: progress.total }, (_, at) => (
                <li
                  key={at}
                  data-on={at <= progress.index ? "" : undefined}
                  data-now={at === progress.index ? "" : undefined}
                />
              ))}
            </ol>
            <span className={walk.count} aria-hidden="true">
              Step {progress.index + 1} of {progress.total}
            </span>
          </div>
        ) : (
          <span />
        )}
        {onClose ? (
          <button
            data-sx-feature="capture_setup_walk_close_phone_setup"
            type="button"
            className={walk.iconButton}
            aria-label="Close phone setup"
            onClick={onClose}
          >
            <X size={20} aria-hidden="true" />
          </button>
        ) : (
          <span className={walk.spacer} />
        )}
      </div>
      <div className={walk.body} key={screen} data-screen={screen}>
        {stage ? <div className={walk.stage}>{stage}</div> : null}
        {badge ? <div className={walk.badge}>{badge}</div> : null}
        <div className={walk.head}>
          {glyph ? <StepGlyph step={glyph} /> : null}
          <h1 id={titleId} className={walk.title}>
            {title}
          </h1>
        </div>
        {children}
        {art ? <div className={walk.art}>{art}</div> : null}
      </div>
      <div className={walk.actions}>{actions}</div>
      {overlay}
    </>
  );
}

const WELCOME_ROWS: Readonly<
  Record<AskStep, { icon: LucideIcon; label: string; on: string }>
> = {
  alerts: { icon: Bell, label: "Alerts", on: "Alerts on" },
  phone: { icon: Phone, label: "Phone", on: "Phone allowed" },
  call_log: { icon: History, label: "Call logs", on: "Work calls logged" },
  contacts: { icon: UsersRound, label: "Contacts", on: "Contacts allowed" },
  recordings: {
    icon: FolderOpen,
    label: "Recordings folder",
    on: "Folder chosen",
  },
  battery: { icon: BatteryCharging, label: "Battery", on: "Battery set" },
  analyse: { icon: BarChart3, label: "Analyse calls", on: "Analysis on" },
  test_call: { icon: PhoneCall, label: "Test call", on: "Test call found" },
};

/** The step's glyph in a soft brand tile, moving its own way (bell rings, battery fills). */
function StepGlyph({ step }: { step: AskStep }) {
  const { icon: Icon } = WELCOME_ROWS[step];
  return (
    <span className={walk.glyph} data-glyph={step} aria-hidden="true">
      <span className={walk.glyphHalo} />
      <Icon size={22} strokeWidth={2.2} />
    </span>
  );
}

/** Android's question for each one-permission screen, as the phone words it. */
const QUESTION: Readonly<Partial<Record<AskStep, string>>> = {
  phone: "Allow Sales XRay to make and manage phone calls?",
  call_log: "Allow Sales XRay to access your phone call logs?",
  contacts: "Allow Sales XRay to access your contacts?",
};

/** Android's permission page a Fix lands on. */
const PERMISSION_PAGE: Readonly<Partial<Record<AskStep, string>>> = {
  phone: "Phone permission",
  call_log: "Call logs permission",
  contacts: "Contacts permission",
};

/** A step just granted: a green tick that pops and flies to the progress. */
export function WalkCheer({
  step,
  done,
  onDone,
  quiet = false,
}: {
  step: AskStep;
  /** How far the walk is now: "3 of 8 done". */
  done?: { count: number; total: number };
  onDone: () => void;
  /** No chime or buzz (the storyboard of frozen frames). */
  quiet?: boolean;
}) {
  useEffect(() => {
    if (!quiet) playChime();
  }, [quiet]);
  return (
    <div
      className={walk.cheer}
      role="status"
      onAnimationEnd={(event) => {
        if (
          event.target === event.currentTarget &&
          event.animationName.includes("cheer-out")
        )
          onDone();
      }}
    >
      <span className={walk.cheerWash} aria-hidden="true" />
      <span className={walk.cheerBadge}>
        <span className={walk.shock} aria-hidden="true" />
        <span className={walk.shock} data-late="" aria-hidden="true" />
        {SPARKS.map((at) => (
          <span
            key={at}
            className={walk.spark}
            style={{ "--at": at } as CSSProperties}
          />
        ))}
        <svg viewBox="0 0 52 52" aria-hidden="true">
          <circle className={walk.cheerRing} cx={26} cy={26} r={23} />
          <path className={walk.cheerTick} d="M15 27l7.5 7.5L37 19" />
        </svg>
      </span>
      <span className={walk.cheerText}>{WELCOME_ROWS[step].on}</span>
      {done ? (
        <span className={walk.cheerCount}>
          {done.count} of {done.total} done
        </span>
      ) : null}
    </div>
  );
}

/** The burst round the tick: twelve sparks, every 30 degrees. */
const SPARKS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] as const;

/** The picture for a step on this phone. */
export function artFor(
  step: AskStep,
  status: SetupStatus,
  {
    settings,
    phase,
  }: {
    settings: boolean;
    phase: "battery" | "autostart";
  },
): ArtProps | null {
  switch (step) {
    case "alerts":
      return { kind: settings ? "alerts-settings" : "alerts" };
    case "phone":
    case "call_log":
    case "contacts":
      return settings
        ? { kind: "calls-settings", page: PERMISSION_PAGE[step] }
        : { kind: "calls", questions: [QUESTION[step] ?? ""] };
    case "recordings":
      return status.recorder?.kind === "private"
        ? { kind: "recordings-private" }
        : { kind: "recordings", path: folderPath(status) };
    case "battery": {
      const [battery, autostart] = batteryLines(status);
      if (phase === "autostart" && autostart)
        return { kind: "autostart", page: autostart.page };
      return {
        kind: "battery",
        page: battery?.page,
        choose: battery?.choose,
        others:
          status.family === "xiaomi"
            ? ["Battery saver (recommended)", "Restrict background apps"]
            : ["Optimised", "Restricted"],
        autostart: autostart?.page,
      };
    }
    case "test_call":
      return { kind: "test-call" };
    case "analyse":
      return null;
  }
}

export type SetupWalkProps = Readonly<{
  /** Start here instead of where the walk left off (the review fixture). */
  start?: WalkStep;
  /** The screens of this walk (walkSteps), fixed while it runs. */
  steps: readonly WalkStep[];
  /** Whether a screen still has something to ask, read live. */
  stillOpen: (step: AskStep) => boolean;
  status: SetupStatus;
  /** Android won't ask again for this screen's question: Open settings. */
  settingsFor: (step: AskStep) => boolean;
  /** The battery screen: battery first, then Autostart. */
  batteryPhase: "battery" | "autostart";
  /** The test call: not placed yet, waiting for its recording, or none found. */
  test: "ready" | "waiting" | "missing";
  /** The sealed consent words and the upload terms' details, from the server. */
  consent: { words: string; terms?: string } | null;
  /** This phone makes no calls (the all-set words). */
  noCalls?: boolean;
  busy: boolean;
  /** A line under the sentence (a picker cancelled, a screen that didn't open). */
  note?: string | null;
  /** The quiet button's spoken name: "Not now: Call log". */
  laterLabel: (step: AskStep) => string;
  /** The call log screen's quiet button is "Log calls myself" (company workspace, call history to allow). */
  logByHand?: boolean;
  onAsk: (step: AskStep) => void;
  onLater: (step: AskStep) => void;
  onNoCalls: () => void;
  onShown: (step: WalkStep, index: number, total: number) => void;
  /** The walk ended: Go to Home, or nothing left to ask. */
  onEnd: () => void;
  /**
   * What is already on, ticked on the last screen. Opened from Settings with
   * nothing left to ask, that screen alone shows: every tick, and Done.
   */
  granted?: readonly AskStep[];
  /** The last screen's button: Go to Home after sign-in, Done from Settings. */
  endLabel?: string;
  /** Open already pleading on this step (the storyboard's frozen frames). */
  pleadFor?: AskStep;
}>;

export function SetupWalk(props: SetupWalkProps) {
  const { steps, stillOpen, status } = props;
  const titleId = useId();
  const [shown, setCurrent] = useState<WalkStep | null>(
    () => props.start ?? resumeAt(steps, readKey(WALK_STEP_KEY), stillOpen),
  );
  // Granted, put off, or answered in Android's dialog: on to the next screen.
  const current =
    shown && isAsk(shown) && !stillOpen(shown)
      ? nextStep(steps, shown, stillOpen)
      : shown;
  const ended = useRef(false);
  // Something was put off on the way: the end says so.
  const [putOff, setPutOff] = useState(false);
  // Screens left with Not now: no tick for those.
  const [passed, setPassed] = useState<ReadonlySet<AskStep>>(new Set());
  // Not now, once: the button shakes its head and says what's lost; the
  // second tap skips (owner, 12 Dec 2026: "an organic reaction").
  const [plead, setPlead] = useState<AskStep | null>(props.pleadFor ?? null);
  const later = (step: AskStep) => {
    if (step !== "test_call") setPutOff(true);
    setPassed((value) => new Set([...value, step]));
    props.onLater(step);
  };
  // A screen that closed because Android said yes: a green tick on the way
  // to the next one (owner, 12 Dec 2026). Kept from the render before, as
  // React allows, so no effect runs in between.
  const [before, setBefore] = useState<WalkStep | null>(current);
  const [cheer, setCheer] = useState<{
    step: AskStep;
    n: number;
    done: { count: number; total: number };
  } | null>(null);
  if (before !== current) {
    setBefore(current);
    if (before && isAsk(before) && !stillOpen(before) && !passed.has(before)) {
      const all = askSteps(steps);
      setCheer({
        step: before,
        n: (cheer?.n ?? 0) + 1,
        done: {
          count: all.filter((each) => !stillOpen(each)).length,
          total: all.length,
        },
      });
    }
  }
  const cheering = cheer ? (
    <WalkCheer
      key={cheer.n}
      step={cheer.step}
      done={cheer.done}
      onDone={() => setCheer(null)}
    />
  ) : null;
  const onEnd = useRef(props.onEnd);
  const onShown = useRef(props.onShown);
  useEffect(() => {
    onEnd.current = props.onEnd;
    onShown.current = props.onShown;
  });

  const asks = askSteps(steps);
  const index = current && isAsk(current) ? asks.indexOf(current) : -1;

  // Kept on this phone so closing the app resumes; cleared at the end.
  useEffect(() => {
    if (current && current !== "all_set") writeKey(WALK_STEP_KEY, current);
    else writeKey(WALK_STEP_KEY, null);
    if (current === null && !ended.current) {
      ended.current = true;
      onEnd.current();
    }
  }, [current]);

  useEffect(() => {
    if (current) onShown.current(current, Math.max(0, index), asks.length);
  }, [current, index, asks.length]);

  if (!current) return null;

  const back = (() => {
    const at = steps.indexOf(current);
    for (let i = at - 1; i >= 0; i--) {
      const step = steps[i];
      if (step && (!isAsk(step) || stillOpen(step))) return step;
    }
    return null;
  })();
  const goBack = back ? () => setCurrent(back) : undefined;

  if (current === "welcome") {
    return (
      <WalkFrame
        titleId={titleId}
        onBack={undefined}
        screen="welcome"
        title={WELCOME.title}
        actions={
          <>
            <Button
              data-sx-feature="capture_setup_walk_write_key"
              variant="primary"
              className={walk.primary}
              onClick={() => {
                writeKey(WALK_WELCOMED_KEY, "1");
                setCurrent(nextStep(steps, "welcome", stillOpen));
              }}
            >
              {WELCOME.action}
            </Button>
            <Button
              data-sx-feature="capture_setup_walk_write_key"
              variant="ghost"
              className={walk.quiet}
              onClick={() => {
                writeKey(WALK_WELCOMED_KEY, "1");
                props.onNoCalls();
                const left = steps.filter(
                  (step) => !isAsk(step) || !CALL_STEPS.has(step),
                );
                setCurrent(
                  nextStep(
                    left,
                    "welcome",
                    (step) => !CALL_STEPS.has(step) && stillOpen(step),
                  ),
                );
              }}
            >
              {WELCOME.later}
            </Button>
          </>
        }
      >
        <p className={walk.line}>{welcomeLine(asks.length)}</p>
        <ol className={walk.plan}>
          {asks.map((step, at) => {
            const { icon: Icon, label } = WELCOME_ROWS[step];
            return (
              <li
                key={step}
                style={{ "--at": at } as CSSProperties}
                data-step={step}
              >
                <span className={walk.planIcon}>
                  <Icon size={18} aria-hidden="true" />
                </span>
                {label}
                <span className={walk.planCount} aria-hidden="true">
                  {at + 1}
                </span>
              </li>
            );
          })}
        </ol>
      </WalkFrame>
    );
  }

  if (current === "all_set") {
    const almost =
      putOff || asks.some((step) => step !== "test_call" && stillOpen(step));
    const words = almost
      ? ALMOST_SET
      : props.noCalls
        ? { ...ALL_SET, line: "Sales XRay is ready on this phone." }
        : ALL_SET;
    // Every tick: what this walk turned on, and what was on already.
    const ticked = [
      ...new Set([
        ...(props.granted ?? []),
        ...asks.filter((step) => !stillOpen(step) && !passed.has(step)),
      ]),
    ].sort((a, b) => ASK_ORDER.indexOf(a) - ASK_ORDER.indexOf(b));
    const waiting = asks.filter(
      (step) => step !== "test_call" && (stillOpen(step) || passed.has(step)),
    );
    return (
      <WalkFrame
        titleId={titleId}
        screen="all_set"
        overlay={cheering}
        title={words.title}
        badge={almost ? null : <DoneArt />}
        actions={
          <Button
            data-sx-feature="capture_setup_walk_activate"
            variant="primary"
            className={walk.primary}
            onClick={() => setCurrent(null)}
          >
            {props.endLabel ?? words.action}
          </Button>
        }
      >
        <p className={walk.line}>{words.line}</p>
        {ticked.length || waiting.length ? (
          <ul className={walk.ticks}>
            {ticked.map((step, at) => (
              <li key={step} data-on="" style={{ "--at": at } as CSSProperties}>
                <span className={walk.tick}>
                  <Check size={14} strokeWidth={3} aria-hidden="true" />
                </span>
                {WELCOME_ROWS[step].on}
              </li>
            ))}
            {waiting.map((step, at) => (
              <li
                key={step}
                style={{ "--at": ticked.length + at } as CSSProperties}
              >
                <span className={walk.tick} />
                {WELCOME_ROWS[step].label}: later
              </li>
            ))}
          </ul>
        ) : null}
      </WalkFrame>
    );
  }

  const step = current;
  const settings = props.settingsFor(step);
  const words: StepWords = stepWords(step, status, {
    settings,
    phase: props.batteryPhase,
    test: props.test,
    logByHand: step === "call_log" && props.logByHand === true,
  });
  const picture = artFor(step, status, {
    settings,
    phase: props.batteryPhase,
  });
  const progress = { index, total: asks.length };

  if (step === "analyse")
    return (
      <WalkFrame
        titleId={titleId}
        progress={progress}
        onBack={goBack}
        screen={step}
        overlay={cheering}
        title={words.title}
        badge={<ShieldArt />}
        actions={
          <div className={walk.pair}>
            <Button
              data-sx-feature="capture_setup_walk_activate"
              variant="primary"
              className={walk.primary}
              disabled={props.busy || !props.consent}
              aria-busy={props.busy || undefined}
              onClick={() => props.onAsk(step)}
            >
              {words.action}
            </Button>
            <Button
              data-sx-feature="capture_setup_walk_later"
              variant="secondary"
              className={walk.secondary}
              disabled={props.busy}
              aria-label={props.laterLabel(step)}
              onClick={() => later(step)}
            >
              {words.later}
            </Button>
          </div>
        }
      >
        {props.consent ? (
          <div className={walk.consent} data-sx-consent-words="">
            {/* The sealed consent words, exactly as the server has them. */}
            <p>{props.consent.words}</p>
            {props.consent.terms ? (
              <details className={walk.terms}>
                <summary data-sx-feature="capture_setup_walk_read_the_full_terms">
                  Read the full terms
                </summary>
                <p>{props.consent.terms}</p>
              </details>
            ) : null}
          </div>
        ) : null}
      </WalkFrame>
    );

  const plea = words.later === "Not now" ? PLEA[step] : undefined;
  const pleading = plead === step && Boolean(plea);
  return (
    <WalkFrame
      titleId={titleId}
      progress={progress}
      onBack={goBack}
      glyph={step}
      screen={`${step}${settings ? ":fix" : ""}`}
      overlay={cheering}
      title={words.title}
      stage={picture ? <WalkArt {...picture} /> : null}
      actions={
        <>
          {pleading ? (
            <p className={walk.plea} role="status">
              {plea}
            </p>
          ) : null}
          <Button
            data-sx-feature="capture_setup_walk_prime_chime"
            key={pleading ? "plead" : "ask"}
            variant="primary"
            className={walk.primary}
            disabled={props.busy}
            aria-busy={props.busy || undefined}
            data-fix={settings ? "" : undefined}
            data-plead={pleading ? "" : undefined}
            onClick={() => {
              primeChime();
              setPlead(null);
              props.onAsk(step);
            }}
          >
            {settings ? <Settings2 size={18} aria-hidden="true" /> : null}
            {words.action}
          </Button>
          <Button
            data-sx-feature="capture_setup_walk_skip_anyway"
            variant="ghost"
            className={walk.quiet}
            disabled={props.busy}
            aria-label={pleading ? undefined : props.laterLabel(step)}
            onClick={() => {
              if (plea && !pleading) {
                setPlead(step);
                playPlead();
                return;
              }
              setPlead(null);
              later(step);
            }}
          >
            {pleading ? "Skip anyway" : words.later}
          </Button>
        </>
      }
    >
      {words.line ? (
        <p className={settings ? walk.fixLine : walk.line}>
          {withPath(words.line, folderPath(status).join(" › "))}
        </p>
      ) : null}
      {step === "battery" ? (
        <ol className={walk.numbered}>
          {batteryLines(status).map((line, at) => (
            <li
              key={line.page}
              data-on={
                (props.batteryPhase === "autostart" ? 1 : 0) === at
                  ? ""
                  : undefined
              }
            >
              {line.page} → {line.choose}
            </li>
          ))}
        </ol>
      ) : null}
      {words.note ? <p className={walk.note}>{words.note}</p> : null}
      {props.note ? (
        <p className={walk.alert} role="status">
          {props.note}
        </p>
      ) : null}
    </WalkFrame>
  );
}
