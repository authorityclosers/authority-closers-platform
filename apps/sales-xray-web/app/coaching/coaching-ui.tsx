"use client";

import {
  ArrowDown,
  Headphones,
  PencilLine,
  Sparkles,
  Target,
} from "lucide-react";
import type { ReactNode } from "react";
import { PillarHeading, StoryCard } from "../report-visuals/visuals";
import { kitStyles } from "../ui/kit";
import type {
  Coaching,
  Evidence,
  Strength,
  TextLesson,
} from "./coaching-client";
import {
  BETTER,
  FOCUS,
  NEXT,
  THEIR,
  gapCopy,
  type CoachingPillarCopy,
} from "./coaching-copy";
import { timeLabel } from "./coaching-format";
import { useTheirCoaching } from "./coaching-voice";
import { EvidencePlayer } from "./evidence-player";
import { CoachingMedia, requestClip } from "./media-player";
import type { CoachingClip } from "./media-contract";
import styles from "./coaching.module.css";

export { callDate } from "./coaching-format";

/**
 * One numbered pillar with the Report's own heading (Strike A's primitive):
 * the number, Dipak's title and his subtitle, then the content (spec 2, 7, 9).
 */
export function Pillar({
  id,
  copy,
  level = 2,
  children,
}: {
  id: string;
  copy: CoachingPillarCopy;
  /** 3 inside a page that already has its own section heading (the Report). */
  level?: 2 | 3;
  children: ReactNode;
}) {
  const heading = `${id}-heading`;
  return (
    <section
      id={id}
      className={styles.pillar}
      aria-labelledby={heading}
      tabIndex={-1}
      data-coaching-pillar={copy.number}
    >
      <PillarHeading
        index={copy.number}
        level={level}
        id={heading}
        title={copy.label}
        subtitle={copy.subtitle}
      />
      {children}
    </section>
  );
}

/** A quiet label inside a card, as the Report's cards carry. */
export function CardLabel({ children }: { children: ReactNode }) {
  return <span className={styles.cardLabel}>{children}</span>;
}

export type Chip = { text: string; tone?: "accent" | "good" | "neutral" };

/**
 * Spec pillar 1, optional coach media: Dipak's recommended clip, if it is
 * open to play, one tap away from the focus. Locked clips are never offered.
 */
export function dipakTake(clips?: CoachingClip[]) {
  const first = clips?.[0];
  return first && first.access !== "locked" ? first : null;
}

/** Pillar 1: the one focus, readable in a few seconds. */
export function FocusHero({
  label,
  chips,
  explanation,
  why,
  reason,
  brief = false,
  evidenceAnchor,
  lessonAnchor,
  mission,
  missionAnchor,
  take,
  children,
}: {
  label: string;
  chips: Chip[];
  /** Null when the box below says it. */
  explanation: string | null;
  /** Null when it would only repeat the explanation. */
  why: string | null;
  /** Null while one call is all there is: its chip says so. */
  reason: string | null;
  /** Simple detail (report settings): the focus and the mission, no why. */
  brief?: boolean;
  /** Existing source moments behind this focus, when available. */
  evidenceAnchor?: string;
  /** Only provided when this view contains the current focus's lesson. */
  lessonAnchor?: string;
  mission: string;
  missionAnchor: string;
  /** Dipak's recommended clip in pillar 3 ("Hear Dipak's take"). */
  take?: CoachingClip | null;
  children?: ReactNode;
}) {
  const they = useTheirCoaching();
  return (
    <StoryCard emphasis>
      {chips.length ? (
        <p className={styles.chips}>
          {chips.map((chip) => (
            <span
              key={chip.text}
              className={styles.chip}
              data-tone={chip.tone ?? "neutral"}
            >
              {chip.text}
            </span>
          ))}
        </p>
      ) : null}
      <p className={styles.focusTitle}>{label}</p>
      {explanation ? <p className={styles.lead}>{explanation}</p> : null}
      {take ? (
        <button
          data-sx-feature="coaching_ui_request_clip"
          type="button"
          className={`${kitStyles.button} ${styles.take}`}
          onClick={() => requestClip(take)}
        >
          <Headphones size={14} aria-hidden="true" />
          {FOCUS.take} · {timeLabel(take.end_ms - take.start_ms)}
        </button>
      ) : null}
      {children}
      {brief || (!why && !reason) ? null : (
        <div className={styles.pair}>
          {why ? (
            <div className={styles.fact}>
              <CardLabel>{FOCUS.whyMatters}</CardLabel>
              <p>{why}</p>
            </div>
          ) : null}
          {reason ? (
            <div className={styles.fact}>
              <CardLabel>{FOCUS.whyFocus}</CardLabel>
              <p>{reason}</p>
              {evidenceAnchor ? (
                <a
                  data-sx-feature="coaching_focus_jump"
                  data-sx-value="evidence"
                  className={styles.jump}
                  href={`#${evidenceAnchor}`}
                  aria-controls={evidenceAnchor}
                >
                  {FOCUS.seeMoments} <ArrowDown size={13} aria-hidden="true" />
                </a>
              ) : null}
            </div>
          ) : null}
        </div>
      )}
      <div className={styles.nextCall}>
        <p>
          <span>{they ? THEIR.onNextCall : FOCUS.onNextCall}</span>
          <span>{mission}</span>
        </p>
        <div className={styles.nextCallActions}>
          {lessonAnchor ? (
            <a
              data-sx-feature="coaching_focus_jump"
              data-sx-value="lesson"
              className={styles.jump}
              href={`#${lessonAnchor}`}
              aria-controls={lessonAnchor}
            >
              {FOCUS.seeLesson} <ArrowDown size={13} aria-hidden="true" />
            </a>
          ) : null}
          <a
            data-sx-feature="coaching_focus_jump"
            data-sx-value="mission"
            className={styles.jump}
            href={`#${missionAnchor}`}
            aria-controls={missionAnchor}
          >
            {FOCUS.seeMission} <ArrowDown size={13} aria-hidden="true" />
          </a>
        </div>
      </div>
    </StoryCard>
  );
}

