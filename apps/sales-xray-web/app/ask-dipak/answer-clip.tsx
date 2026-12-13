"use client";

/**
 * The video under an answer (owner, 12 Dec 2026: "chat must not be bare ...
 * videos auto-suggested where needed, right below, autoplay and can be
 * paused"). The answer's own lesson clip (answer-clips.ts) plays in place:
 *
 * - It starts by itself, muted, once the newest answer's card is on screen
 *   (browsers only start sound after a tap); "Tap for sound" turns it on.
 *   Never by itself when the phone asks for reduced motion or saving data,
 *   for an older answer, or after the seller paused it.
 * - Play and pause, a bar that scrubs the clip only, and Replay at its end.
 * - Its transcript piece under it, the line being said marked; a tap on a
 *   line plays from there, as in a call recording.
 * - The review player can also browse other points and the full lesson.
 */
import { Pause, Play, RotateCcw, Volume2, VolumeX } from "lucide-react";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";

import {
  inside,
  NOT_REVIEWED_BY_DIPAK,
  pickAnswerClip,
  type AnswerClipPick,
  type LessonClip,
} from "./answer-clips";
import type { ChatMessage } from "./chat-state";
import { clock } from "./lesson-video";
import { useLessonVideos } from "./lesson-videos";
import css from "./answer-clip.module.css";

export const CLIP_COPY = {
  label: "Dipak explains",
  real: "Dipak’s own recording",
  ai: "AI video",
  cloned: "Dipak’s cloned voice",
  picked: "Clip matched automatically",
  sound: "Tap for sound",
  mute: "Mute",
  unmute: "Sound on",
  play: "Play the clip",
  pause: "Pause the clip",
  replay: "Replay",
  full: "Watch full lesson",
  whole: "Full lesson",
  back: "Back to the clip",
  more: "More from this lesson",
  seek: "Where in the clip",
  transcript: "What Dipak says",
} as const;

/** The answer's clip, when the server allows a video for its lesson. */
export function AnswerVideo({
  message,
  active,
}: {
  message: ChatMessage;
  active: boolean;
}) {
  const videos = useLessonVideos();
  const pick = useMemo(
    () => pickAnswerClip(message, videos),
    [message, videos],
  );
  if (!pick) return null;
  return (
    <AnswerClip
      key={`${pick.lesson}:${pick.clip.id}:${pick.segment?.start}:${pick.segment?.end}`}
      pick={pick}
      autoplay={active}
    />
  );
}

/** A frozen moment, for frames by link: never plays by itself. */
export type ClipStill = Readonly<{
  time: number;
  playing?: boolean;
  muted?: boolean;
  full?: boolean;
  ended?: boolean;
  clip?: string;
}>;

const whole = (seconds: number) => clock(Math.max(0, Math.floor(seconds)));

// Reduced motion or data saver: never start by itself. Read before the first
// render, so nothing starts in the moment before the answer is known.
const asksQuiet = () =>
  typeof window === "undefined" ||
  Boolean(
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ||
      (navigator as Navigator & { connection?: { saveData?: boolean } })
        .connection?.saveData,
  );

function useMayAutoplay(want: boolean): boolean {
  const [quiet, setQuiet] = useState(asksQuiet);
  useEffect(() => {
    const media = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const update = () => setQuiet(asksQuiet());
    update();
    media?.addEventListener?.("change", update);
    return () => media?.removeEventListener?.("change", update);
  }, []);
  return want && !quiet;
}

function start(video: HTMLVideoElement) {
  try {
    const started = video.play();
    if (started && typeof started.catch === "function")
      started.catch(() => undefined);
  } catch {
    // A browser without media playback keeps the poster and the play button.
  }
}

