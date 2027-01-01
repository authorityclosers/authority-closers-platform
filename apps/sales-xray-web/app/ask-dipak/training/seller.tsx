"use client";

/**
 * A new seller's own seven days: today's few answers in the founder's words,
 * then a short check, one thing on the screen at a time. Whoever knows an
 * answer already may go straight to the questions. An answer that changed
 * comes back alone; nothing done is done again. The server marks every answer
 * and gives the state; nothing is worked out here but the next step.
 */
import { Check, CheckCheck, MessagesSquare, PhoneCall } from "lucide-react";
import { useCallback, useState } from "react";

import { haptic } from "../../ui/haptics";
import { useBackClose } from "../../ui/back-close";
import flow from "../../welcome/company/company-flow.module.css";
import { askInChat } from "../nav";
import type { CompanyBuyer } from "../practice/company-buyers";
import page from "../practice/practice.module.css";
import { Ring, piecesOf, type Piece } from "../practice/ring";
import { Main, Row, Stage, wordsOf } from "../practice/stage";
import {
  answerQuestion,
  markRead,
  type Mine,
  type PathDay,
  type PathQuestion,
  type Standing,
  type Step,
} from "./client";
import css from "./training.module.css";

export type At =
  | Readonly<{ kind: "week" }>
  | Readonly<{ kind: "day"; day: number }>
  /** `looks`: opened from the day's list, back to it after. */
  | Readonly<{ kind: "read"; day: number; key: string; looks?: boolean }>
  | Readonly<{ kind: "ask"; day: number; key: string; told?: boolean }>
  | Readonly<{ kind: "changed"; key: string }>
  | Readonly<{ kind: "over"; day: number }>;

const few = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

const questionsOf = (day: PathDay): readonly PathQuestion[] =>
  day.checks.flat();

/** What a day waits for next: an answer to read, a question, then the
 *  must-knows that went wrong. */
export function nextIn(day: PathDay, reads = true): At | null {
  const step = reads ? day.steps.find(({ read }) => !read) : undefined;
  if (step) return { kind: "read", day: day.day, key: step.key };
  const asked = questionsOf(day);
  const open =
    asked.find(({ result }) => !result) ??
    asked.find(({ must, result }) => must && result && !result.right);
  return open ? { kind: "ask", day: day.day, key: open.key } : null;
}

/** Days still open come before must-knows missed in a finished one. */
export function nextOf(mine: Mine): At | null {
  const days = [
    ...mine.days.filter(({ done }) => !done),
    ...mine.days.filter(({ done }) => done),
  ];
  for (const day of days) {
    const next = nextIn(day);
    if (next) return next;
  }
  return null;
}

/** Only days with answers in them are the seller's: they count one after the
 *  other, so no number is ever missing. */
const placeOf = (mine: Mine, day: number) =>
  mine.days.findIndex((one) => one.day === day) + 1;

const begunIn = (day: PathDay) =>
  day.steps.some(({ read }) => read) ||
  questionsOf(day).some(({ result }) => result);

/** The ring has a piece for every day. */
function Days({ mine, children }: { mine: Mine; children: React.ReactNode }) {
  return (
    <Ring
      each
      pieces={mine.days.map(
        (day): Piece => (day.done ? "good" : begunIn(day) ? "part" : "clear"),
      )}
    >
      {children}
    </Ring>
  );
}

