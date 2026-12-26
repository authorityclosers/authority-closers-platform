"use client";

/** The team's training: who to help first, everybody else, and one person. */
import { AudioLines, BookOpen, MessagesSquare, Undo2 } from "lucide-react";
import { useState } from "react";

import { haptic } from "../../ui/haptics";
import { PersonAvatar } from "../../people/person-avatar";
import { go } from "../nav";
import {
  closeGiven,
  readPersonTraining,
  readTeamTraining,
  type PersonTraining,
  type TeamTraining,
  type Trainee,
} from "./client";
import { HeardCalls } from "./heard-calls";
import styles from "./practice.module.css";
import { piecesOf, Ring } from "./ring";
import { dayWords, firstName, times } from "./say";
import { Failed, Main, Row, Stage, useRead, Waiting, wordsOf } from "./stage";

const MEMBERS = "/settings/team";

export const teamKey = (who: string) => `${who}:team`;
export const personKey = (who: string, person: string) =>
  `${who}:person:${person}`;

const Face = ({ person, size }: { person: Trainee; size: number }) => (
  <PersonAvatar
    personId={person.person_id}
    name={person.name ?? "Teammate"}
    photoUrl={person.photo_url}
    size={size}
  />
);

/** A person inside this week's test. */
export const FaceRing = ({ person }: { person: Trainee }) => (
  <Ring pieces={piecesOf(person.test?.right ?? 0, person.test?.answered ?? 0)}>
    <span className={styles.face}>
      <Face person={person} size={112} />
    </span>
  </Ring>
);

const giveTo = (person: string) =>
  go({ kind: "practice", screen: "give", id: person });

/** This week's test on a list: what is known, nothing more. */
const testValue = ({ test }: Trainee) =>
  test?.done ? `${test.right} of ${test.total}` : null;

/** What somebody practises, for their row. */
export function practising(person: Trainee): string {
  if (person.help) return person.help;
  if (person.pinned.length) return `Practises ${person.pinned[0]}`;
  if (person.role_plays)
    return `Talked to ${times(person.role_plays, "buyer")}`;
  return person.test ? "Did the test" : "New here";
}

export function Team({
  who,
  back,
  onMine,
}: {
  who: string;
  back: () => void;
  /** An owner who sells too: their own practice. */
  onMine: (() => void) | null;
}) {
  const { data, problem, again } = useRead(teamKey(who), readTeamTraining);
  if (!data)
    return problem ? (
      <Failed
        words={problem.message}
        onBack={back}
        onRetry={problem.status === 403 ? null : () => again()}
      />
    ) : (
      <Waiting onBack={back} />
    );
  return <TeamShown data={data} back={back} onMine={onMine} />;
}

function TeamShown({
  data,
  back,
  onMine,
}: {
  data: TeamTraining;
  back: () => void;
  onMine: (() => void) | null;
}) {
  const { people } = data;
  const side = onMine
    ? {
        word: "My practice",
        feature: "practice_team_my_own",
        onTap: onMine,
      }
    : null;
  const first = people.find((person) => person.help);
  const tested = people.filter((person) => person.test?.done).length;
  if (!people.length)
    return (
      <Stage
        screen="team-none"
        title="Nobody sells here yet"
        object={<Ring pieces={piecesOf(0, 0)} />}
        onBack={back}
        side={side}
      >
        <a
          data-sx-feature="practice_team_add_seller"
          className={styles.main}
          href={MEMBERS}
        >
          Add a seller
        </a>
      </Stage>
    );
  const rest = first ? people.filter((person) => person !== first) : people;
  const open = (person: Trainee) =>
    go({ kind: "practice", screen: "person", id: person.person_id });
  return (
    <Stage
      screen="team"
      title={
        first ? `Start with ${firstName(first.name)}` : "Nobody needs help now"
      }
      lead={
        first
          ? first.help
          : `${tested} of ${people.length} did this week’s test`
      }
      object={
        first ? (
          <FaceRing person={first} />
        ) : (
          <Ring pieces={piecesOf(Math.floor((5 * tested) / people.length), 0)}>
            <strong>
              {tested}/{people.length}
            </strong>
            <span>did the test</span>
          </Ring>
        )
      }
      onBack={back}
      side={side}
    >
      {first ? (
        <Main
          feature="practice_team_help_first"
          onClick={() =>
            data.can_give ? giveTo(first.person_id) : open(first)
          }
        >
          {data.can_give
            ? `Give ${firstName(first.name)} a lesson`
            : `See ${firstName(first.name)}’s practice`}
        </Main>
      ) : null}
      <ul className={styles.rows} aria-label="Your team">
        {first && data.can_give ? (
          <Row
            feature="practice_team_open_first"
            icon={<Face person={first} size={40} />}
            name={first.name ?? "Teammate"}
            note="See all practice"
            value={testValue(first)}
            onClick={() => open(first)}
          />
        ) : null}
        {rest.map((person) => (
          <Row
            key={person.person_id}
            feature="practice_team_open_person"
            icon={<Face person={person} size={40} />}
            name={person.name ?? "Teammate"}
            note={practising(person)}
            tone={person.help ? "action" : undefined}
            value={testValue(person)}
            onClick={() => open(person)}
          />
        ))}
      </ul>
      {data.missed_most ? (
        <ul className={styles.rows} aria-label="Missed most this week">
          <Row
            feature="practice_team_missed_most"
            icon={<BookOpen size={20} />}
            name={data.missed_most.title}
            note={`${times(data.missed_most.people, "person", "people")} missed this in the test`}
            onClick={() =>
              go({ kind: "lesson", id: data.missed_most!.lesson_id })
            }
          />
        </ul>
      ) : null}
    </Stage>
  );
}