export function AnswerClip({
  pick,
  autoplay,
  still,
}: {
  pick: AnswerClipPick;
  autoplay: boolean;
  still?: ClipStill;
}) {
  const { video: file } = pick;
  const clips = file.clips ?? [pick.clip];
  const [clip, setClip] = useState<LessonClip>(
    () => clips.find((c) => c.id === still?.clip) ?? pick.clip,
  );
  const [full, setFull] = useState(still?.full ?? false);
  const [playing, setPlaying] = useState(still?.playing ?? false);
  const [muted, setMuted] = useState(still?.muted ?? true);
  const [time, setTime] = useState(
    still?.time ?? pick.segment?.start ?? pick.clip.start,
  );
  const [ended, setEnded] = useState(still?.ended ?? false);
  const player = useRef<HTMLVideoElement | null>(null);
  const card = useRef<HTMLElement | null>(null);
  const box = useRef<HTMLOListElement | null>(null);
  const held = useRef(false);
  const placed = useRef(false);
  const playOnLoad = useRef(false);
  const may = useMayAutoplay(autoplay && !still);
  const cut = !full && clip.src;
  const mediaSrc = cut || file.src;
  const offset = cut ? clip.start : 0;
  const range = pick.segment ?? (full ? { start: 0, end: file.seconds } : clip);
  const excerpt =
    pick.segment && `#t=${range.start - offset},${range.end - offset}`;
  const lines = full
    ? (file.transcript ?? [])
    : pick.segment
      ? pick.lines
      : inside(file.transcript ?? [], clip);
  const said = lines.findIndex(
    (line, i) =>
      time >= line.start - 0.05 &&
      time < (lines[i + 1]?.start ?? Math.max(line.end, range.end)),
  );

  useEffect(() => {
    if (player.current) player.current.muted = muted;
  }, [mediaSrc, muted]);

  // Start muted when the newest answer's card is mostly on screen; pause
  // when it scrolls away or a newer answer arrives.
  useEffect(() => {
    const video = player.current;
    const element = card.current;
    if (!video || !element) return;
    if (!may) {
      if (!still) video.pause();
      return;
    }
    const go = () => {
      if (held.current || video.currentTime + offset >= range.end - 0.1) return;
      video.muted = true;
      setMuted(true);
      start(video);
    };
    if (typeof IntersectionObserver === "undefined") {
      go();
      return;
    }
    const watch = new IntersectionObserver(
      ([entry]) => {
        if (!entry) return;
        if (entry.intersectionRatio >= 0.6) go();
        else if (entry.intersectionRatio < 0.25) video.pause();
      },
      { threshold: [0, 0.25, 0.6, 1] },
    );
    watch.observe(element);
    return () => watch.disconnect();
    // Keep the observer attached while seeking within the same media file.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [may, still, mediaSrc]);

  // Keep the line being said in view inside the transcript, not the page.
  useEffect(() => {
    const list = box.current;
    const line = list?.children[said] as HTMLElement | undefined;
    if (!list || !line || list.scrollHeight <= list.clientHeight) return;
    const top = line.offsetTop - list.offsetTop;
    if (
      top < list.scrollTop ||
      top + line.offsetHeight > list.scrollTop + list.clientHeight
    ) {
      // The first placement is instant (a frame by link is held there).
      const behavior = placed.current ? "smooth" : "auto";
      placed.current = true;
      if (list.scrollTo) list.scrollTo({ top: Math.max(0, top - 2), behavior });
      else list.scrollTop = Math.max(0, top - 2);
    }
  }, [said]);

  const seek = (to: number, play: boolean) => {
    const video = player.current;
    setTime(to);
    setEnded(false);
    if (!video) return;
    video.currentTime = to - offset;
    if (play) {
      held.current = false;
      start(video);
    }
  };

  const toggle = () => {
    const video = player.current;
    if (!video) return;
    if (playing) {
      held.current = true;
      video.pause();
    } else if (ended || video.currentTime + offset >= range.end - 0.1) {
      seek(range.start, true);
    } else {
      held.current = false;
      start(video);
    }
  };

  const sound = () => {
    const video = player.current;
    const next = !muted;
    setMuted(next);
    if (!video) return;
    video.muted = next;
    if (!next && video.paused) {
      if (ended || video.currentTime + offset >= range.end - 0.1)
        seek(range.start, true);
      else {
        held.current = false;
        start(video);
      }
    }
  };

  const span = Math.max(1, range.end - range.start);
  const done = Math.min(1, Math.max(0, (time - range.start) / span));
  const others = clips.filter((c) => c.id !== clip.id);
  const provenance =
    clip.video_source === "ai_character" || file.recorded === "ai"
      ? CLIP_COPY.ai
      : clip.voice === "clone"
        ? CLIP_COPY.cloned
        : clip.video_source === "recorded" || file.recorded === "dipak"
          ? CLIP_COPY.real
          : null;

  return (
    <section
      ref={card}
      className={css.clip}
      aria-label={`${CLIP_COPY.label}: ${clip.title}`}
      data-answer-clip={`${pick.lesson}:${clip.id}`}
      data-playing={playing || undefined}
      data-full={full || undefined}
    >
      <header className={css.head}>
        <span className={css.kicker}>
          {full
            ? `${CLIP_COPY.whole} · ${whole(file.seconds)}`
            : CLIP_COPY.label}
        </span>
        <strong className={css.title}>
          {full ? (file.title ?? clip.title) : clip.title}
        </strong>
      </header>
      <div className={css.stage}>
        <video
          key={mediaSrc}
          ref={player}
          className={css.media}
          src={
            mediaSrc &&
            `${mediaSrc}${excerpt || (cut ? "" : `#t=${still?.time ?? pick.clip.start}`)}`
          }
          poster={clip.poster ?? file.poster}
          playsInline
          muted
          preload={still ? "auto" : "metadata"}
          controlsList="nodownload"
          disablePictureInPicture
          aria-label={clip.title}
          onLoadedMetadata={(event) => {
            const video = event.currentTarget;
            const at = Math.max(0, (still?.time ?? range.start) - offset);
            if (Math.abs(video.currentTime - at) > 0.3) video.currentTime = at;
            if (playOnLoad.current) {
              playOnLoad.current = false;
              start(video);
            }
          }}
          onTimeUpdate={(event) => {
            const video = event.currentTarget;
            if (still) return;
            const current = video.currentTime + offset;
            setTime(current);
            if (!full && current >= range.end) {
              video.pause();
              setEnded(true);
            }
          }}
          onPlay={() => {
            setPlaying(true);
            setEnded(false);
          }}
          onPause={() => setPlaying(false)}
          onEnded={() => setEnded(true)}
        />
        <button
          type="button"
          className={css.tap}
          aria-label={
            playing
              ? CLIP_COPY.pause
              : ended
                ? CLIP_COPY.replay
                : CLIP_COPY.play
          }
          onClick={toggle}
        >
          {!playing && (
            <span className={css.big} aria-hidden="true">
              {ended ? (
                <RotateCcw size={24} strokeWidth={2.2} />
              ) : (
                <Play size={26} strokeWidth={2.2} />
              )}
            </span>
          )}
        </button>
        <button
          type="button"
          className={css.sound}
          data-muted={muted || undefined}
          aria-label={muted ? CLIP_COPY.unmute : CLIP_COPY.mute}
          onClick={sound}
        >
          {muted ? (
            <>
              <VolumeX size={16} aria-hidden="true" />
              {playing && <span>{CLIP_COPY.sound}</span>}
            </>
          ) : (
            <Volume2 size={16} aria-hidden="true" />
          )}
        </button>
        <div className={css.bar}>
          <button
            type="button"
            className={css.small}
            aria-label={
              playing
                ? CLIP_COPY.pause
                : ended
                  ? CLIP_COPY.replay
                  : CLIP_COPY.play
            }
            onClick={toggle}
          >
            {playing ? (
              <Pause size={16} aria-hidden="true" />
            ) : ended ? (
              <RotateCcw size={16} aria-hidden="true" />
            ) : (
              <Play size={16} aria-hidden="true" />
            )}
          </button>
          <input
            className={css.seek}
            type="range"
            min={range.start}
            max={range.end}
            step={0.1}
            value={Math.min(range.end, Math.max(range.start, time))}
            aria-label={CLIP_COPY.seek}
            aria-valuetext={`${whole(time - range.start)} of ${whole(span)}`}
            style={{ "--done": `${done * 100}%` } as CSSProperties}
            onChange={(event) => seek(Number(event.target.value), playing)}
          />
          <span className={css.time}>
            {whole(time - range.start)} / {whole(span)}
          </span>
        </div>
      </div>
      {lines.length > 0 && (
        <ol
          ref={box}
          className={css.lines}
          aria-label={CLIP_COPY.transcript}
          lang="hi"
          data-long={lines.length > 4 || undefined}
        >
          {lines.map((line, i) => (
            <li key={`${line.start}`}>
              <button
                type="button"
                data-said={i === said || undefined}
                aria-current={i === said || undefined}
                onClick={() => seek(Math.max(range.start, line.start), true)}
              >
                <span className={css.at}>{whole(line.start)}</span>
                <span>{line.text}</span>
              </button>
            </li>
          ))}
        </ol>
      )}
      {!pick.segment && (file.src || others.length > 0) && (
        <div className={css.more} aria-label={CLIP_COPY.more}>
          {file.src && (
            <button
              type="button"
              className={css.chip}
              data-strong=""
              onClick={() => {
                if (full) {
                  setFull(false);
                  const back =
                    time < clip.start || time >= clip.end ? clip.start : time;
                  seek(back, playing);
                } else {
                  setFull(true);
                  const from = ended ? clip.end : time;
                  seek(from, true);
                }
              }}
            >
              {full
                ? CLIP_COPY.back
                : `${CLIP_COPY.full} · ${whole(file.seconds)}`}
            </button>
          )}
          {!full &&
            others.map((other) => (
              <button
                key={other.id}
                type="button"
                className={css.chip}
                onClick={() => {
                  setClip(other);
                  if (other.src || cut) {
                    held.current = false;
                    playOnLoad.current = true;
                    setTime(other.start);
                    setEnded(false);
                    setPlaying(false);
                  } else {
                    seek(other.start, true);
                  }
                }}
              >
                {other.title}
              </button>
            ))}
        </div>
      )}
      <p className={css.note}>
        {provenance && `${provenance} · `}
        {CLIP_COPY.picked}
        {clip.not_reviewed_by_dipak && ` · ${NOT_REVIEWED_BY_DIPAK}`}
      </p>
    </section>
  );
}