export function SellerWeek({
  mine,
  buyers = [],
  back,
  side = null,
  onChange,
}: {
  mine: Mine;
  /** The company's own practice buyers; some stand on a day. */
  buyers?: readonly CompanyBuyer[];
  back: () => void;
  side?: React.ComponentProps<typeof Stage>["side"];
  onChange: (next: Standing) => void;
}) {
  const [trail, setTrail] = useState<readonly At[]>([{ kind: "week" }]);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const at = trail[trail.length - 1];
  const deeper = trail.length > 1;
  const close = useCallback(() => {
    setProblem(null);
    setTrail((now) => (now.length > 1 ? now.slice(0, -1) : now));
  }, []);
  useBackClose(deeper, close);
  const open = (next: At) => {
    setProblem(null);
    setTrail((now) => [...now, next]);
  };
  /** The next step takes this one's place: Back is always the week. */
  const turn = (next: At) => {
    setProblem(null);
    setTrail((now) => [...now.slice(0, -1), next]);
  };
  const work = async (tag: string, save: () => Promise<Standing>) => {
    if (busy) return null;
    setBusy(tag);
    setProblem(null);
    try {
      const next = await save();
      onChange(next);
      return next.mine ?? null;
    } catch (error) {
      setProblem(wordsOf(error));
      return null;
    } finally {
      setBusy(null);
    }
  };

  const day =
    "day" in at ? mine.days.find((one) => one.day === at.day) : undefined;
  const asked = day ? questionsOf(day) : [];

  if (at.kind === "changed") {
    const step = mine.changed.find(({ key }) => key === at.key);
    if (step)
      return (
        <Reading
          key={step.key}
          step={step}
          heading="This changed"
          place={mine.changed.indexOf(step) + 1}
          of={mine.changed.length}
          busy={busy !== null}
          problem={problem}
          back={close}
          button="Got it"
          onDone={async () => {
            const next = await work("read", () => markRead(step));
            if (!next) return;
            const more = next.changed[0];
            if (more) turn({ kind: "changed", key: more.key });
            else close();
          }}
        />
      );
  }
  if (at.kind === "read" && day) {
    const step = day.steps.find(({ key }) => key === at.key);
    if (step) {
      const straight = nextIn(day, false);
      const knows =
        !at.looks && !step.read && straight?.kind === "ask" ? straight : null;
      return (
        <Reading
          key={step.key}
          step={step}
          note={step.must ? "You need this one before you call" : null}
          place={day.steps.indexOf(step) + 1}
          of={day.steps.length}
          busy={busy !== null}
          problem={problem}
          back={close}
          side={
            knows
              ? {
                  word: "I know this",
                  feature: "train_know_this",
                  onTap: () => turn(knows),
                }
              : null
          }
          button={at.looks ? "Done" : "Got it"}
          onDone={async () => {
            if (at.looks && step.read) return close();
            const next = await work("read", () => markRead(step));
            const now = next?.days.find((one) => one.day === at.day);
            if (!now) return;
            if (at.looks) close();
            else turn(nextIn(now) ?? { kind: "over", day: at.day });
          }}
        />
      );
    }
  }
  if (at.kind === "ask" && day) {
    const question = asked.find(({ key }) => key === at.key);
    if (question && at.told && question.result)
      return (
        <Told
          question={question}
          object={<Place {...inCheck(day, question)} />}
          back={close}
          onNext={() => turn(nextIn(day) ?? { kind: "over", day: at.day })}
        />
      );
    if (question)
      return (
        <Asked
          key={`${question.key}:${question.result ? "again" : ""}`}
          question={question}
          object={<Place {...inCheck(day, question)} />}
          busy={busy}
          problem={problem}
          back={close}
          onPick={async (choice) => {
            const next = await work(choice, () =>
              answerQuestion(at.day, question.key, choice),
            );
            const told = next?.days
              .find((one) => one.day === at.day)
              ?.checks.flat()
              .find(({ key }) => key === question.key)?.result;
            if (!told) return;
            haptic(told.right ? "success" : "tap");
            turn({ ...at, told: true });
          }}
        />
      );
  }
  if (at.kind === "over" && day) {
    const next = nextOf(mine);
    const right = asked.filter(({ result }) => result?.right).length;
    return (
      <Stage
        screen={`over:${at.day}`}
        title={
          mine.state === "ready"
            ? "You are ready"
            : `Day ${placeOf(mine, at.day)} is done`
        }
        lead={
          mine.state === "ready"
            ? mine.calling
              ? "You can call now."
              : "Your founder sees it and opens calling for you."
            : asked.length
              ? `${right} of ${asked.length} right`
              : null
        }
        object={
          <Days mine={mine}>
            <CheckCheck size={54} strokeWidth={2.2} aria-hidden="true" />
          </Days>
        }
        onBack={close}
      >
        <Main feature="train_day_over" onClick={close}>
          Done for today
        </Main>
        {next && mine.state !== "ready" ? (
          <button
            data-sx-feature="train_next_day"
            type="button"
            className={css.quiet}
            onClick={() => turn(next)}
          >
            {"day" in next && next.day !== at.day
              ? `Go on with day ${placeOf(mine, next.day)}`
              : "Go on"}
          </button>
        ) : null}
        <PracticeRows buyers={buyers} day={at.day} open />
      </Stage>
    );
  }
  if (at.kind === "day" && day)
    return (
      <Stage
        screen={`day:${at.day}`}
        title={day.title}
        object={
          <Days mine={mine}>
            <span>Day</span>
            <strong>{placeOf(mine, day.day)}</strong>
          </Days>
        }
        tight
        onBack={close}
      >
        {nextIn(day) ? (
          <Main
            feature="train_day_go_on"
            onClick={() => {
              const next = nextIn(day);
              if (next) open(next);
            }}
          >
            {day.steps.some(({ read }) => read) ? "Go on" : "Start"}
          </Main>
        ) : null}
        <ul className={page.rows}>
          {day.steps.map((step) => (
            <Row
              key={step.key}
              feature="train_read_again"
              icon={<Mark done={step.read}>{day.steps.indexOf(step) + 1}</Mark>}
              name={step.question}
              note={step.must ? "You need this one" : null}
              onClick={() =>
                open({
                  kind: "read",
                  day: day.day,
                  key: step.key,
                  looks: true,
                })
              }
            />
          ))}
        </ul>
        <PracticeRows buyers={buyers} day={day.day} />
      </Stage>
    );

  const next = nextOf(mine);
  const today = mine.days.find(
    (one) => next && "day" in next && one.day === next.day,
  );
  const begun = mine.days.some(begunIn);
  // With nothing open they stand on their last day.
  const on = today ? placeOf(mine, today.day) : mine.days.length;
  const changed = mine.changed.length;
  const missed = mine.left.steps + mine.left.questions === 0;
  // They were ready; the owner added something they must know.
  const fresh = missed ? 0 : mine.new.length;
  return (
    <Stage
      screen={`week:${changed ? "changed" : mine.state}`}
      title={
        changed
          ? changed === 1
            ? "One answer changed"
            : `${changed} answers changed`
          : mine.state === "ready"
            ? mine.calling
              ? "You can call now"
              : "You are ready"
            : today
              ? missed
                ? `${few(mine.left.must, "answer")} to get right`
                : fresh
                  ? `${few(fresh, "new answer")} to learn`
                  : today.title
              : mine.days.length
                ? "That’s all for now"
                : "Your days are being made"
      }
      lead={
        changed
          ? "Read what is new. Nothing else has to be done again."
          : mine.state === "ready"
            ? mine.calling
              ? "Everything here stays, to look up."
              : "Your founder sees it and opens calling for you."
            : mine.state === "early"
              ? "You may call already. Go on here when you have a minute."
              : today
                ? missed
                  ? "You need them before you call."
                  : dayLead(today)
                : "Your founder adds more. You hear about it here."
      }
      object={
        <Days mine={mine}>
          {mine.state === "ready" ? (
            <PhoneCall size={50} strokeWidth={2.1} aria-hidden="true" />
          ) : on ? (
            <>
              <span>Day</span>
              <strong>{on}</strong>
              <span>of {mine.days.length}</span>
            </>
          ) : null}
        </Days>
      }
      onBack={back}
      side={side}
      problem={problem}
    >
      {changed ? (
        <Main
          feature="train_read_changed"
          onClick={() => open({ kind: "changed", key: mine.changed[0].key })}
        >
          Read it
        </Main>
      ) : mine.state === "ready" && mine.calling ? (
        <a data-sx-feature="train_to_leads" className={page.main} href="/leads">
          Go to your leads
        </a>
      ) : next ? (
        <Main feature="train_go_on" onClick={() => open(next)}>
          {missed ? "Answer again" : begun ? "Go on" : "Start"}
        </Main>
      ) : null}
      {mine.days.length ? (
        <ul className={page.rows} aria-label="Your days">
          {mine.days.map((one, at) => (
            <Row
              key={one.day}
              feature="train_open_day"
              icon={<Mark done={one.done}>{at + 1}</Mark>}
              name={one.title}
              value={one.done ? null : `${one.minutes} min`}
              onClick={() => open({ kind: "day", day: one.day })}
            />
          ))}
        </ul>
      ) : null}
      <Left mine={mine} />
    </Stage>
  );
}

