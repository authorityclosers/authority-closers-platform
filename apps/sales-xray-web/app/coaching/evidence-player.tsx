"use client";

import { RefreshCw } from "lucide-react";
import Link from "next/link";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";

import { ClipPlayIcon, ClipPlayState } from "../source-waveform";
import { kitStyles } from "../ui/kit";
import reportStyles from "../report-kit.module.css";
import type { Evidence } from "./coaching-client";
import { callDate, timeLabel } from "./coaching-format";
import { MOMENT, THEIR, WHY } from "./coaching-copy";
import { useCallHref, useTheirCoaching } from "./coaching-voice";
import styles from "./coaching.module.css";

export { timeLabel } from "./coaching-format";

/** "15 s" or "1 min 5 s": how long the cut from the call is. */
export function clipLength(ms: number) {
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  const rest = seconds % 60;
  return rest
    ? `${Math.floor(seconds / 60)} min ${rest} s`
    : `${seconds / 60} min`;
}

/** Plays a moment in the Report's own player, where the call is already open. */
export type PlayInReport = (evidence: Evidence, title: string) => void;

/** The Report's "With context": the moment with the lines around it. */
export type ContextPlay = {
  range: { start_ms: number; end_ms: number };
  play: () => void;
};

function ContextButton({ context }: { context: ContextPlay }) {
  return (
    <ClipPlayState
      startMs={context.range.start_ms}
      endMs={context.range.end_ms}
    >
      {(playing) => (
        <button
          data-sx-feature="coaching_evidence_player_play"
          type="button"
          className={styles.withContext}
          aria-pressed={playing}
          aria-label={`${playing ? MOMENT.pauseContext : MOMENT.playContext}, ${timeLabel(context.range.start_ms)}–${timeLabel(context.range.end_ms)}`}
          onClick={context.play}
        >
          {playing ? MOMENT.pause : MOMENT.withContext}
        </button>
      )}
    </ClipPlayState>
  );
}

/** The play pill when the Report's player plays the moment. */
function ReportPlay({
  evidence,
  span,
  onPlay,
}: {
  evidence: Evidence;
  span: string;
  onPlay: PlayInReport;
}) {
  return (
    <ClipPlayState startMs={evidence.start_ms} endMs={evidence.end_ms}>
      {(playing) => (
        <button
          data-sx-feature="coaching_evidence_player_play"
          type="button"
          className={styles.time}
          data-state={playing ? "playing" : "idle"}
          aria-pressed={playing}
          aria-label={playing ? MOMENT.pauseMoment(span) : MOMENT.play(span)}
          onClick={() => onPlay(evidence, "Coaching for this call")}
        >
          <ClipPlayIcon playing={playing} size={9} />
          {timeLabel(evidence.start_ms)}
        </button>
      )}
    </ClipPlayState>
  );
}

