"use client";

/**
 * Where the owner switched the training on: what an admin or a file brought
 * waits here for a yes, and the team keeps the answer it has until then. A
 * topic is approved as a whole only after its list was opened. A file shows
 * first what it would bring, and lands as drafts.
 */
import {
  Check,
  ChevronDown,
  ChevronRight,
  FileUp,
  GraduationCap,
  ListChecks,
  Lock,
  PencilLine,
} from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { OnlyYou, said } from "./brain-home";
import { LastDay, longDay } from "./brain-last-day";
import { useTall } from "./brain-voice";
import {
  MAX_ANSWER,
  MAX_FILE,
  MAX_QUESTION,
  keepFile,
  leaveOut,
  lookAtFile,
  pickApprovers,
  readReview,
  sayYes,
  type Changed,
  type FileLook,
  type Placed,
  type Review,
  type Waiting,
  type Yes,
} from "./founders-brain-client";
import { dayOfTime } from "./practice/say";
import styles from "./founders-brain.module.css";
import css from "./brain-yes.module.css";

const few = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

/** The brain's doors to what waits, to a file, and to a new seller's days. */
export function YesDoors({
  yes,
  onYes,
  onFile,
  onTrain,
}: {
  /** Null while the training is off: then only its own door stands here. */
  yes: Yes | null;
  onYes: () => void;
  onFile: () => void;
  onTrain: () => void;
}) {
  const doors: [string, ReactNode, string, string | null, () => void][] = [
    ...(yes
      ? ([
          [
            "yes",
            <ListChecks key="i" size={22} aria-hidden="true" />,
            yes.approves ? "Say yes to answers" : "Waits for a yes",
            yes.waiting ? String(yes.waiting) : null,
            onYes,
          ],
          [
            "file",
            <FileUp key="i" size={22} aria-hidden="true" />,
            "Add answers from a file",
            null,
            onFile,
          ],
        ] as [string, ReactNode, string, string | null, () => void][])
      : []),
    [
      "train",
      <GraduationCap key="i" size={22} aria-hidden="true" />,
      "Train new sellers",
      null,
      onTrain,
    ],
  ];
  return (
    <section
      className={`${styles.themes} ${css.doors}`}
      aria-label="Answers and training"
    >
      <ul>
        {doors.map(([key, icon, name, count, open]) => (
          <li key={key}>
            <button
              data-sx-feature={`brain_door_${key}`}
              type="button"
              onClick={open}
            >
              {icon}
              <strong>{name}</strong>
              <span>{count}</span>
              <ChevronRight size={18} aria-hidden="true" />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

const byTopic = (items: readonly Waiting[]) => {
  const topics = new Map<string, Waiting[]>();
  for (const item of items) {
    const name = item.topic || "Without a topic";
    topics.set(name, [...(topics.get(name) ?? []), item]);
  }
  return [...topics];
};

/** What waits, topic by topic. */
export function YesList({
  owner,
  onChanged,
}: {
  owner: boolean;
  /** The brain is read again after a yes. */
  onChanged: () => void;
}) {
  const [review, setReview] = useState<Review | null>(null);
  const [failed, setFailed] = useState("");
  const [round, setRound] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    let live = true;
    readReview().then(
      (next) => live && setReview(next),
      (problem: unknown) => live && setFailed(said(problem)),
    );
    return () => {
      live = false;
    };
  }, [round]);
  const ready = review !== null;
  useEffect(() => {
    if (ready) heading.current?.focus({ preventScroll: true });
  }, [ready]);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState("");
  const work = async (tag: string, save: () => Promise<Review>) => {
    if (busy) return;
    setBusy(tag);
    setProblem("");
    try {
      setReview(await save());
      onChanged();
    } catch (error) {
      setProblem(said(error));
      // Somebody else was quicker, or the words are newer: show what is there.
      readReview()
        .then(setReview)
        .catch(() => {});
    } finally {
      setBusy(null);
    }
  };
  if (!review)
    return failed ? (
      <section className={styles.words}>
        <h1>{failed}</h1>
        <button
          data-sx-feature="brain_yes_try_again"
          type="button"
          className={styles.primary}
          onClick={() => {
            setFailed("");
            setRound((now) => now + 1);
          }}
        >
          Try again
        </button>
      </section>
    ) : (
      <div className={styles.ghost} aria-busy="true">
        <i />
        <i />
        <i />
      </div>
    );
  const topics = byTopic(review.items);
  const only = topics.length === 1 ? topics[0][0] : null;
  return (
    <section className={`${styles.words} ${css.list}`}>
      <h1 ref={heading} tabIndex={-1}>
        {review.items.length
          ? `${few(review.items.length, "answer")} ${review.items.length === 1 ? "waits" : "wait"} for a yes`
          : "Nothing waits for a yes"}
      </h1>
      <p className={styles.lead}>
        {review.items.length
          ? review.approves
            ? "Until then your team keeps the answers it has."
            : "Your owner says yes. Until then your team keeps the answers it has."
          : "What an admin writes or a file brings shows here first."}
      </p>
      {problem ? (
        <p className={styles.fieldError} role="alert">
          {problem}
        </p>
      ) : null}
      {topics.map(([topic, items]) => {
        const shown = (open ?? only) === topic;
        return (
          <section key={topic} className={css.topic}>
            <button
              data-sx-feature="brain_yes_topic"
              type="button"
              className={css.name}
              aria-expanded={shown}
              onClick={() => setOpen(shown ? "" : topic)}
            >
              <strong>{topic}</strong>
              <span>{items.length}</span>
              <ChevronDown size={18} aria-hidden="true" />
            </button>
            {shown ? (
              <>
                <ul className={css.cards}>
                  {items.map((item) => (
                    <li key={item.key}>
                      <Card
                        key={item.seen}
                        item={item}
                        approves={review.approves}
                        busy={busy !== null}
                        onYes={(change) =>
                          work(item.key, () => sayYes([item], change))
                        }
                        onLeave={(other) =>
                          work(item.key, () => leaveOut(other ?? item))
                        }
                        onBoth={() =>
                          work(item.key, () => sayYes([item], undefined, true))
                        }
                      />
                    </li>
                  ))}
                </ul>
                {review.approves && items.length > 1 ? (
                  <button
                    data-sx-feature="brain_yes_whole_topic"
                    type="button"
                    className={css.whole}
                    disabled={busy !== null}
                    onClick={() => void work(topic, () => sayYes(items))}
                  >
                    <Check size={20} aria-hidden="true" />
                    {busy === topic
                      ? "Saving"
                      : `Approve all ${items.length} in this topic`}
                  </button>
                ) : null}
              </>
            ) : null}
          </section>
        );
      })}
      {owner && review.approvers.length ? (
        <>
          <h2>Who else may say yes</h2>
          <ul className={css.people}>
            {review.approvers.map((person) => (
              <li key={person.id}>
                <button
                  data-sx-feature="brain_yes_approver"
                  type="button"
                  role="switch"
                  aria-checked={person.on}
                  className={styles.only}
                  disabled={busy !== null}
                  onClick={() =>
                    void work(person.id, () =>
                      pickApprovers(
                        review.approvers
                          .filter(({ id, on }) => (id === person.id ? !on : on))
                          .map(({ id }) => id),
                      ),
                    )
                  }
                >
                  <Check size={18} aria-hidden="true" />
                  <span>
                    {person.name}
                    <small>
                      {person.on
                        ? "Their answers go out at once"
                        : "Their answers wait for you"}
                    </small>
                  </span>
                  <i aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}

const fromWhere = (item: Waiting) =>
  item.live
    ? "Your team has it already"
    : `${item.file ? "From a file" : (item.by ?? "A teammate")}, ${dayOfTime(item.at)}`;

function Card({
  item,
  approves,
  busy,
  onYes,
  onLeave,
  onBoth,
}: {
  item: Waiting;
  approves: boolean;
  busy: boolean;
  onYes: (change?: Changed) => void;
  /** This one, or the one beside it, is put away. */
  onLeave: (other?: { key: string; seen: string }) => void;
  onBoth: () => void;
}) {
  const [away, setAway] = useState<string | null>(null);
  const beside = item.beside ?? [];
  const [changing, setChanging] = useState(false);
  const [sure, setSure] = useState(false);
  if (changing)
    return (
      <ChangeCard
        item={item}
        busy={busy}
        onSave={onYes}
        onBack={() => setChanging(false)}
      />
    );
  return (
    <article className={css.card}>
      <small>{fromWhere(item)}</small>
      <h3>{item.question}</h3>
      {item.old && item.old.answer !== item.answer ? (
        <p className={css.was}>
          <b>Now</b>
          {item.old.answer}
        </p>
      ) : null}
      <p className={css.new}>
        {item.old ? <b>New</b> : null}
        {item.answer}
      </p>
      {beside.map((other) => (
        <div key={other.key} className={css.beside}>
          <b>Another price, {`${other.by}, ${dayOfTime(other.at)}`}</b>
          <strong>{other.question}</strong>
          <p>{other.answer}</p>
          {approves ? (
            <button
              data-sx-feature="brain_yes_other_away"
              type="button"
              data-sure={away === other.key || undefined}
              disabled={busy}
              onClick={() =>
                away === other.key ? onLeave(other) : setAway(other.key)
              }
            >
              {away === other.key ? "Yes, put it away" : "Put this one away"}
            </button>
          ) : null}
        </div>
      ))}
      {item.owner_only || item.last_day ? (
        <p className={css.marks}>
          {item.owner_only ? (
            <span>
              <Lock size={14} aria-hidden="true" />
              Only owners and admins
            </span>
          ) : null}
          {item.last_day ? <span>Until {longDay(item.last_day)}</span> : null}
        </p>
      ) : null}
      {approves ? (
        <div className={css.acts}>
          <button
            data-sx-feature={
              beside.length ? "brain_yes_both" : "brain_yes_approve"
            }
            type="button"
            className={css.yes}
            disabled={busy}
            onClick={() => (beside.length ? onBoth() : onYes())}
          >
            <Check size={18} aria-hidden="true" />
            {beside.length ? "Both are right" : "Approve"}
          </button>
          <button
            data-sx-feature="brain_yes_change"
            type="button"
            disabled={busy}
            onClick={() => setChanging(true)}
          >
            <PencilLine size={18} aria-hidden="true" />
            Change
          </button>
          <button
            data-sx-feature="brain_yes_leave_out"
            type="button"
            data-sure={sure || undefined}
            disabled={busy}
            onClick={() => (sure ? onLeave() : setSure(true))}
          >
            {sure ? "Yes, leave out" : "Leave out"}
          </button>
        </div>
      ) : null}
    </article>
  );
}

function ChangeCard({
  item,
  busy,
  onSave,
  onBack,
}: {
  item: Waiting;
  busy: boolean;
  onSave: (change: Changed) => void;
  onBack: () => void;
}) {
  const [question, setQuestion] = useState(item.question);
  const [answer, setAnswer] = useState(item.answer);
  const [hidden, setHidden] = useState(item.owner_only);
  const [day, setDay] = useState(item.last_day);
  const questionField = useTall(question);
  const answerField = useTall(answer);
  const id = useId();
  const own = item.kind === "own";
  return (
    <form
      className={css.card}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (busy || !answer.trim() || !question.trim()) return;
        onSave({
          ...(own ? { question: question.trim() } : {}),
          answer: answer.trim(),
          owner_only: hidden,
          last_day: day,
        });
      }}
    >
      {own ? (
        <>
          <label htmlFor={`${id}q`}>Question</label>
          <textarea
            ref={questionField}
            id={`${id}q`}
            rows={1}
            maxLength={MAX_QUESTION}
            value={question}
            onChange={(event) =>
              setQuestion(event.target.value.replace(/\s*\n\s*/g, " "))
            }
          />
        </>
      ) : (
        <h3>{item.question}</h3>
      )}
      <label htmlFor={`${id}a`}>Answer</label>
      <textarea
        ref={answerField}
        id={`${id}a`}
        rows={2}
        maxLength={MAX_ANSWER}
        value={answer}
        onChange={(event) => setAnswer(event.target.value)}
      />
      <OnlyYou on={hidden} disabled={busy} onChange={setHidden} />
      <LastDay day={day} disabled={busy} onChange={setDay} />
      <div className={css.acts}>
        <button
          data-sx-feature="brain_yes_change_save"
          type="submit"
          className={css.yes}
          disabled={busy || !answer.trim() || !question.trim()}
        >
          <Check size={18} aria-hidden="true" />
          Approve this
        </button>
        <button
          data-sx-feature="brain_yes_change_back"
          type="button"
          disabled={busy}
          onClick={onBack}
        >
          Back
        </button>
      </div>
    </form>
  );
}

function Found({ name, items }: { name: string; items: readonly Placed[] }) {
  if (!items.length) return null;
  return (
    <details className={css.found}>
      <summary>
        <strong>{name}</strong>
        <span>{items.length}</span>
        <ChevronDown size={18} aria-hidden="true" />
      </summary>
      <ul>
        {items.map((item, at) => (
          <li key={at}>
            <b>{item.question}</b>
            {item.old ? <del>{item.old}</del> : null}
            <span>{item.answer}</span>
            {item.owner_only || item.last_day ? (
              <small>
                {[
                  item.owner_only ? "Only owners and admins" : null,
                  item.last_day ? `Until ${longDay(item.last_day)}` : null,
                ]
                  .filter(Boolean)
                  .join(", ")}
              </small>
            ) : null}
          </li>
        ))}
      </ul>
    </details>
  );
}

/** "Add from a file": what it holds first, then "Keep as drafts". */
export function FromFile({
  onKept,
}: {
  /** They wait for a yes now. */
  onKept: () => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [look, setLook] = useState<FileLook | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, [look]);
  const pick = async (next: File | undefined) => {
    if (!next) return;
    setProblem("");
    setLook(null);
    if (next.size > MAX_FILE) {
      setProblem("This file is larger than 2 MB. Split it and add the parts.");
      return;
    }
    setFile(next);
    setBusy(true);
    try {
      setLook(await lookAtFile(next));
    } catch (error) {
      setProblem(said(error));
    } finally {
      setBusy(false);
    }
  };
  const brings = look ? look.new.length + look.changed.length : 0;
  const choose = (words: string, main: boolean) => (
    <label
      className={`${main ? styles.primary : styles.secondary} ${css.choose}`}
      data-busy={busy || undefined}
    >
      <FileUp size={18} aria-hidden="true" />
      {words}
      <input
        data-sx-feature="brain_file_choose"
        type="file"
        accept=".csv,.xlsx,.json"
        disabled={busy}
        onChange={(event) => {
          void pick(event.target.files?.[0]);
          event.target.value = "";
        }}
      />
    </label>
  );
  return (
    <section className={`${styles.words} ${css.list}`}>
      <h1 ref={heading} tabIndex={-1}>
        {look
          ? brings
            ? `${few(brings, "answer")} to add`
            : "Nothing new in this file"
          : "Add answers from a file"}
      </h1>
      {look ? (
        <>
          <p className={styles.lead}>{file?.name}</p>
          <Found name="New" items={look.new} />
          <Found name="Changed" items={look.changed} />
          {look.same ? (
            <p className={css.count}>
              <strong>Same as now</strong>
              <span>{look.same}</span>
            </p>
          ) : null}
          {look.stays ? (
            <p className={css.count}>
              <strong>
                Stay as they are
                <small>You changed, removed or left them out here</small>
              </strong>
              <span>{look.stays}</span>
            </p>
          ) : null}
          {look.unread.length ? (
            <details className={css.found} open>
              <summary>
                <strong>Could not be read</strong>
                <span>{look.unread.length}</span>
                <ChevronDown size={18} aria-hidden="true" />
              </summary>
              <ul>
                {look.unread.map(({ line, why }) => (
                  <li key={`${line}:${why}`}>
                    <b>
                      {/\.json$/i.test(file?.name ?? "") ? "Answer" : "Line"}{" "}
                      {line}
                    </b>
                    <span>{why}</span>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </>
      ) : (
        <>
          <p className={styles.lead}>
            A sheet (CSV or Excel) with these columns. Nothing is saved before
            you have seen what it brings.
          </p>
          <dl className={css.columns}>
            <div>
              <dt>Topic</dt>
              <dd>Price</dd>
            </div>
            <div>
              <dt>Question</dt>
              <dd>How long is a quotation good?</dd>
            </div>
            <div>
              <dt>Answer</dt>
              <dd>Fifteen days.</dd>
            </div>
            <div>
              <dt>Who may see it</dt>
              <dd>Team, or Owner only</dd>
            </div>
            <div>
              <dt>Last day</dt>
              <dd>31/01/2027, or empty</dd>
            </div>
          </dl>
        </>
      )}
      {problem ? (
        <p className={styles.fieldError} role="alert">
          {problem}
        </p>
      ) : null}
      <div className={css.sends}>
        {look && brings && file ? (
          <button
            data-sx-feature="brain_file_keep"
            type="button"
            className={styles.primary}
            disabled={busy}
            onClick={() => {
              setBusy(true);
              setProblem("");
              keepFile(file).then(
                () => onKept(),
                (error: unknown) => {
                  setBusy(false);
                  setProblem(said(error));
                },
              );
            }}
          >
            Keep as {brings === 1 ? "a draft" : "drafts"}
          </button>
        ) : null}
        {choose(
          busy ? "One moment" : look ? "Another file" : "Choose a file",
          !look || !brings,
        )}
      </div>
      {look && brings ? (
        <p className={styles.lead}>
          Your team gets them after a yes, not before.
        </p>
      ) : null}
    </section>
  );
}
