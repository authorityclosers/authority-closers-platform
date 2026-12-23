"use client";

/**
 * What was agreed in one call, opened from its push ("3 things from your call
 * with Sunil") or from the line on the lead (call-door.tsx): each thing with when and the customer's own words, and one tap
 * for it: Right, Change or No. What is answered moves the plan at once; when
 * all of them are, the sheet goes on by itself.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import {
  CallDataError,
  answerCommitment,
  readCommitments,
  type Commitment,
} from "../call-engine/call-data-client";
import styles from "./call-things.module.css";
import { commandId, when } from "./leads-client";
import { ReminderTime, reminderAt } from "./reminder-time";
import { splitLocal, type OpeningHours } from "./reminder-times";
import wrap from "./wrap-up.module.css";

/** Long enough to read the last answer's word before the sheet goes on. */
const ON_AFTER_MS = 700;

/** Still to answer: nobody's yet, or added by itself and not done since. */
export const unanswered = (thing: Commitment) =>
  thing.state === "auto"
    ? !thing.task || thing.task.status === "open"
    : ["pending", "expired"].includes(thing.state);

/** Where it stands in the plan by itself, when that isn't the time said. */
const planned = (thing: Commitment) =>
  thing.state === "auto" &&
  thing.task &&
  (!thing.due_at ||
    Math.abs(Date.parse(thing.task.starts_at) - Date.parse(thing.due_at)) >=
      60_000)
    ? thing.task.starts_at
    : null;

/** Its time can still be kept: it hasn't passed, or is in the plan already. */
const timed = (thing: Commitment) =>
  !!thing.due_at &&
  ((thing.state === "auto" && !planned(thing)) ||
    Date.parse(thing.due_at) > Date.now());