/** One playable moment from the learner's own call, as a compact row. */
export function EvidencePlayer({
  evidence,
  showCall = true,
  extra = false,
  fictional = false,
  onPlay,
  context,
}: {
  evidence: Evidence;
  /** Off when every moment on the page belongs to the same call. */
  showCall?: boolean;
  /** A fictional AC Sandbox call: text with estimated timing, no audio. */
  fictional?: boolean;
  /** Folded on one-column screens until the learner asks for all moments. */
  extra?: boolean;
  /** Inside a Report: play in its player instead of a separate audio. */
  onPlay?: PlayInReport;
  /** Inside a Report: also play the moment with the lines around it. */
  context?: ContextPlay | null;
}) {
  const identity = useId();
  const callHref = useCallHref();
  const row = useRef<HTMLLIElement>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const [state, setState] = useState<"idle" | "loading" | "playing" | "failed">(
    "idle",
  );
  const [attempt, setAttempt] = useState(0);
  const [quoteOpen, setQuoteOpen] = useState(false);
  const longQuote = evidence.quote.length > 150;
  const quoteId = `${identity}-quote`;
  // Where playback is inside this clip of the call, 0–1.
  const [progress, setProgress] = useState(0);
  const active = useRef(false);
  const playRequest = useRef(0);
  const source = `/v1/conversation/acquisition/submissions/${evidence.submission_id}/source`;
  const span = `${timeLabel(evidence.start_ms)}–${timeLabel(evidence.end_ms)}`;
  const length = Math.max(1, evidence.end_ms - evidence.start_ms);
  const stopCurrent = useCallback(() => {
    active.current = false;
    audio.current?.pause();
  }, []);
  useLayoutEffect(() => {
    // Pause before React detaches the on-demand audio ref. Passive cleanup
    // only cleared the flag, leaving a removed player's playback running.
    return stopCurrent;
  }, [stopCurrent]);
  useEffect(() => {
    const stopOther = (event: Event) => {
      if ((event as CustomEvent<string>).detail === identity) return;
      active.current = false;
      audio.current?.pause();
      setState("idle");
    };
    const stopFolded = (event: Event) => {
      if (
        (event as CustomEvent<string>).detail === row.current?.parentElement?.id
      ) {
        stopOther(event);
      }
    };
    window.addEventListener("sx-coaching-play", stopOther);
    window.addEventListener("sx-coaching-fold", stopFolded);
    return () => {
      window.removeEventListener("sx-coaching-play", stopOther);
      window.removeEventListener("sx-coaching-fold", stopFolded);
    };
  }, [identity]);
  useEffect(() => {
    if (state !== "loading") return;
    // A source can stall before metadata or before play() resolves.
    const deadline = window.setTimeout(() => {
      active.current = false;
      audio.current?.pause();
      setState("failed");
    }, 15_000);
    return () => window.clearTimeout(deadline);
  }, [state, attempt]);
  const start = (player: HTMLAudioElement) => {
    const request = ++playRequest.current;
    const current = () =>
      active.current &&
      audio.current === player &&
      playRequest.current === request;
    player.currentTime = evidence.start_ms / 1000;
    setProgress(0);
    void player
      .play()
      .then(() => {
        if (current()) setState("playing");
        // A delayed start must not revive an abandoned player. Another
        // request can reuse this audio, so leave that newer replay alone.
        else if (!active.current || audio.current !== player) player.pause();
      })
      .catch(() => {
        if (current()) {
          active.current = false;
          player.pause();
          setState("failed");
        }
      });
  };
  const play = () => {
    if (state === "loading") return;
    if (state === "playing") {
      active.current = false;
      audio.current?.pause();
      setState("idle");
      return;
    }
    window.dispatchEvent(
      new CustomEvent("sx-coaching-play", { detail: identity }),
    );
    active.current = true;
    setState("loading");
    if (attempt === 0 || state === "failed") {
      setAttempt((value) => value + 1);
      return;
    }
    if (audio.current) start(audio.current);
  };
  return (
    <li ref={row} className={styles.moment} data-extra={extra ? "" : undefined}>
      {evidence.playable && onPlay ? (
        <ReportPlay evidence={evidence} span={span} onPlay={onPlay} />
      ) : evidence.playable ? (
        <button
          data-sx-feature="coaching_evidence_player_play"
          type="button"
          className={styles.time}
          onClick={play}
          aria-disabled={state === "loading" || undefined}
          data-state={state}
          style={
            state === "playing"
              ? ({
                  "--clip": `${Math.round(progress * 100)}%`,
                } as CSSProperties)
              : undefined
          }
          aria-label={
            state === "playing"
              ? MOMENT.pauseMoment(span)
              : state === "failed"
                ? MOMENT.retry(span)
                : MOMENT.play(span)
          }
        >
          {state === "failed" ? (
            <RefreshCw size={13} aria-hidden="true" />
          ) : (
            <ClipPlayIcon playing={state === "playing"} size={9} />
          )}
          {timeLabel(evidence.start_ms)}
        </button>
      ) : (
        <span className={styles.time} aria-label={MOMENT.at(span)}>
          {timeLabel(evidence.start_ms)}
        </span>
      )}
      <div className={styles.momentBody}>
        <blockquote
          id={quoteId}
          className={`${reportStyles.quote} ${styles.quote}`}
          data-folded={longQuote && !quoteOpen ? "" : undefined}
        >
          {evidence.quote}
        </blockquote>
        {longQuote ? (
          <button
            data-sx-feature="coaching_evidence_player_quote_open"
            type="button"
            className={`${kitStyles.button} ${styles.quoteToggle}`}
            aria-controls={quoteId}
            aria-expanded={quoteOpen}
            onClick={() => setQuoteOpen((open) => !open)}
          >
            {quoteOpen ? MOMENT.lessQuote : MOMENT.fullQuote}
          </button>
        ) : null}
        {evidence.observation.trim() !== evidence.quote.trim() ? (
          <p className={styles.momentNote}>{evidence.observation}</p>
        ) : null}
        <span className={styles.momentMeta}>
          {showCall ? (
            <>
              <Link
                data-sx-feature="coaching_evidence_player_call_label"
                href={callHref(evidence.submission_id)}
              >
                {evidence.call_label}
              </Link>
              <span>{callDate(evidence.created_at)}</span>
            </>
          ) : null}
          <span>
            {span}
            {evidence.playable ? ` · ${clipLength(length)} clip` : ""}
          </span>
          {state === "loading" ? <span>{MOMENT.loading}</span> : null}
          {context && onPlay ? <ContextButton context={context} /> : null}
          {!evidence.playable ? (
            <span>
              {fictional
                ? MOMENT.fictional
                : "We couldn’t match this to the audio. Read the quote."}
            </span>
          ) : null}
        </span>
        {state === "failed" ? (
          <p role="status" className={styles.status}>
            {MOMENT.failed}
          </p>
        ) : null}
      </div>
      {attempt > 0 && state !== "failed" ? (
        <audio
          key={attempt}
          ref={audio}
          src={source}
          preload="metadata"
          aria-label={MOMENT.audio(timeLabel(evidence.start_ms))}
          onLoadedMetadata={() => {
            if (audio.current && active.current) start(audio.current);
          }}
          onTimeUpdate={() => {
            if (!audio.current || !active.current) return;
            const at = audio.current.currentTime * 1000 - evidence.start_ms;
            setProgress(Math.min(1, Math.max(0, at / length)));
            if (audio.current.currentTime >= evidence.end_ms / 1000) {
              audio.current.pause();
              active.current = false;
              setState("idle");
            }
          }}
          onEnded={() => {
            // The recording can finish before this excerpt's saved end time.
            active.current = false;
            setState("idle");
          }}
          onError={() => {
            active.current = false;
            setState("failed");
          }}
        />
      ) : null}
    </li>
  );
}

