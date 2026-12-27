"use client";

/** One lesson, for one person, with a day: which one, then by when. */
import { Check, Search } from "lucide-react";
import { useDeferredValue, useRef, useState } from "react";

import { haptic } from "../../ui/haptics";
import flow from "../../welcome/company/company-flow.module.css";
import {
  questionById,
  questionLabel,
  REAL_SITUATIONS,
  searchQuestions,
  type Question,
} from "../library";
import {
  giveLesson,
  readPersonTraining,
  readTeamTraining,
  type Given,
} from "./client";
import styles from "./practice.module.css";
import { Ring } from "./ring";
import { daysToGive, dayTile, dayWords, firstName } from "./say";
import { Failed, Main, Row, Stage, useRead, Waiting, wordsOf } from "./stage";
import { FaceRing, personKey, teamKey } from "./team";

const SHOWN = 6;

/** What to offer before anybody types: what the team missed, then three that
 *  every seller meets. */
export function offered(
  missed: string | undefined,
  waiting: readonly string[],
): Question[] {
  return [...new Set([...(missed ? [missed] : []), ...REAL_SITUATIONS])]
    .filter((code) => !waiting.includes(code))
    .map(questionById)
    .filter((question): question is Question => question !== null);
}

export function Give({
  who,
  id,
  back,
}: {
  who: string;
  id: string;
  back: () => void;
}) {
  const person = useRead(personKey(who, id), () => readPersonTraining(id));
  const team = useRead(teamKey(who), readTeamTraining).data;
  const [typed, setTyped] = useState("");
  const words = useDeferredValue(typed.trim());
  const [lesson, setLesson] = useState<Question | null>(null);
  const [days] = useState(() => daysToGive(6));
  const [day, setDay] = useState(days[1]);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [given, setGiven] = useState<Given | null>(null);
  /** One gift, however often it is sent on a weak connection. */
  const command = useRef<{ of: string; id: string } | null>(null);
  const { data, problem } = person;
  if (!data)
    return problem ? (
      <Failed
        words={problem.message}
        onBack={back}
        onRetry={
          problem.status === 403 || problem.status === 404
            ? null
            : () => person.again()
        }
      />
    ) : (
      <Waiting onBack={back} />
    );
  const name = firstName(data.name);
  const waiting = data.given.filter((one) => one.state === "open");
  if (!data.can_give)
    return (
      <Failed
        words="Only owners, admins and managers give a lesson"
        onBack={back}
        onRetry={null}
      />
    );
  if (given)
    return (
      <Stage
        screen="given"
        title={`${name} has it`}
        lead={`By ${dayWords(given.day)}: ${given.title}`}
        object={
          <Ring pieces={["good", "good", "good", "good", "good"]}>
            <Check size={64} strokeWidth={2.6} aria-hidden="true" />
          </Ring>
        }
        onBack={back}
      >
        <Main feature="practice_give_finished" onClick={back}>
          Done
        </Main>
      </Stage>
    );
  if (!lesson) {
    const found = words
      ? searchQuestions(words)
          .filter(
            (question) => !waiting.some((one) => one.lesson_id === question.id),
          )
          .slice(0, SHOWN)
      : offered(
          team?.missed_most?.lesson_id,
          waiting.map((one) => one.lesson_id),
        );
    return (
      <Stage
        screen="give-which"
        title={`Which lesson for ${name}?`}
        object={<FaceRing person={data} />}
        tight
        onBack={back}
      >
        <label className={flow.find}>
          <Search size={20} aria-hidden="true" />
          <input
            data-sx-feature="practice_give_search"
            type="search"
            value={typed}
            placeholder="Search 150 lessons"
            aria-label="Search the lessons"
            onChange={(event) => setTyped(event.target.value)}
          />
        </label>
        {found.length ? (
          <ul className={styles.rows}>
            {found.map((question) => (
              <Row
                key={question.id}
                feature="practice_give_pick_lesson"
                name={questionLabel(question)}
                note={
                  question.id === team?.missed_most?.lesson_id && !words
                    ? "Missed most this week"
                    : question.title === questionLabel(question)
                      ? null
                      : question.title
                }
                onClick={() => {
                  haptic("tap");
                  setLesson(question);
                }}
              />
            ))}
          </ul>
        ) : (
          <p className={styles.small}>No lesson with these words</p>
        )}
      </Stage>
    );
  }
  const send = async () => {
    if (busy) return;
    setBusy(true);
    setRefusal(null);
    const of = `${lesson.id}:${day}`;
    if (command.current?.of !== of)
      command.current = { of, id: crypto.randomUUID() };
    try {
      const done = await giveLesson({
        person_id: id,
        lesson_id: lesson.id,
        day,
        command_id: command.current.id,
      });
      haptic("success");
      person.set({ ...data, given: [done, ...data.given] });
      setGiven(done);
    } catch (error) {
      setRefusal(wordsOf(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Stage
      screen="give-when"
      title={`By when should ${name} read it?`}
      lead={questionLabel(lesson)}
      object={<FaceRing person={data} />}
      onBack={() => {
        setRefusal(null);
        setLesson(null);
      }}
      problem={refusal}
    >
      <div className={styles.days} role="group" aria-label="The day">
        {days.map((one, at) => {
          const tile = dayTile(one, days[at - 1]);
          return (
            <button
              data-sx-feature="practice_give_pick_day"
              key={one}
              type="button"
              aria-pressed={one === day}
              aria-label={dayWords(one)}
              onClick={() => {
                haptic("tap");
                setDay(one);
              }}
            >
              <span>{tile.name}</span>
              <strong>{tile.number}</strong>
            </button>
          );
        })}
      </div>
      <Main
        feature="practice_give_send"
        disabled={busy}
        onClick={() => void send()}
      >
        Give it to {name}
      </Main>
      <p className={styles.small}>
        {name} gets a line in the bell and a task for that day.
      </p>
    </Stage>
  );
}
