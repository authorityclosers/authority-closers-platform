"use client";

import { controlChoiceValue } from "../ui/kit";
import { useEffect, useRef, useState } from "react";
import { Button } from "../ds";
import { DsScope } from "../ds/scope";
import { notify } from "../notice-center";
import {
  type PracticeAnswer,
  readCheck,
  answerPractice,
  type PracticeCheck,
} from "./coaching-client";
import css from "./mentor.module.css";

const LABELS: ReadonlyArray<readonly [PracticeAnswer, string]> = [
  ["yes", "Yes"],
  ["partly", "Partly"],
  ["not_yet", "Not yet"],
  ["no_opportunity", "Didn’t come up"],
];

/** Optional section of the SAME wrap-up surface, under "Saved": the call's
 * outcome is already saved, so this never holds the seller (owner approved the
 * timing, live bench, 12 Dec 2026). It asks Dipak's question on each pinned
 * skill (Dipak's call of 12 Dec 2026: "Did you handle the price objection the
 * Dipak way? yes or no").
 */
export function CombinedCheckin({ callId }: { callId: string }) {
  const [check, setCheck] = useState<PracticeCheck | null>(null);
  const [answers, setAnswers] = useState<Record<string, PracticeAnswer>>({});
  const [skipped, setSkipped] = useState(false);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  useEffect(() => {
    let live = true;
    const read = () =>
      readCheck(callId).then(
        (value) => {
          if (!live) return;
          setCheck(value);
          setAnswers(
            Object.fromEntries(
              value.missions
                .filter((mission) => mission.answer)
                .map((mission) => [mission.question_id, mission.answer!]),
            ),
          );
        },
        () => {
          if (live)
            notify({
              id: "ask-dipak-check",
              tone: "error",
              title: "Pinned skills check is waiting",
              message:
                "Your call outcome is saved. You can answer later in My missions.",
              action: {
                label: "Retry",
                run: () => {
                  void read();
                },
              },
            });
        },
      );
    void read();
    return () => {
      live = false;
    };
  }, [callId]);
  if (skipped || saved || (check && !check.missions.length)) return null;
  const save = async () => {
    if (saving.current || !Object.keys(answers).length) return;
    saving.current = true;
    setBusy(true);
    try {
      await answerPractice(callId, answers);
      setSaved(true);
    } catch {
      notify({
        id: "ask-dipak-check-save",
        tone: "error",
        title: "Answers weren’t saved",
        message:
          "Your call outcome is saved. Your selected answers are still here.",
        action: {
          label: "Retry",
          run: () => {
            void save();
          },
        },
      });
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };
  return (
    <DsScope>
      <section
        className={`${css.prompt} ${css.checks}`}
        aria-label="Your pinned skills"
      >
        <h3>Your pinned skills</h3>
        <p className={css.hint}>
          Did you handle these the Dipak way on this call? Optional, and Didn’t
          come up is never a miss.
        </p>
        {check ? (
          check.missions.map((mission) => (
            <fieldset key={mission.question_id} disabled={busy}>
              <legend>{mission.title}</legend>
              <div className={css.checkOptions}>
                {LABELS.map(([answer, label]) => (
                  <button
                    data-sx-feature="askdipak_combined_checkin_answers"
                    data-sx-kind="change"
                    data-sx-value={controlChoiceValue(
                      ["yes", "no", "partly", "not_yet"],
                      answer,
                    )}
                    type="button"
                    key={answer}
                    className={css.option}
                    aria-pressed={answers[mission.question_id] === answer}
                    onClick={() =>
                      setAnswers((previous) => ({
                        ...previous,
                        [mission.question_id]: answer,
                      }))
                    }
                  >
                    {label}
                  </button>
                ))}
              </div>
            </fieldset>
          ))
        ) : (
          <div className={css.skeleton} role="status">
            Opening your pinned skills…
          </div>
        )}
        <div className={css.actions}>
          <Button
            data-sx-feature="askdipak_combined_checkin_save"
            type="button"
            onClick={() => void save()}
            disabled={busy || !Object.keys(answers).length}
          >
            Save
          </Button>
          <Button
            data-sx-feature="askdipak_combined_checkin_skip"
            type="button"
            variant="ghost"
            onClick={() => setSkipped(true)}
            disabled={busy}
          >
            Skip
          </Button>
        </div>
      </section>
    </DsScope>
  );
}