type Lesson = Omit<TextLesson, "own_call"> & { own_call: Evidence | null };

/** A mission made from the report's own advice ends in the focus's very words:
 *  under them it says only what it adds. */
export function missionUnder(mission: string, explanation: string) {
  const told = explanation.trim();
  if (!told || !mission.trim().endsWith(told)) return mission;
  const adds = mission
    .trim()
    .slice(0, -told.length)
    .replace(/[\s:]+$/u, "");
  return adds ? `${adds}.` : mission;
}

/** The box "On your next call" holds the advice itself: a mission that only
 *  points at the line above it ("Try the report's suggested change") takes
 *  that line's place, and the line is said once. */
export function nextCallWords(
  mission: string,
  explanation: string,
): { explanation: string | null; mission: string } {
  const left = missionUnder(mission, explanation);
  return left !== mission &&
    /^try the report.s suggested change\.$/iu.test(left)
    ? { explanation: null, mission: explanation.trim() }
    : { explanation, mission: left };
}

/** The same words, whatever the case, spacing or closing full stop. */
export function sameLine(line: string, other: string) {
  const words = (text: string) =>
    text
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim()
      .replace(/[.!?…]+$/u, "");
  return words(line) !== "" && words(line) === words(other);
}

/**
 * Pillar 3 in the spec's order: idea, framework, your call against a better
 * direction, then Dipak's reviewed clip. With a clip the text stays a short
 * summary; without one it is the complete lesson. Never an empty state.
 */
