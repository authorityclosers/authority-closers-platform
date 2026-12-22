"use client";

import { Check, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { DsScope } from "../ds/scope";
import { notify } from "../notice-center";
import { controlChoiceValue } from "../ui/kit";
import {
  answerPractice,
  readCheck,
  readGrowth,
  setActive,
  type PracticeAnswer,
  type PracticeCheck,
} from "./coaching-client";
import css from "./combined-checkin.module.css";

const BIG = [
  ["yes", "Yes"],
  ["not_yet", "Not yet"],
] as const;
const SMALL = [
  ["partly", "Partly"],
  ["no_opportunity", "Didn’t come up"],
] as const;

/** A Yes on this many calls, and on most of them: the seller has the skill, so
 * its place in the pinned five is offered back. */
export const SURE_AT = 5;

type Count = Readonly<{ yes: number; of: number }>;
const sure = ({ yes, of }: Count) => yes >= SURE_AT && yes * 4 >= of * 3;

/** Optional section of the SAME wrap-up surface, under "Saved": the call's
 * outcome is already saved, so this never holds the seller (owner approved the
 * timing, live bench, 12 Dec 2026). It asks Dipak's question on each pinned
 * skill ("Did you handle the price objection the Dipak way? yes or no"): one
 * tap saves, and the count it changed shows at once. Only a Yes counts.
 */
export function CombinedCheckin({ callId }: { callId: string }) {
  const [check, setCheck] = useState<PracticeCheck | null>(null);
  const [answers, setAnswers] = useState<
    Readonly<Record<string, PracticeAnswer | undefined>>
  >({});
  /** Each skill's count, read again after an answer is saved. */
  const [counts, setCounts] = useState<Readonly<Record<string, Count>>>({});
  const [unpinned, setUnpinned] = useState<readonly string[]>([]);
  const [skipped, setSkipped] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const saving = useRef(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    const read = () =>
      readCheck(callId).then(
        (value) => {
          if (!live.current) return;
          setCheck(value);
          setAnswers(
            Object.fromEntries(
              value.missions
                .filter((skill) => skill.answer)
                .map((skill) => [skill.question_id, skill.answer!]),
            ),
          );
        },
        () => {
          if (live.current)
            notify({
              id: "ask-dipak-check",
              tone: "error",
              title: "Pinned skills check is waiting",
              message:
                "Your call outcome is saved. You can answer later in Pinned skills.",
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
      live.current = false;
    };
  }, [callId]);
  if (skipped || (check && !check.missions.length)) return null;

  const failed = (title: string, message: string, again: () => void) => {
    if (live.current)
      notify({
        id: "ask-dipak-check-save",
        tone: "error",
        title,
        message,
        action: { label: "Retry", run: again },
      });
  };
  const answer = async (skill: string, next: PracticeAnswer) => {
    if (saving.current) return;
    saving.current = true;
    setBusy(skill);
    const before = answers[skill];
    setAnswers((now) => ({ ...now, [skill]: next }));
    try {
      await answerPractice(callId, { [skill]: next });
      // The count is the server's own; without it the answer still stands.
      const growth = await readGrowth().catch(() => null);
      const found = growth?.missions.find((item) => item.question_id === skill);
      if (live.current && found)
        setCounts((now) => ({
          ...now,
          [skill]: {
            yes: found.done_calls,
            // As the owner reads it on the seller's page: a call where it
            // didn't come up is no call for it.
            of:
              found.done_calls +
              (found.partly_calls ?? 0) +
              found.not_done_calls,
          },
        }));
    } catch {
      if (live.current) setAnswers((now) => ({ ...now, [skill]: before }));
      failed("Answer wasn’t saved", "Your call outcome is saved.", () => {
        void answer(skill, next);
      });
    } finally {
      saving.current = false;
      if (live.current) setBusy(null);
    }
  };
  const unpin = async (skill: string) => {
    if (saving.current) return;
    saving.current = true;
    setBusy(skill);
    try {
      await setActive(skill, false);
      if (live.current) setUnpinned((now) => [...now, skill]);
    } catch {
      failed("Couldn’t unpin it", "It stays in Pinned skills.", () => {
        void unpin(skill);
      });
    } finally {
      saving.current = false;
      if (live.current) setBusy(null);
    }
  };

  const choice = (
    skill: string,
    [value, label]: readonly [PracticeAnswer, string],
    big: boolean,
  ) => {
    const chosen = answers[skill] === value;
    return (
      <button
        data-sx-feature="askdipak_combined_checkin_answers"
        data-sx-kind="change"
        data-sx-value={controlChoiceValue(
          ["yes", "no", "partly", "not_yet"],
          value,
        )}
        type="button"
        key={value}
        className={big ? css.answer : css.quiet}
        data-yes={value === "yes" ? "" : undefined}
        aria-pressed={chosen}
        onClick={() => {
          if (!chosen) void answer(skill, value);
        }}
      >
        {big ? (
          value === "yes" ? (
            <Check size={18} strokeWidth={3} aria-hidden="true" />
          ) : (
            <X size={18} strokeWidth={3} aria-hidden="true" />
          )
        ) : null}
        {label}
      </button>
    );
  };

  return (
    <DsScope>
      <section className={css.card} aria-label="Pinned skills">
        <div className={css.head}>
          <h3>Pinned skills</h3>
          <p>Did you do it the Dipak way on this call?</p>
          <button
            data-sx-feature="askdipak_combined_checkin_skip"
            type="button"
            className={css.quiet}
            onClick={() => setSkipped(true)}
          >
            {Object.values(answers).some(Boolean) ? "Close" : "Skip"}
          </button>
        </div>
        {check ? (
          check.missions.map(({ question_id: skill, title }) => {
            const count = counts[skill];
            return (
              <fieldset
                key={skill}
                className={css.skill}
                disabled={busy !== null}
              >
                <legend>{title}</legend>
                <div className={css.big}>
                  {BIG.map((item) => choice(skill, item, true))}
                </div>
                <div className={css.small}>
                  {SMALL.map((item) => choice(skill, item, false))}
                </div>
                {answers[skill] && count?.of ? (
                  <p
                    key={`${count.yes}/${count.of}`}
                    className={css.count}
                    role="status"
                  >
                    <span>
                      Yes on <b>{count.yes}</b> of {count.of}{" "}
                      {count.of === 1 ? "call" : "calls"}
                    </span>
                    {unpinned.includes(skill) ? (
                      <span>Unpinned</span>
                    ) : sure(count) ? (
                      <button
                        data-sx-feature="askdipak_combined_checkin_unpin"
                        type="button"
                        className={css.quiet}
                        onClick={() => void unpin(skill)}
                      >
                        Sure of it? Unpin
                      </button>
                    ) : null}
                  </p>
                ) : null}
              </fieldset>
            );
          })
        ) : (
          <div className={css.ghost} role="status" aria-label="Opening">
            <i />
            <i />
          </div>
        )}
      </section>
    </DsScope>
  );
}