export function CallThings({
  callId,
  first,
  hours,
  own = true,
  onAnswered,
  onUnread,
  onDone,
}: {
  callId: string;
  /** The customer's first name. */
  first: string;
  hours: OpeningHours;
  /** The viewer's own call; a manager reads "the call". */
  own?: boolean;
  /** One thing was answered: the plan may have moved. */
  onAnswered?: () => void;
  /** It didn't load; without it the sheet just goes on. */
  onUnread?: () => void;
  /** Nothing (more) to answer; whether the plan was changed here. */
  onDone: (changed: boolean) => void;
}) {
  const [things, setThings] = useState<readonly Commitment[] | null>(null);
  const [said, setSaid] = useState<Readonly<Record<string, string>>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const done = useRef(onDone);
  const answered = useRef(onAnswered);
  const unread = useRef(onUnread);
  useEffect(() => {
    done.current = onDone;
    answered.current = onAnswered;
    unread.current = onUnread;
  });
  useEffect(() => {
    const controller = new AbortController();
    readCommitments(callId, controller.signal).then(
      (found) => {
        if (controller.signal.aborted) return;
        const left = found.filter(unanswered);
        if (left.length) setThings(left);
        else done.current(false);
      },
      () => {
        // Not readable now: the lead itself is behind.
        if (controller.signal.aborted) return;
        unread.current?.();
        done.current(false);
      },
    );
    return () => controller.abort();
  }, [callId]);

  const over = !!things && things.every((thing) => said[thing.id]);
  useEffect(() => {
    if (!over) return;
    const timer = window.setTimeout(() => done.current(true), ON_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [over]);

  // A retry sends the same command: an answer that did arrive isn't given twice.
  const commands = useRef(new Map<string, string>());
  const send = useCallback(
    async (thing: Commitment, answer: "right" | "no" | Date) => {
      const at = answer instanceof Date ? answer.toISOString() : null;
      const key = `${thing.id}:${at ?? String(answer)}`;
      const command = commands.current.get(key) ?? commandId();
      commands.current.set(key, command);
      setErrors((now) => ({ ...now, [thing.id]: "" }));
      try {
        if (answer === "no")
          await answerCommitment(thing.id, command, "dismiss");
        else if (at) await answerCommitment(thing.id, command, "edit", at);
        // "Right" is what the customer said, over a time set before.
        else if (thing.due_at && thing.seller_time && !thing.seller_time.same)
          await answerCommitment(thing.id, command, "edit", thing.due_at);
        else await answerCommitment(thing.id, command, "confirm");
        answered.current?.();
        setSaid((now) => ({
          ...now,
          [thing.id]:
            answer === "no"
              ? "Left out"
              : at
                ? `In your plan · ${when(at)}`
                : "In your plan",
        }));
      } catch (failure) {
        // Answered on another screen meanwhile: that answer stands.
        if (failure instanceof CallDataError && failure.status === 409)
          setSaid((now) => ({ ...now, [thing.id]: "Answered already" }));
        else
          setErrors((now) => ({
            ...now,
            [thing.id]:
              failure instanceof CallDataError
                ? failure.message
                : "Not saved. Try again.",
          }));
      }
    },
    [],
  );
  const one = async (thing: Commitment, answer: "right" | "no" | Date) => {
    if (busy) return;
    setBusy(thing.id);
    await send(thing, answer);
    setBusy(null);
  };

  const title = `From ${own ? "your" : "the"} call with ${first}`;
  if (!things)
    return (
      <div className={styles.things} role="status" aria-label="Opening">
        <h2 className={wrap.title}>{title}</h2>
        {[0, 1].map((n) => (
          <span key={n} className={styles.waiting} aria-hidden="true" />
        ))}
      </div>
    );
  const ready = things.filter((thing) => !said[thing.id] && timed(thing));
  return (
    <div className={styles.things} data-sx-feature="call_things">
      <h2 className={wrap.title}>{title}</h2>
      {things.map((thing) => (
        <Thing
          key={thing.id}
          thing={thing}
          said={said[thing.id] ?? null}
          error={errors[thing.id] || null}
          disabled={busy !== null}
          hours={hours}
          onAnswer={(answer) => void one(thing, answer)}
        />
      ))}
      {things.length > 1 ? (
        <button
          type="button"
          className={wrap.primary}
          data-sx-feature="call_things_all_right"
          disabled={busy !== null || !ready.length}
          onClick={async () => {
            setBusy("all");
            for (const thing of ready) await send(thing, "right");
            setBusy(null);
          }}
        >
          {busy === "all" ? "Saving…" : "All right"}
        </button>
      ) : null}
    </div>
  );
}

function Thing({
  thing,
  said,
  error,
  disabled,
  hours,
  onAnswer,
}: {
  thing: Commitment;
  said: string | null;
  error: string | null;
  disabled: boolean;
  hours: OpeningHours;
  onAnswer: (answer: "right" | "no" | Date) => void;
}) {
  const [changing, setChanging] = useState(false);
  const [keep] = useState(() => timed(thing));
  const [pick, setPick] = useState<string>(keep ? "custom" : "morning");
  const [custom, setCustom] = useState(() => {
    if (!thing.due_at) return "";
    const { date, time } = splitLocal(new Date(thing.due_at));
    return `${date}T${time}`;
  });
  const quote = thing.evidence?.[0]?.quote?.trim() || thing.text;
  const own =
    thing.seller_time && !thing.seller_time.same ? thing.seller_time.at : null;
  const plan = planned(thing);
  return (
    <section className={styles.thing} aria-label={thing.label}>
      <strong className={styles.what}>
        {thing.who === "they" ? "Their promise" : thing.label}
        {thing.due_at ? ` · ${when(thing.due_at)}` : ""}
      </strong>
      {quote ? <q className={styles.quote}>{quote}</q> : null}
      {own && !said ? (
        <small className={styles.own}>You set {when(own)}</small>
      ) : plan && !said ? (
        <small className={styles.own}>In your plan · {when(plan)}</small>
      ) : null}
      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}
      {said ? (
        <p className={styles.said} role="status">
          {said}
        </p>
      ) : changing ? (
        <div className={styles.picker}>
          <ReminderTime
            pick={pick}
            custom={custom}
            hours={hours}
            onPick={setPick}
            onCustom={setCustom}
          />
          <div className={styles.answers}>
            <button
              type="button"
              className={styles.answer}
              data-kind="right"
              data-sx-feature="call_things_set_time"
              disabled={disabled}
              onClick={() => {
                const at = reminderAt(pick, custom, new Date(), hours);
                if (!at) return;
                setChanging(false);
                onAnswer(at);
              }}
            >
              Set this time
            </button>
          </div>
        </div>
      ) : (
        <div className={styles.answers}>
          {keep ? (
            <button
              type="button"
              className={styles.answer}
              data-kind="right"
              data-sx-feature="call_things_right"
              disabled={disabled}
              onClick={() => onAnswer("right")}
            >
              Right
            </button>
          ) : null}
          <button
            type="button"
            className={styles.answer}
            data-kind={keep ? undefined : "right"}
            data-sx-feature="call_things_change"
            disabled={disabled}
            onClick={() => setChanging(true)}
          >
            {keep ? "Change" : "Pick a time"}
          </button>
          <button
            type="button"
            className={styles.answer}
            data-sx-feature="call_things_no"
            disabled={disabled}
            onClick={() => onAnswer("no")}
          >
            No
          </button>
        </div>
      )}
    </section>
  );
}