/** What stands over one person's page. */
export function personTitle(person: PersonTraining): string {
  const name = firstName(person.name);
  const { test } = person;
  if (test?.done) return `${name}: ${test.right} of ${test.total} right`;
  if (test?.answered)
    return `${name} is ${times(test.total - test.answered, "question")} from done`;
  return `No test from ${name} this week`;
}

export function Person({
  who,
  id,
  back,
}: {
  who: string;
  id: string;
  back: () => void;
}) {
  const { data, problem, again, set } = useRead(personKey(who, id), () =>
    readPersonTraining(id),
  );
  const [refusal, setRefusal] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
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
  const takeBack = async (task: string) => {
    if (busy) return;
    setBusy(task);
    setRefusal(null);
    try {
      await closeGiven(task, "take-back", crypto.randomUUID());
      haptic("success");
      set({
        ...data,
        given: data.given.filter((lesson) => lesson.task_id !== task),
      });
    } catch (error) {
      setRefusal(wordsOf(error));
    } finally {
      setBusy(null);
    }
  };
  const [play] = data.role_play_marks;
  return (
    <Stage
      screen={`person:${id}`}
      title={personTitle(data)}
      lead={data.help && !data.help.includes("this week") ? data.help : null}
      object={<FaceRing person={data} />}
      onBack={back}
      problem={refusal}
    >
      {data.can_give ? (
        <Main feature="practice_person_give" onClick={() => giveTo(id)}>
          Give a lesson
        </Main>
      ) : null}
      {data.given.length ? (
        <ul className={styles.given} aria-label="Given lessons">
          {data.given.map((lesson) => (
            <li key={lesson.task_id}>
              <span className={styles.rowWords}>
                <strong>{lesson.title}</strong>
                <span data-tone={lesson.late ? "action" : undefined}>
                  {lesson.state === "done"
                    ? "Read"
                    : `${lesson.late ? "Late, was for" : "By"} ${dayWords(lesson.day)}`}
                </span>
              </span>
              {lesson.state === "open" && data.can_give ? (
                <button
                  data-sx-feature="practice_person_take_back"
                  type="button"
                  aria-label={`Take back ${lesson.title}`}
                  disabled={busy !== null}
                  onClick={() => void takeBack(lesson.task_id)}
                >
                  <Undo2 size={18} aria-hidden="true" />
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      <dl className={styles.facts}>
        <div>
          <dt>
            <BookOpen size={20} aria-hidden="true" />
            Pinned skills
          </dt>
          <dd>{data.pinned.length ? data.pinned.join(", ") : "None yet"}</dd>
        </div>
        <div>
          <dt>
            <MessagesSquare size={20} aria-hidden="true" />
            Last role play
          </dt>
          <dd>
            {play
              ? `${play.right} of ${play.total}${play.buyer ? `, ${play.buyer}` : ""}`
              : "None yet"}
          </dd>
        </div>
      </dl>
      {data.can_hear ? (
        <ul className={styles.rows}>
          <Row
            feature="practice_person_heard"
            icon={<AudioLines size={20} />}
            name="Heard in real calls"
            note="From finished reports"
            onClick={() => go({ kind: "practice", screen: "heard", id })}
          />
        </ul>
      ) : null}
    </Stage>
  );
}

/** A teammate's calls, with their name once it is known. */
export function PersonHeard({
  who,
  id,
  back,
}: {
  who: string;
  id: string;
  back: () => void;
}) {
  const { data } = useRead(personKey(who, id), () => readPersonTraining(id));
  return (
    <HeardCalls
      who={who}
      person={id}
      name={data ? firstName(data.name) : "They"}
      back={back}
    />
  );
}