/** The buyers of a day: the talk is in the chat, the way it went on Practice. */
function PracticeRows({
  buyers,
  day,
  open = false,
}: {
  buyers: readonly CompanyBuyer[];
  day: number;
  /** Only those not done yet. */
  open?: boolean;
}) {
  const here = buyers.filter(
    (one) => one.day === day && !(open && one.stands === "done"),
  );
  return here.length ? (
    <ul className={page.rows} aria-label="Practice">
      {here.map((one) => (
        <Row
          key={one.id}
          feature="train_practise"
          icon={
            one.stands === "done" ? (
              <Mark done>{null}</Mark>
            ) : (
              <MessagesSquare size={20} />
            )
          }
          name={`Practise with: ${one.name}`}
          note={one.stands === "again" ? "Practise again" : `“${one.line}”`}
          tone={one.stands === "again" ? "action" : undefined}
          onClick={() => askInChat(one.ask, "Your days")}
        />
      ))}
    </ul>
  ) : null;
}

const dayLead = (day: PathDay) => {
  const reads = day.steps.filter(({ read }) => !read).length;
  const asks = questionsOf(day).filter(({ result }) => !result).length;
  const parts = [
    ...(reads ? [few(reads, "answer")] : []),
    ...(asks ? [few(asks, "question")] : []),
  ];
  return `${parts.join(" and ")}, about\u00a0${day.minutes}\u00a0${day.minutes === 1 ? "minute" : "minutes"}`;
};