/**
 * The moments behind a focus, every one inspectable (spec 5.5). Wide screens
 * open with two moments and one-column screens with one; the rest stay one
 * tap away (spec 9, 12.7).
 */
export function MomentList({
  evidence,
  showCall = true,
  label,
  heading,
  fictional = false,
  onPlay,
  contextFor,
}: {
  evidence: Evidence[];
  showCall?: boolean;
  label?: string;
  /** A visible label line above the list, with the moment count. */
  heading?: string;
  fictional?: boolean;
  onPlay?: PlayInReport;
  contextFor?: (evidence: Evidence) => ContextPlay | null;
}) {
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  const list = useRef<HTMLUListElement>(null);
  const they = useTheirCoaching();
  return (
    <>
      {heading ? (
        <p className={styles.listHead}>
          {heading}
          <span>
            {evidence.length} moment{evidence.length === 1 ? "" : "s"}
          </span>
        </p>
      ) : null}
      <ul
        ref={list}
        id={listId}
        className={styles.moments}
        tabIndex={-1}
        aria-label={label ?? (they ? THEIR.moments : WHY.moments)}
        data-expanded={expanded ? "" : undefined}
      >
        {evidence.map((moment, index) => (
          <EvidencePlayer
            key={`${moment.submission_id}:${moment.segment_id}:${moment.start_ms}`}
            evidence={moment}
            showCall={showCall}
            extra={index >= 1}
            fictional={fictional}
            onPlay={onPlay}
            context={contextFor?.(moment)}
          />
        ))}
      </ul>
      {evidence.length > 1 ? (
        <button
          data-sx-feature="coaching_evidence_player_expanded"
          type="button"
          className={`${kitStyles.button} ${styles.moreMoments}`}
          data-many={evidence.length > 2 ? "" : undefined}
          aria-expanded={expanded}
          aria-controls={listId}
          onClick={() => {
            setExpanded(!expanded);
            if (expanded) {
              // Pause only these moments; a lesson or another list stays as it is.
              window.dispatchEvent(
                new CustomEvent("sx-coaching-fold", { detail: listId }),
              );
              list.current?.focus({ preventScroll: true });
              list.current?.scrollIntoView({
                block: "start",
                behavior: "instant",
              });
            }
          }}
        >
          {expanded ? MOMENT.showFewer : MOMENT.showAll(evidence.length)}
        </button>
      ) : null}
    </>
  );
}
