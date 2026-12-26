"use client";

/**
 * Whether a pinned skill was heard in real calls: read from the reports that
 * are there already, beside the seller's own word. A report listens to a part
 * of a call, so "not heard yet" is all that is ever said.
 */
import { ChevronRight, Play, Square } from "lucide-react";
import Link from "next/link";
import { useCallback, useRef, useState } from "react";

import { go } from "../nav";
import { readHeard, type HeardLesson, type Moment } from "./client";
import styles from "./practice.module.css";
import { clock, dayWords, times } from "./say";
import { Failed, Main, Stage, useRead, Waiting } from "./stage";
import { Wave } from "./wave";

/** What the reports say about one skill, in a few words. */
export function heardWords(lesson: HeardLesson): string {
  switch (lesson.state) {
    case "heard":
      return `Heard in ${times(lesson.calls_heard, "call")}`;
    case "not_heard":
      return "Not heard yet";
    case "no_moment":
      return "It hasn’t come up yet";
    case "no_calls":
      return "No calls to read yet";
    case "cannot_hear":
      return "A report can’t hear this one";
  }
}

/** The person's own word after their calls; null when they said nothing. */
export function ownWords(
  own: HeardLesson["own"],
  who: string | null,
): string | null {
  const said = who ?? "You";
  if (own.yes) return `${said} said yes after ${times(own.yes, "call")}`;
  if (own.partly)
    return `${said} said partly after ${times(own.partly, "call")}`;
  if (own.not_yet) return `${said} said not yet`;
  return null;
}

const MOST = 3;
/** A moment of one word is still long enough to know the voice. */
const SHORTEST = 5000;
const momentKey = (moment: Moment) =>
  `${moment.submission_id}:${moment.start_ms}`;

/** One moment of a call, played where it is told: one at a time, on a tap. */
function useSound() {
  const player = useRef<HTMLAudioElement | null>(null);
  const until = useRef(0);
  const [playing, setPlaying] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  // Leaving the screen stops the call.
  const hold = useCallback((audio: HTMLAudioElement | null) => {
    player.current = audio;
    return () => {
      audio?.pause();
      player.current = null;
    };
  }, []);
  const stop = () => {
    player.current?.pause();
    setPlaying(null);
  };
  const fail = (key: string | null) => {
    stop();
    setFailed(key);
  };
  const toggle = (moment: Moment) => {
    const audio = player.current;
    const key = momentKey(moment);
    if (!audio || moment.start_ms === null) return;
    if (playing === key) return stop();
    const from = moment.start_ms / 1000;
    until.current =
      Math.max(moment.end_ms ?? 0, moment.start_ms + SHORTEST) / 1000;
    setFailed(null);
    setPlaying(key);
    audio.src = `/v1/conversation/acquisition/submissions/${encodeURIComponent(moment.submission_id)}/source#t=${from}`;
    audio.currentTime = from;
    void audio.play().catch((error: unknown) => {
      // Stopped again, or another moment chosen, before it began.
      if (error instanceof DOMException && error.name === "AbortError") return;
      fail(key);
    });
  };
  return {
    playing,
    failed,
    toggle,
    audio: (
      <audio
        ref={hold}
        preload="none"
        onTimeUpdate={(event) => {
          if (event.currentTarget.currentTime >= until.current) stop();
        }}
        onEnded={stop}
      />
    ),
  };
}
type Sound = ReturnType<typeof useSound>;