export function LessonPanel({
  id = "coaching-better",
  level,
  copy,
  lesson,
  clips,
  fallbackObservation,
  strength,
  acrossCalls = false,
}: {
  id?: string;
  level?: 2 | 3;
  copy: CoachingPillarCopy;
  lesson: Lesson;
  clips?: CoachingClip[];
  fallbackObservation: string;
  strength?: Strength | null;
  /** My coaching: the strength comes from the newest call that showed one. */
  acrossCalls?: boolean;
}) {
  const they = useTheirCoaching();
  const media = Boolean(clips?.length);
  // One level below the pillar heading (h3 under an h2, h4 inside the Report).
  const Title = level === 3 ? "h4" : "h3";
  // Authored lessons (every AC Sandbox call, the design review) give the
  // mission as the idea and the better direction too: say each line once.
  const idea = [lesson.better_direction, lesson.next_call_connection].some(
    (line) => sameLine(lesson.quick_idea, line),
  )
    ? null
    : lesson.quick_idea;
  const good = sameLine(lesson.good_looks_like, lesson.better_direction)
    ? null
    : lesson.good_looks_like;
  const observation = lesson.own_call?.observation ?? fallbackObservation;
  // Some retained synthetic lessons use the quote as their observation too.
  // Its full, source-bound words remain in the moment above; say it once.
  // A report's advice can stand here as what the call did, and again as the
  // better direction beside it: the moment above is what the call did.
  const repeatsQuote =
    lesson.own_call &&
    (sameLine(observation, lesson.own_call.quote) ||
      (acrossCalls &&
        missionUnder(lesson.better_direction, observation) !==
          lesson.better_direction));
  const wording = lesson.example_wording.length ? (
    <div>
      <CardLabel>{BETTER.wording}</CardLabel>
      <ul className={styles.wording}>
        {lesson.example_wording.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </div>
  ) : null;
  return (
    <Pillar id={id} copy={copy} level={level}>
      <StoryCard label={media ? BETTER.dipak : BETTER.textLesson} tone="accent">
        <Title className={styles.lessonTitle}>{lesson.title}</Title>
        {idea ? <p>{idea}</p> : null}
        {lesson.framework.length ? (
          <div className={styles.framework}>
            <ol className={styles.steps} aria-label={BETTER.framework}>
              {lesson.framework.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
            <p className={styles.note}>{BETTER.frameworkNote}</p>
          </div>
        ) : null}
        <div className={styles.compare}>
          <div>
            {/* The quote itself is the first moment in pillar 2, just above. */}
            <CardLabel>
              {lesson.own_call
                ? (they ? THEIR.callAt : BETTER.yourCallAt)(
                    timeLabel(lesson.own_call.start_ms),
                  )
                : they
                  ? THEIR.call
                  : BETTER.yourCall}
            </CardLabel>
            <p>{repeatsQuote ? BETTER.momentAbove : observation}</p>
          </div>
          <div data-kind="better">
            <CardLabel>{BETTER.betterDirection}</CardLabel>
            <p>{lesson.better_direction}</p>
          </div>
        </div>
      </StoryCard>
      <CoachingMedia
        clips={clips}
        forCall={!acrossCalls}
        headingLevel={level === 3 ? 4 : 3}
      />
      {media ? null : wording ? <StoryCard>{wording}</StoryCard> : null}
      {strength ? (
        <StoryCard
          label={they ? THEIR.strength : BETTER.strength}
          tone="good"
          icon={Sparkles}
        >
          <p className={styles.strengthTitle}>{strength.title}</p>
          <ul
            className={`${styles.moments} ${styles.inset}`}
            aria-label="What worked on this call"
          >
            {strength.evidence.map((moment) => (
              <EvidencePlayer
                key={`${moment.segment_id}:${moment.start_ms}`}
                evidence={moment}
                showCall={acrossCalls}
              />
            ))}
          </ul>
          <p className={styles.note}>
            {acrossCalls
              ? they
                ? THEIR.strengthAcross
                : BETTER.strengthAcross
              : they
                ? THEIR.strengthCall
                : BETTER.strengthCall}{" "}
            {they ? THEIR.strengthKeep : BETTER.strengthKeep}
          </p>
        </StoryCard>
      ) : null}
      <details className={styles.more}>
        <summary data-sx-feature="coaching_ui_full_lesson">
          {BETTER.fullLesson}
        </summary>
        <div className={styles.moreBody}>
          {media ? wording : null}
          <p>
            <CardLabel>{BETTER.whyMatters}</CardLabel>
            {lesson.why_it_matters}
          </p>
          {good ? (
            <p>
              <CardLabel>{BETTER.good}</CardLabel>
              {good}
            </p>
          ) : null}
          <p>
            <CardLabel>{BETTER.whenUse}</CardLabel>
            {lesson.when_to_use}
          </p>
          <p>
            <CardLabel>{BETTER.whenNot}</CardLabel>
            {lesson.when_not}
          </p>
          {lesson.checklist.length ? (
            <div>
              <CardLabel>{BETTER.checklist}</CardLabel>
              <ul>
                {lesson.checklist.map((check) => (
                  <li key={check}>{check}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {/* Spec 6.6: the full lesson ends with the same active mission. */}
          <p>
            <CardLabel>{they ? THEIR.mission : BETTER.mission}</CardLabel>
            {lesson.next_call_connection}
          </p>
          <p className={styles.note}>{lesson.source}</p>
        </div>
      </details>
    </Pillar>
  );
}

/** Pillar 4: one practice and exactly one observable next-call mission. */
export function MissionPanel({
  id,
  level,
  copy,
  mission,
  practice,
  since,
  foot,
}: {
  id: string;
  level?: 2 | 3;
  copy: CoachingPillarCopy;
  mission: NonNullable<Coaching["mission"]>;
  practice: Pick<
    NonNullable<Coaching["practice"]>,
    "exercise" | "success_condition"
  > & { estimated_minutes?: number | null };
  since?: string;
  foot?: ReactNode;
}) {
  const they = useTheirCoaching();
  return (
    <Pillar id={id} copy={copy} level={level}>
      <StoryCard
        label={they ? THEIR.mission : NEXT.mission}
        tone="accent"
        icon={Target}
        aside={since ? NEXT.since(since) : undefined}
      >
        <p className={styles.missionBehavior} data-active-mission="">
          {mission.behavior}
        </p>
        <dl className={styles.terms}>
          <div>
            <dt>{NEXT.useWhen}</dt>
            <dd>{mission.context}</dd>
          </div>
          <div>
            <dt>{NEXT.doneWhen}</dt>
            <dd>{mission.done_when}</dd>
          </div>
        </dl>
        <p className={styles.cue}>
          <span>{NEXT.cue}</span> {mission.cue}
        </p>
      </StoryCard>
      <StoryCard
        label={NEXT.practice}
        icon={PencilLine}
        aside={
          practice.estimated_minutes
            ? NEXT.minutes(practice.estimated_minutes)
            : undefined
        }
      >
        <p>{practice.exercise}</p>
        <p className={styles.momentNote}>
          <strong>{NEXT.success}:</strong> {practice.success_condition}
        </p>
      </StoryCard>
      {foot ? <p className={styles.note}>{foot}</p> : null}
    </Pillar>
  );
}

/** Dipak's name for a gap type (spec pillar 2 table). */
export function gapLabel(gap: string) {
  return gapCopy(gap).name;
}