/** What keeps them from Ready, in one line. */
function Left({ mine }: { mine: Mine }) {
  if (mine.state === "ready") return null;
  const { steps, questions, must } = mine.left;
  const parts = [
    ...(steps ? [few(steps, "answer")] : []),
    ...(questions ? [few(questions, "question")] : []),
    ...(must ? [`${must} you must know`] : []),
  ];
  return parts.length ? (
    <p className={page.small}>Until you are ready: {parts.join(", ")}</p>
  ) : null;
}

export function Mark({
  done,
  children,
}: {
  done: boolean;
  children: React.ReactNode;
}) {
  return (
    <span className={css.mark} data-done={done || undefined}>
      {done ? <Check size={18} strokeWidth={2.8} /> : children}
    </span>
  );
}

/** Which one of how many; the ring fills as they are done. */
const Place = ({
  place,
  of,
  pieces,
}: {
  place: number;
  of: number;
  pieces?: readonly Piece[];
}) => {
  // As many pieces as there are; a long day's would be crumbs.
  const each = of <= 8;
  const lit = Math.floor((5 * (place - 1)) / of);
  const shown =
    pieces ??
    (each
      ? Array.from(
          { length: of },
          (_, at): Piece => (at < place - 1 ? "good" : "clear"),
        )
      : piecesOf(lit, lit));
  return (
    <Ring
      each={each}
      pieces={shown}
      here={each && shown[place - 1] === "clear" ? place - 1 : null}
    >
      <strong>{place}</strong>
      <span>of {of}</span>
    </Ring>
  );
};

/** A question in its own check of three to five: one piece of glass each. */
const inCheck = (day: PathDay, question: PathQuestion) => {
  const check = day.checks.find((part) => part.includes(question)) ?? [];
  return {
    place: check.indexOf(question) + 1,
    of: check.length,
    pieces: check.map(
      ({ result }): Piece =>
        result ? (result.right ? "good" : "learn") : "clear",
    ),
  };
};

function Reading({
  step,
  heading,
  note = null,
  place,
  of,
  busy,
  problem,
  back,
  side = null,
  button,
  onDone,
}: {
  step: Step;
  /** What stands over the question, when it is not the question itself. */
  heading?: string;
  note?: string | null;
  place: number;
  of: number;
  busy: boolean;
  problem: string | null;
  back: () => void;
  side?: React.ComponentProps<typeof Stage>["side"];
  button: string;
  onDone: () => void;
}) {
  return (
    <Stage
      screen={`read:${step.key}`}
      title={<span className={css.asks}>{heading ?? step.question}</span>}
      lead={heading ? step.question : note}
      object={<Place place={place} of={of} />}
      tight
      onBack={back}
      side={side}
      problem={problem}
    >
      <p className={css.answer}>{step.answer}</p>
      <div className={css.foot}>
        <Main feature="train_got_it" disabled={busy} onClick={onDone}>
          {button}
        </Main>
      </div>
    </Stage>
  );
}

function Asked({
  question,
  object,
  busy,
  problem,
  back,
  onPick,
}: {
  question: PathQuestion;
  object: React.ReactNode;
  busy: string | null;
  problem: string | null;
  back: () => void;
  onPick: (choice: string) => void;
}) {
  return (
    <Stage
      screen={`ask:${question.key}`}
      title={<span className={css.asks}>{question.question}</span>}
      object={object}
      tight
      onBack={back}
      problem={problem}
    >
      <ul className={page.answers} aria-label="Pick what is right">
        {question.options.map((option) => (
          <li key={option.id}>
            <button
              data-sx-feature="train_pick"
              type="button"
              className={page.answer}
              aria-busy={busy === option.id || undefined}
              disabled={busy !== null}
              onClick={(event) => {
                // The second tap of a double tap would answer the next one.
                if (event.detail < 2) onPick(option.id);
              }}
            >
              {option.text}
            </button>
          </li>
        ))}
      </ul>
    </Stage>
  );
}

function Told({
  question,
  object,
  back,
  onNext,
}: {
  question: PathQuestion;
  object: React.ReactNode;
  back: () => void;
  onNext: () => void;
}) {
  const result = question.result!;
  const picked = question.options.find(({ id }) => id === result.picked)?.text;
  return (
    <Stage
      screen={`told:${question.key}:${result.right}`}
      title={result.right ? "That’s right" : "Not this one"}
      object={object}
      tight
      onBack={back}
    >
      {result.right ? (
        <p className={page.fits}>
          <Check size={20} strokeWidth={2.6} aria-hidden="true" />
          <span>{picked}</span>
        </p>
      ) : (
        <p className={page.yours}>
          <strong>You picked</strong>
          {picked}
        </p>
      )}
      <div className={css.says}>
        <strong>Your founder says</strong>
        <p className={css.answer}>{result.answer}</p>
      </div>
      <div className={flow.foot}>
        <Main feature="train_next" onClick={onNext}>
          Next
        </Main>
      </div>
    </Stage>
  );
}
