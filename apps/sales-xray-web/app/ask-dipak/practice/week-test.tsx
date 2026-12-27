"use client";

/**
 * The weekly test: five short situations from the lessons somebody pinned, was
 * given or read. A tap answers, and why is there at once. Said aloud, the words
 * only light the card they fit: the tap is still theirs.
 */
import { Check, Mic, Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { haptic } from "../../ui/haptics";
import flow from "../../welcome/company/company-flow.module.css";
import { speechLanguage } from "../chat-state";
import { go } from "../nav";
import { useDictation } from "../use-dictation";
import {
  answerTest,
  startTest,
  type Choice,
  type TestQuestion,
  type WeekTest,
} from "./client";
import styles from "./practice.module.css";
import { Ring, type Piece } from "./ring";
import { dateWords, saidAnswer } from "./say";
import { Failed, Main, Row, Stage, useRead, Waiting, wordsOf } from "./stage";

const pieces = (test: WeekTest): Piece[] =>
  test.questions.map(({ result }) =>
    result ? (result.right ? "good" : "learn") : "clear",
  );
/** The first one still to answer. */
const nextOf = (test: WeekTest) =>
  test.questions.findIndex((question) => !question.result);

export function WeekTestScreen({
  who,
  back,
}: {
  who: string;
  back: () => void;
}) {
  const { data, problem, again, set } = useRead(`${who}:test`, startTest);
  // The question on screen: an answered one stays until "Next".
  const [shown, setShown] = useState<number | null>(null);
  // The one whose answer got lost on the way: it may have counted.
  const [lost, setLost] = useState<string | null>(null);
  const [busy, setBusy] = useState<Choice | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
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
  const late = data.questions.findIndex(
    (one) => one.lesson_id === lost && one.result,
  );
  const at = shown ?? (late < 0 ? nextOf(data) : late);
  const question = data.questions[at];
  if (!question) return <Finished test={data} back={back} onShow={setShown} />;
  const answer = async (choice: Choice) => {
    if (busy) return;
    setBusy(choice);
    setRefusal(null);
    try {
      const test = await answerTest(question.lesson_id, choice);
      setShown(at);
      set(test);
      haptic(test.questions[at]?.result?.right ? "success" : "tap");
    } catch (error) {
      setRefusal(wordsOf(error));
      // If it counted, its reason comes with the read.
      setLost(question.lesson_id);
      // The week turned over in the middle: the new test is read.
      again();
    } finally {
      setBusy(null);
    }
  };
  const object = (
    <Ring pieces={pieces(data)} here={question.result ? null : at}>
      <strong>{at + 1}</strong>
      <span>of {data.total}</span>
    </Ring>
  );
  if (question.result)
    return (
      <Answered
        question={question}
        object={object}
        last={nextOf(data) < 0}
        onBack={back}
        onNext={() => {
          setShown(null);
          setLost(null);
          setRefusal(null);
        }}
      />
    );
  return (
    <Asked
      key={question.lesson_id}
      question={question}
      object={object}
      busy={busy}
      problem={refusal}
      onBack={back}
      onAnswer={(choice) => void answer(choice)}
    />
  );
}

function Asked({
  question,
  object,
  busy,
  problem,
  onBack,
  onAnswer,
}: {
  question: TestQuestion;
  object: React.ReactNode;
  busy: Choice | null;
  problem: string | null;
  onBack: () => void;
  onAnswer: (choice: Choice) => void;
}) {
  const [meant, setMeant] = useState<Choice | null>(null);
  const [heard, setHeard] = useState<string | null>(null);
  const cards = useRef<HTMLUListElement>(null);
  const mic = useDictation({
    language: speechLanguage("auto"),
    onWords: (words) => {
      const found = saidAnswer(words, question);
      setMeant(found);
      setHeard(
        found
          ? "Is it this one? Tap it."
          : "I didn’t catch which one. Say first, second or third.",
      );
      if (found) haptic("tap");
    },
    onFail: () => setHeard("The mic didn’t open. Tap your answer."),
  });
  useEffect(() => {
    if (meant)
      cards.current
        ?.querySelector(`[data-answer="${meant}"]`)
        ?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
  }, [meant]);
  // The app's own line under a situation ("What would you say?") is the title's
  // work here.
  const [situation] = question.situation.split(/\n\s*\n/);
  return (
    <Stage
      screen={`asked:${question.lesson_id}`}
      title={<span lang="hi">{situation}</span>}
      object={object}
      tight
      onBack={onBack}
      problem={problem}
    >
      <ul ref={cards} className={styles.answers} aria-label="What do you say?">
        {question.answers.map((answer) => (
          <li key={answer.id}>
            <button
              data-sx-feature="practice_test_answer"
              type="button"
              className={styles.answer}
              data-answer={answer.id}
              data-meant={meant === answer.id || undefined}
              aria-busy={busy === answer.id || undefined}
              disabled={busy !== null}
              lang="hi"
              onClick={(event) => {
                // The second tap of a double tap would answer the next one.
                if (event.detail < 2) onAnswer(answer.id);
              }}
            >
              {answer.text}
            </button>
          </li>
        ))}
      </ul>
      {mic.supported ? (
        <div className={styles.say}>
          <button
            data-sx-feature="practice_test_say_it"
            type="button"
            className={styles.mic}
            data-on={mic.listening || undefined}
            aria-label={mic.listening ? "Stop" : "Say your answer"}
            disabled={busy !== null}
            onClick={() => {
              setHeard(null);
              setMeant(null);
              mic.toggle();
            }}
          >
            {mic.listening ? (
              <Square size={18} fill="currentColor" aria-hidden="true" />
            ) : (
              <Mic size={22} aria-hidden="true" />
            )}
          </button>
          <span role="status">
            {mic.opening
              ? "One moment"
              : mic.listening
                ? "Listening"
                : (heard ?? "Or say it")}
          </span>
        </div>
      ) : null}
    </Stage>
  );
}

function Answered({
  question,
  object,
  last,
  onBack,
  onNext,
}: {
  question: TestQuestion;
  object: React.ReactNode;
  last: boolean;
  onBack: () => void;
  onNext: () => void;
}) {
  const result = question.result!;
  const text = (id: Choice) =>
    question.answers.find((answer) => answer.id === id)?.text;
  return (
    <Stage
      screen={`answered:${question.lesson_id}`}
      title={result.right ? "That fits" : "This fits better"}
      object={object}
      tight
      onBack={onBack}
    >
      <p className={styles.fits} lang="hi">
        <Check size={20} strokeWidth={2.6} aria-hidden="true" />
        <span>{text(result.fits)}</span>
      </p>
      {result.right ? null : (
        <p className={styles.yours} lang="hi">
          <strong lang="en">You picked</strong>
          {text(result.picked)}
        </p>
      )}
      <p className={styles.why} lang="hi">
        {result.reason}
      </p>
      <div className={flow.foot}>
        <Main feature="practice_test_next" onClick={onNext}>
          {last ? "See how it went" : "Next"}
        </Main>
      </div>
    </Stage>
  );
}

function Finished({
  test,
  back,
  onShow,
}: {
  test: WeekTest;
  back: () => void;
  onShow: (at: number) => void;
}) {
  const missed = test.questions.findIndex(
    (question) => question.result && !question.result.right,
  );
  const learn = test.questions[missed];
  return (
    <Stage
      screen="finished"
      title={`${test.right} of ${test.total} right`}
      lead={learn ? null : "Nothing to repeat this week"}
      object={
        <Ring pieces={pieces(test)}>
          <span>Week of</span>
          <strong data-words="">{dateWords(test.week)}</strong>
        </Ring>
      }
      onBack={back}
    >
      {learn ? (
        <>
          <Main
            feature="practice_test_read_missed"
            onClick={() => go({ kind: "lesson", id: learn.lesson_id })}
          >
            Read this one next
          </Main>
          <ul className={styles.rows}>
            {test.questions.map((question, at) =>
              question.result && !question.result.right ? (
                <Row
                  key={question.lesson_id}
                  feature="practice_test_show_again"
                  name={question.title}
                  note={at === missed ? "Next to read" : "See the answer"}
                  onClick={() => onShow(at)}
                />
              ) : null,
            )}
          </ul>
        </>
      ) : (
        <Main feature="practice_test_done" onClick={back}>
          Done
        </Main>
      )}
    </Stage>
  );
}