function Lesson({
  lesson,
  name,
  sound,
}: {
  lesson: HeardLesson;
  name: string | null;
  sound: Sound;
}) {
  const own = ownWords(lesson.own, name);
  const moments = lesson.moments
    .filter((moment) => moment.heard)
    .slice(0, MOST);
  return (
    <li className={styles.lesson} data-state={lesson.state}>
      <button
        data-sx-feature="practice_heard_lesson"
        type="button"
        onClick={() => go({ kind: "lesson", id: lesson.question_id })}
      >
        <strong>{lesson.title}</strong>
        <ChevronRight size={18} aria-hidden="true" />
      </button>
      <p>
        <b>{heardWords(lesson)}</b>
        {own ? <span>{own}</span> : null}
      </p>
      {moments.length ? (
        <ul>
          {moments.map((moment) => {
            const key = momentKey(moment);
            const on = sound.playing === key;
            return (
              <li key={key}>
                {moment.start_ms === null ? null : (
                  <button
                    data-sx-feature="practice_heard_play"
                    type="button"
                    className={styles.play}
                    data-on={on || undefined}
                    aria-label={
                      on
                        ? "Stop"
                        : `Hear ${moment.call} at ${clock(moment.start_ms)}`
                    }
                    onClick={() => sound.toggle(moment)}
                  >
                    {on ? (
                      <Square size={12} fill="currentColor" aria-hidden />
                    ) : (
                      <Play size={14} fill="currentColor" aria-hidden />
                    )}
                    {clock(moment.start_ms)}
                  </button>
                )}
                <Link
                  data-sx-feature="practice_heard_call_open"
                  href={`/analysis/calls/${encodeURIComponent(moment.submission_id)}`}
                >
                  <span>
                    {moment.call}, <b>{dayWords(moment.at)}</b>
                  </span>
                  {sound.failed === key ? (
                    <span role="status">
                      The sound didn’t open. Open the call instead.
                    </span>
                  ) : moment.quote ? (
                    <q lang="hi">{moment.quote}</q>
                  ) : null}
                </Link>
              </li>
            );
          })}
        </ul>
      ) : null}
      {lesson.part && lesson.state !== "cannot_hear" ? (
        <small>The report listens for {lesson.part}.</small>
      ) : null}
    </li>
  );
}

export function HeardCalls({
  who,
  person = null,
  name = null,
  back,
}: {
  who: string;
  /** A teammate, for an owner or an admin. */
  person?: string | null;
  name?: string | null;
  back: () => void;
}) {
  const { data, problem, again } = useRead(`${who}:heard:${person ?? ""}`, () =>
    readHeard(person ?? undefined),
  );
  const sound = useSound();
  if (!data)
    return problem ? (
      <Failed
        words={problem.message}
        onBack={back}
        onRetry={
          problem.status === 403 || problem.status === 404
            ? null
            : () => again()
        }
      />
    ) : (
      <Waiting onBack={back} />
    );
  const object = <Wave mood="heard" loud={sound.playing !== null} />;
  if (!data.lessons.length)
    return (
      <Stage
        screen="heard-none"
        title={person ? "No pinned skills yet" : "Pin a skill first"}
        lead={
          person
            ? "A lesson you give shows here once they pin it."
            : "Then your finished call reports show if it is heard."
        }
        object={object}
        onBack={back}
      >
        <Main
          feature="practice_heard_find_lesson"
          onClick={person ? back : () => go({ kind: "topics" })}
        >
          {person ? "Go back" : "Find a skill"}
        </Main>
      </Stage>
    );
  const heard = data.lessons.filter((one) => one.state === "heard").length;
  // Only what a report can hear is counted.
  const able = data.lessons.filter((one) => one.state !== "cannot_hear").length;
  return (
    <Stage
      screen="heard"
      title={
        !able
          ? "A report can’t hear these"
          : !data.calls_read
            ? "No calls to read yet"
            : heard
              ? `${heard} of ${able} heard in real calls`
              : "Not heard yet"
      }
      lead={
        !able
          ? person
            ? "Their own word after a call counts here."
            : "Your own word after a call counts here."
          : data.calls_read
            ? `${times(data.calls_read, "finished report")}, last ${data.days} days`
            : `Finished reports of the last ${data.days} days count.`
      }
      object={object}
      onBack={back}
    >
      <ul className={styles.lessons}>
        {data.lessons.map((lesson) => (
          <Lesson
            key={lesson.question_id}
            lesson={lesson}
            name={name}
            sound={sound}
          />
        ))}
      </ul>
      {sound.audio}
    </Stage>
  );
}
