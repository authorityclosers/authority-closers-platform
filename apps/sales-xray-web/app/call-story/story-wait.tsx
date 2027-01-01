"use client";

/**
 * The story before there is one. While the report is made: the step the server
 * is on, the time it says is left, and the call's own lines as soon as they are
 * written down; the picture (reading-stage.tsx) takes its shape from who really
 * spoke when. Nothing here runs ahead of the server. A call that stopped, or was too short to coach, says so
 * and leads to the call's own page, where its ways on are.
 */
import { ArrowRight, Phone, RotateCw } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";

import type { Progress } from "../acquisition-client";
import { readyInWords } from "../calls/ready-state";
import { useEarlyWords, type EarlyWords } from "../early-words";
import { WhatsAppGlyph } from "../leads/whatsapp-glyph";
import { failureReason, hasStatusAction } from "../processing-status-copy";
import { projectProcessing } from "../processing-state";
import { PROCESSING_STEPS, stepIndexForStage } from "../processing-steps";
import {
  saidSoFar,
  voicesOfCall,
  type Reading,
  type ReadingStep,
} from "./reading-land";
import { ReadingStage } from "./reading-stage";
import { StoryFrame } from "./story-frame";
import type { StoryActions } from "./call-story";
import styles from "./call-story.module.css";

/** Nothing runs: the voices lie still. */
const RESTS: Reading = { step: "rest", voices: null, said: [] };
const STEPS: readonly ReadingStep[] = ["listening", "finding", "writing"];
const LINE_MS = 4_200;

/** How a call without a report stands, read as the call's own page reads it:
 *  "waits": nothing runs until a person starts it. */
export function standingOf(
  progress: Progress,
): "going" | "waits" | "stopped" | "skipped" {
  if (progress.run_state === "failed")
    return progress.ai_skip ? "skipped" : "stopped";
  if (progress.terminal_state === "failed") return "stopped";
  // The server says that it is on it. "queued" it says of a call whose analysis
  // nobody accepted, too.
  if (progress.run_state && progress.run_state !== "queued") return "going";
  const { attention, current } = projectProcessing(progress, false);
  if (attention && !progress.run_state) return "stopped";
  return !progress.automatic_progression &&
    progress.local_state === "completed" &&
    !current
    ? "waits"
    : "going";
}

export function StoryWait({
  callId,
  sha,
  progress,
  name,
  reportHref,
  actions,
  onLeave,
  words: given,
  still,
}: {
  callId: string;
  sha?: string;
  progress: Progress;
  name: string | null;
  reportHref: string;
  actions: StoryActions;
  onLeave: () => void;
  /** The call's early words, when the caller has them (a check of the look). */
  words?: EarlyWords | null;
  still?: boolean;
}) {
  const standing = standingOf(progress);
  const going = standing === "going";
  const skip = standing === "skipped" ? (progress.ai_skip ?? null) : null;
  const read = useEarlyWords(given === undefined ? callId : null, {
    enabled: going,
    stage: progress.current_stage,
    sha,
  });
  const words = given === undefined ? read : given;
  const { line, seen } = useLine(words?.lines.length ?? 0);
  const voices = useMemo(() => voicesOfCall(words), [words]);
  const index = stepIndexForStage(progress.current_stage ?? null) ?? 0;
  // Nothing runs until there is budget again, or until its turn comes.
  const held = progress.failure_code === "budget_cap_reached";
  const waiting = progress.run_state === "queued";
  const step: ReadingStep = held || waiting ? "rest" : STEPS[index];
  const reading = useMemo<Reading>(
    () => ({ step, voices, said: saidSoFar(words, line, seen) }),
    [step, voices, words, line, seen],
  );
  const spoken = words?.lines[line]?.text ?? null;

  if (!going) {
    const said = skip
      ? SKIPPED[skip.reason]
      : standing === "waits"
        ? NOT_STARTED
        : null;
    return (
      <StoryNote
        title={said?.title ?? "This call has no report yet"}
        words={
          said?.words ??
          `${failureReason(progress) ?? "The analysis stopped."} The recording is safe.${
            hasStatusAction(progress)
              ? " You can start it again on the call's page."
              : ""
          }`
        }
        name={name}
        reportHref={reportHref}
        open={
          hasStatusAction(progress)
            ? skip
              ? "Get full report"
              : "Open the call"
            : "Open the call"
        }
        actions={actions}
        onLeave={onLeave}
        still={still}
      />
    );
  }
  const now = PROCESSING_STEPS[index];
  const eta = progress.report?.etaSeconds ?? null;
  return (
    <StoryFrame
      picture={
        <ReadingStage
          reading={reading}
          label={
            words
              ? "Who speaks when in this call."
              : "The call, before its voices are heard."
          }
          still={still}
        />
      }
      name={name}
      full={{ href: reportHref, label: "Open the call" }}
      stepKey={waiting ? "queued" : now.id}
      onBack={onLeave}
      foot={
        <p className={styles.plain}>You can leave. It goes on by itself.</p>
      }
    >
      <p className={styles.over} role="status">
        {held
          ? "On hold"
          : eta === null
            ? "Usually 2 to 3 minutes"
            : readyInWords(eta)}
      </p>
      <h1 className={styles.title} data-size="middle">
        {held
          ? "Waiting for AI budget"
          : waiting
            ? "Next in line"
            : now.headline}
      </h1>
      <div className={styles.said}>
        {spoken ? (
          <q
            key={line}
            lang={/[\u0900-\u097f]/.test(spoken) ? "hi" : undefined}
          >
            {spoken}
          </q>
        ) : (
          <p className={styles.plain}>
            {held
              ? "The recording is safe. It starts when the budget is topped up."
              : waiting
                ? "The recording is safe. It starts in a moment."
                : progress.run_state === "retrying"
                  ? "The analysis is running again."
                  : now.description}
          </p>
        )}
      </div>
    </StoryFrame>
  );
}

