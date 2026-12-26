"use client";

/** What to practise now: one thing, large, and the rest one tap away. */
import { AudioLines, MessagesSquare, Zap } from "lucide-react";
import { useState } from "react";

import { haptic } from "../../ui/haptics";
import { go } from "../nav";
import flow from "../../welcome/company/company-flow.module.css";
import { closeGiven, readMine, type Mine } from "./client";
import styles from "./practice.module.css";
import { piecesOf, Ring } from "./ring";
import { dayWords, today, times } from "./say";
import { Failed, Main, Row, Stage, useRead, Waiting, wordsOf } from "./stage";

const open = (screen: "test" | "buyers" | "heard") =>
  go({ kind: "practice", screen });

/** What this week's test says in a few words. */
export function testWords(test: Mine["test"]): string {
  if (!test?.answered) return "Five questions. Two minutes.";
  if (!test.done)
    return `${times(test.total - test.answered, "question")} to go`;
  return `${test.right} of ${test.total} right`;
}

export function Today({
  who,
  back,
  onTeam,
}: {
  who: string;
  back: () => void;
  /** A manager sells too: their team's page is one tap away. */
  onTeam: (() => void) | null;
}) {
  const { data, problem, again, set } = useRead(`${who}:mine`, readMine);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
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
  const { test, role_play: play } = data;
  const given = data.given.find((lesson) => lesson.state === "open");
  const done = async () => {
    if (!given || busy) return;
    setBusy(true);
    setRefusal(null);
    try {
      await closeGiven(given.task_id, "done", crypto.randomUUID());
      haptic("success");
      set({
        ...data,
        given: data.given.filter((lesson) => lesson !== given),
      });
    } catch (error) {
      setRefusal(wordsOf(error));
    } finally {
      setBusy(false);
    }
  };
  const answered = test?.answered ?? 0;
  const asksTest = !given && !test?.done;
  const asksBuyer = !given && Boolean(test?.done) && data.role_play_on;
  return (
    <Stage
      screen={given ? `given:${given.task_id}` : "today"}
      title={given ? given.title : testWords(test)}
      lead={
        given
          ? `From ${given.by}, by ${dayWords(given.day)}${given.day < today() ? ". It is late." : ""}`
          : test?.done
            ? "Your next test comes on Monday"
            : null
      }
      object={
        <Ring pieces={piecesOf(test?.right ?? 0, answered)}>
          <strong>{answered ? `${test?.right}/${test?.total}` : "5"}</strong>
          <span>{answered ? "right" : "this week"}</span>
        </Ring>
      }
      onBack={back}
      side={
        onTeam
          ? { word: "Team", feature: "practice_today_team", onTap: onTeam }
          : null
      }
      problem={refusal}
    >
      {given ? (
        <div className={styles.pair}>
          <Main
            feature="practice_today_read_given"
            onClick={() => go({ kind: "lesson", id: given.lesson_id })}
          >
            Read it
          </Main>
          <button
            data-sx-feature="practice_today_given_done"
            type="button"
            className={flow.quiet}
            disabled={busy}
            onClick={() => void done()}
          >
            I read it
          </button>
        </div>
      ) : asksTest ? (
        <Main feature="practice_today_start_test" onClick={() => open("test")}>
          {answered ? "Go on" : "Start"}
        </Main>
      ) : asksBuyer ? (
        <Main
          feature="practice_today_choose_buyer"
          onClick={() => open("buyers")}
        >
          Talk to a buyer
        </Main>
      ) : null}
      <ul className={styles.rows}>
        {asksTest ? null : (
          <Row
            feature="practice_today_open_test"
            icon={<Zap size={20} />}
            name="This week’s test"
            note={given ? testWords(test) : "See your answers"}
            onClick={() => open("test")}
          />
        )}
        {asksBuyer ? null : (
          <Row
            feature="practice_today_open_buyers"
            icon={<MessagesSquare size={20} />}
            name="Talk to a buyer"
            note={
              data.role_play_on
                ? "Busy, price or angry"
                : "Not switched on here yet"
            }
            value={play ? `${play.right} of ${play.total}` : null}
            onClick={() => open("buyers")}
          />
        )}
        <Row
          feature="practice_today_open_heard"
          icon={<AudioLines size={20} />}
          name="Heard in your calls"
          note={
            data.pinned.length
              ? times(data.pinned.length, "pinned skill")
              : "Pin a skill first"
          }
          onClick={() => open("heard")}
        />
      </ul>
    </Stage>
  );
}