const NOT_STARTED = {
  title: "Not started yet",
  words:
    "The recording is safe. If it does not start by itself, start it on the call's page.",
};
const SKIPPED: Record<
  "level" | "short_call" | "no_conversation",
  { title: string; words: string }
> = {
  short_call: {
    title: "A short call",
    words: "Too little was said to coach. The recording is saved.",
  },
  no_conversation: {
    title: "Nobody talked",
    words: "There is no conversation on this recording.",
  },
  level: {
    title: "Saved, not analysed",
    words:
      "AI is off for these calls, so there is no report. The recording is saved.",
  },
};

/** Which of the call's lines stands now, in call order, and how many have. */
function useLine(count: number) {
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    if (count < 2) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) setTurn((now) => now + 1);
    }, LINE_MS);
    return () => window.clearInterval(timer);
  }, [count]);
  return { line: count ? turn % count : 0, seen: Math.min(turn + 1, count) };
}

/** One plain screen: what is so, and the way on. */
export function StoryNote({
  title,
  words,
  name = null,
  reportHref,
  open = "Open the call",
  actions = {},
  onAgain,
  onLeave,
  still,
}: {
  title: string;
  words: string;
  name?: string | null;
  reportHref: string;
  open?: string;
  actions?: StoryActions;
  onAgain?: () => void;
  onLeave: () => void;
  still?: boolean;
}) {
  return (
    <StoryFrame
      picture={
        <ReadingStage
          reading={RESTS}
          label="Two still lines: this call has no voices to show."
          still={still}
        />
      }
      name={name}
      full={{ href: reportHref, label: "Open the call" }}
      stepKey="note"
      onBack={onLeave}
      foot={
        <>
          {onAgain ? (
            <button
              type="button"
              className={styles.main}
              data-sx-feature="call_story_again"
              onClick={onAgain}
            >
              <RotateCw size={20} aria-hidden="true" />
              Try again
            </button>
          ) : (
            <Link
              href={reportHref}
              className={styles.main}
              data-sx-feature="call_story_full_report"
            >
              {open}
              <ArrowRight size={20} aria-hidden="true" />
            </Link>
          )}
          {actions.whatsapp ? (
            <a
              href={actions.whatsapp}
              target="_blank"
              rel="noreferrer"
              className={styles.round}
              data-brand="whatsapp"
              aria-label="WhatsApp"
              data-sx-feature="call_story_whatsapp"
            >
              <WhatsAppGlyph size={24} />
            </a>
          ) : null}
          {actions.call ? (
            <Link
              {...actions.call}
              className={styles.round}
              aria-label="Call"
              data-sx-feature="call_story_call"
            >
              <Phone size={22} aria-hidden="true" />
            </Link>
          ) : null}
        </>
      }
    >
      <h1 className={styles.title}>{title}</h1>
      <p className={styles.plain}>{words}</p>
    </StoryFrame>
  );
}
