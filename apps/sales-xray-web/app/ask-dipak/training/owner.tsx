"use client";

/**
 * The owner's side of a new seller's seven days: who learns and how far they
 * are, the days made from approved answers, their questions, and who may call.
 * An admin the owner lets say yes arranges the days too; other admins only
 * look. The days are changed here first and go to the team with Save.
 */
import {
  ArrowDown,
  ArrowUp,
  ChevronRight,
  CircleHelp,
  Lock,
  Plus,
  Star,
} from "lucide-react";
import Link from "next/link";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { SaySwitches } from "../../leads/say/say-switches";
import { PersonAvatar } from "../../people/person-avatar";
import { useBackClose } from "../../ui/back-close";
import { Breadcrumb } from "../bits";
import { go } from "../nav";
import { dayOfTime, firstName } from "../practice/say";
import { readBuyers, type CompanyBuyers } from "../practice/company-buyers";
import { useRead } from "../practice/stage";
import { Problem, useWork, Words } from "./bits";
import { BuyerPart, BuyersPart } from "./buyers";
import {
  dropQuestion,
  letCall,
  readManaged,
  savePlan,
  saveQuestion,
  startPerson,
  stopPerson,
  switchTraining,
  type Managed,
  type Standing,
  type Trainee,
} from "./client";
import { Mark } from "./seller";
import css from "./training.module.css";

type At =
  | Readonly<{ kind: "home" }>
  | Readonly<{ kind: "start" }>
  | Readonly<{ kind: "person"; id: string }>
  | Readonly<{ kind: "day"; day: number }>
  | Readonly<{ kind: "question"; key: string }>
  | Readonly<{ kind: "buyers" }>
  /** A buyer that stands, one of ours to begin with, or a new one. */
  | Readonly<{ kind: "buyer"; id?: string; starter?: string }>;

/** The days as they are being changed, before Save. */
export type Plan = Readonly<{
  days: readonly Readonly<{ title: string; steps: readonly string[] }>[];
  must: readonly string[];
}>;
export const planOf = (data: Managed): Plan => ({
  days: data.days.map(({ title, steps }) => ({ title, steps })),
  must: data.must,
});

/** An answer to another place: `day` counts from 1, null takes it out. */
export function moveStep(
  plan: Plan,
  key: string,
  day: number | null,
  place = Infinity,
): Plan {
  const days = plan.days.map((one, at) => {
    const steps = one.steps.filter((step) => step !== key);
    if (at + 1 !== day) return { ...one, steps };
    const to = Math.max(0, Math.min(place, steps.length));
    return { ...one, steps: [...steps.slice(0, to), key, ...steps.slice(to)] };
  });
  return {
    days,
    must: day === null ? plan.must.filter((one) => one !== key) : plan.must,
  };
}

const few = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

const RESTS = {
  gone: "Put away. Nobody meets it here.",
  ended: "Its last day is over",
  owner_only: "Only you see it now",
  no_yes: "Waits for a yes",
} as const;

export function OwnerTraining({
  who,
  standing,
  back,
  to,
  onStanding,
}: {
  who: string;
  standing: Standing;
  back: () => void;
  to: string;
  onStanding: (next: Standing) => void;
}) {
  const [trail, setTrail] = useState<readonly At[]>([{ kind: "home" }]);
  const at = trail[trail.length - 1];
  const deeper = trail.length > 1;
  const close = useCallback(
    () => setTrail((now) => (now.length > 1 ? now.slice(0, -1) : now)),
    [],
  );
  useBackClose(deeper, close);
  const names: Record<At["kind"], string> = {
    home: "Training",
    start: "Training",
    person: "In training",
    day: at.kind === "day" ? `Day ${at.day}` : "",
    question: "Question",
    buyers: "Buyers",
    buyer: "A buyer",
  };
  const top = useRef<HTMLDivElement>(null);
  const place = JSON.stringify(at);
  const placed = useRef(place);
  useEffect(() => {
    if (placed.current === place) return;
    placed.current = place;
    top.current?.scrollIntoView?.({ block: "start" });
    top.current
      ?.querySelector<HTMLElement>("h1")
      ?.focus({ preventScroll: true });
  }, [place]);
  return (
    <div className={css.screen} ref={top}>
      <div className={css.top}>
        <Breadcrumb onBack={deeper ? close : back} title={names[at.kind]}>
          {deeper ? names[trail[trail.length - 2].kind] : to}
        </Breadcrumb>
      </div>
      {standing.on ? (
        <Managing
          who={who}
          at={at}
          canSwitch={Boolean(standing.can_switch)}
          open={(next) => setTrail((now) => [...now, next])}
          close={close}
          onStanding={onStanding}
        />
      ) : (
        <SwitchOn onStanding={onStanding} />
      )}
    </div>
  );
}

/** What switching it on means, in three lines. */
function SwitchOn({ onStanding }: { onStanding: (next: Standing) => void }) {
  const { busy, problem, run } = useWork();
  return (
    <section className={css.part}>
      <h1 tabIndex={-1}>Train a new seller from your own answers</h1>
      <ol className={css.three}>
        <li>
          <Mark done={false}>1</Mark>
          <span>
            Your team hears an answer after your yes. What an admin or a file
            brings waits for you.
          </span>
        </li>
        <li>
          <Mark done={false}>2</Mark>
          <span>
            Your answers become seven short days, with a few questions each.
          </span>
        </li>
        <li>
          <Mark done={false}>3</Mark>
          <span>You see who is ready, and you say who may call.</span>
        </li>
      </ol>
      <Problem words={problem} />
      <button
        data-sx-feature="train_switch_on"
        type="button"
        className={css.primary}
        disabled={busy}
        onClick={() =>
          void run(async () => onStanding(await switchTraining(true)))
        }
      >
        Turn it on
      </button>
      <p className={css.lead}>
        Nobody starts by themselves. You can turn it off again.
      </p>
    </section>
  );
}

function Managing({
  who,
  at,
  canSwitch,
  open,
  close,
  onStanding,
}: {
  who: string;
  at: At;
  canSwitch: boolean;
  open: (next: At) => void;
  close: () => void;
  onStanding: (next: Standing) => void;
}) {
  const { data, problem, again, set } = useRead(
    `${who}:train-managed`,
    readManaged,
  );
  const cards = useRead(`${who}:buyers`, readBuyers);
  const [plan, setPlan] = useState<Plan | null>(null);
  const work = useWork();
  if (!data)
    return problem ? (
      <section className={css.part}>
        <h1 tabIndex={-1}>{problem.message}</h1>
        <button
          data-sx-feature="train_try_again"
          type="button"
          className={css.primary}
          onClick={() => again()}
        >
          Try again
        </button>
      </section>
    ) : (
      <div className={css.ghost} aria-busy="true">
        <span className={css.heard} role="status">
          Opening
        </span>
        <i />
        <i />
        <i />
        <i />
      </div>
    );
  const now = plan ?? planOf(data);
  const change = data.approves ? setPlan : null;
  const save = () =>
    work.run(async () => {
      set(await savePlan(data.version, now.days, now.must));
      setPlan(null);
    });
  const bar =
    data.approves && (plan !== null || !data.version) ? (
      <SaveBar
        busy={work.busy}
        problem={work.problem}
        first={!data.version && !plan}
        onSave={() => void save()}
        onUndo={plan ? () => setPlan(null) : null}
      />
    ) : null;

  switch (at.kind) {
    case "home":
      return (
        <>
          <Home
            data={data}
            plan={now}
            buyers={cards.data}
            open={open}
            onOff={
              canSwitch
                ? () =>
                    work.run(async () =>
                      onStanding(await switchTraining(false)),
                    )
                : null
            }
          />
          {bar ?? <Problem words={work.problem} />}
        </>
      );
    case "start":
      return (
        <Start
          data={data}
          onStart={async (id) => {
            set(await startPerson(id));
            close();
          }}
        />
      );
    case "person": {
      const person = data.people.find(({ id }) => id === at.id);
      return person ? (
        <Person
          person={person}
          owner={data.owner}
          onCall={async (on) => set(await letCall(person.id, on))}
          onStop={async () => {
            set(await stopPerson(person.id));
            close();
          }}
        />
      ) : null;
    }
    case "day":
      return (
        <>
          <DayPart
            data={data}
            plan={now}
            day={at.day}
            onChange={change}
            open={open}
          />
          {bar}
        </>
      );
    case "buyers":
      return cards.data ? <BuyersPart data={cards.data} open={open} /> : null;
    case "buyer":
      return cards.data ? (
        <BuyerPart
          data={cards.data}
          at={at}
          onDone={(next) => {
            cards.set(next);
            close();
          }}
        />
      ) : null;
    case "question":
      return (
        <QuestionPart
          key={at.key}
          data={data}
          at={at.key}
          onSave={async (written) => {
            set(await saveQuestion(at.key, written));
            close();
          }}
          onDrop={async () => {
            set(await dropQuestion(at.key));
            close();
          }}
        />
      );
  }
}

function SaveBar({
  busy,
  problem,
  first,
  onSave,
  onUndo,
}: {
  busy: boolean;
  problem: string | null;
  first: boolean;
  onSave: () => void;
  onUndo: (() => void) | null;
}) {
  return (
    <div className={css.bar}>
      <Problem words={problem} />
      <div>
        {onUndo ? (
          <button
            data-sx-feature="train_plan_undo"
            type="button"
            className={css.secondary}
            disabled={busy}
            onClick={onUndo}
          >
            Undo
          </button>
        ) : null}
        <button
          data-sx-feature="train_plan_save"
          type="button"
          className={css.primary}
          disabled={busy}
          onClick={onSave}
        >
          {first ? "These days are good" : "Save the days"}
        </button>
      </div>
    </div>
  );
}

/** Where somebody stands, in one line. */
export function standsAt(person: Trainee): string {
  if (person.state === "ready")
    return person.calling ? "Ready, and calling" : "Ready. You say when.";
  if (person.new.length) {
    const learn =
      person.new.length === 1
        ? "1 new answer to learn"
        : `${person.new.length} new answers to learn`;
    return person.calling ? `Calling, with ${learn}` : learn;
  }
  if (person.state === "early")
    return `Let through early, on day\u00a0${person.day}`;
  return person.last
    ? `Learning, on day\u00a0${person.day}`
    : "Not started yet";
}

function Home({
  data,
  plan,
  buyers,
  open,
  onOff,
}: {
  data: Managed;
  plan: Plan;
  /** Null until they are read, and on an older server. */
  buyers: CompanyBuyers | null;
  open: (next: At) => void;
  onOff: (() => Promise<boolean>) | null;
}) {
  const [sure, setSure] = useState(false);
  const empty = Object.keys(data.facts).length === 0;
  // Sellers must know it, and nobody is asked it until the owner looks at it.
  const changed = data.must.filter((key) => data.checks[key]?.rests);
  return (
    <section className={css.part}>
      <h1 tabIndex={-1}>Train new sellers</h1>
      {data.waiting ? (
        <Link
          data-sx-feature="train_open_waiting"
          className={css.waits}
          href="/ask-dipak?view=brain&ask=yes"
        >
          <span>
            {data.waiting === 1
              ? "1 answer waits for a yes"
              : `${data.waiting} answers wait for a yes`}
          </span>
          <ChevronRight size={18} aria-hidden="true" />
        </Link>
      ) : null}
      {changed.length ? (
        <button
          data-sx-feature="train_open_changed_question"
          type="button"
          className={css.waits}
          onClick={() => open({ kind: "question", key: changed[0] })}
        >
          <span>
            {changed.length === 1
              ? "1 must-know changed. Look at its question."
              : `${changed.length} must-knows changed. Look at their questions.`}
          </span>
          <ChevronRight size={18} aria-hidden="true" />
        </button>
      ) : null}
      <h2>In training</h2>
      {data.people.length ? (
        <ul className={css.rows}>
          {data.people.map((person) => (
            <li key={person.id}>
              <button
                data-sx-feature="train_open_person"
                type="button"
                className={css.row}
                onClick={() => open({ kind: "person", id: person.id })}
              >
                <PersonAvatar
                  personId={person.id}
                  name={person.name}
                  size={38}
                />
                <span>
                  <strong>{person.name}</strong>
                  <small data-ready={person.state === "ready" || undefined}>
                    {standsAt(person)}
                  </small>
                </span>
                <ChevronRight size={18} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className={css.lead}>
          Nobody yet.
          {data.owner && !data.version ? " Save the days below first." : ""}
        </p>
      )}
      {data.owner && data.version ? (
        <button
          data-sx-feature="train_start_somebody"
          type="button"
          className={css.add}
          onClick={() => open({ kind: "start" })}
        >
          <Plus size={20} aria-hidden="true" />
          Start somebody
        </button>
      ) : null}
      <h2>The seven days</h2>
      {empty ? (
        <p className={css.lead}>
          They fill up with answers that have your yes. There is none yet.
        </p>
      ) : data.short ? (
        <p className={css.lead}>
          {`${few(data.short, "more question")} and the first check is there. Without a check nobody becomes ready.`}
        </p>
      ) : null}
      <ul className={css.rows}>
        {plan.days.map((day, at) => {
          const live = day.steps.filter((key) => data.facts[key]);
          const asks = live.filter(
            (key) => data.checks[key] && !data.checks[key].rests,
          );
          return (
            <li key={at}>
              <button
                data-sx-feature="train_open_plan_day"
                type="button"
                className={css.row}
                onClick={() => open({ kind: "day", day: at + 1 })}
              >
                <Mark done={false}>{at + 1}</Mark>
                <span>
                  <strong>{day.title}</strong>
                  <small data-needs={!live.length || undefined}>
                    {live.length
                      ? `${few(live.length, "answer")}, ${asks.length ? few(asks.length, "question") : "no question yet"}`
                      : "Needs your answers"}
                  </small>
                </span>
                <ChevronRight size={18} aria-hidden="true" />
              </button>
            </li>
          );
        })}
      </ul>
      {buyers?.on ? (
        <>
          <h2>Practice</h2>
          <ul className={css.rows}>
            <li>
              <button
                data-sx-feature="train_open_buyers"
                type="button"
                className={css.row}
                onClick={() => open({ kind: "buyers" })}
              >
                <span>
                  <strong>Buyers to practise with</strong>
                  <small data-needs={!buyers.buyers?.length || undefined}>
                    {buyers.buyers?.length
                      ? few(buyers.buyers.length, "buyer")
                      : "None yet. Five are ready to look at."}
                  </small>
                </span>
                <ChevronRight size={18} aria-hidden="true" />
              </button>
            </li>
          </ul>
        </>
      ) : null}
      {onOff ? <SaySwitches /> : null}
      {onOff ? (
        <button
          data-sx-feature="train_switch_off"
          type="button"
          className={css.quiet}
          data-sure={sure || undefined}
          onClick={() => (sure ? void onOff() : setSure(true))}
        >
          {sure
            ? "Yes, turn it off. Nobody is held back from calling then."
            : "Turn training off"}
        </button>
      ) : null}
    </section>
  );
}

function Start({
  data,
  onStart,
}: {
  data: Managed;
  onStart: (id: string) => Promise<void>;
}) {
  const { busy, problem, run } = useWork();
  return (
    <section className={css.part}>
      <h1 tabIndex={-1}>Who starts?</h1>
      <p className={css.lead}>
        They get the seven days at once. “Start calling” stays closed until you
        say so. They can still call from a lead’s own page.
      </p>
      <Problem words={problem} />
      {data.team.length ? (
        <ul className={css.rows}>
          {data.team.map((person) => (
            <li key={person.id}>
              <button
                data-sx-feature="train_start_person"
                type="button"
                className={css.row}
                disabled={busy}
                onClick={() => void run(() => onStart(person.id))}
              >
                <PersonAvatar
                  personId={person.id}
                  name={person.name}
                  size={38}
                />
                <span>
                  <strong>{person.name}</strong>
                </span>
                <Plus size={20} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <Link
          data-sx-feature="train_add_seller"
          className={css.primary}
          href="/settings/team"
        >
          Add a seller to your team
        </Link>
      )}
    </section>
  );
}

function Person({
  person,
  owner,
  onCall,
  onStop,
}: {
  person: Trainee;
  owner: boolean;
  onCall: (on: boolean) => Promise<void>;
  onStop: () => Promise<void>;
}) {
  const [sure, setSure] = useState<"call" | "stop" | null>(null);
  const { busy, problem, run } = useWork();
  const name = firstName(person.name);
  const { calling } = person;
  const facts: [string, ReactNode, readonly string[]][] = [
    ["Answers read", `${person.steps_done} of ${person.steps}`, []],
    [
      "Must know, answered right",
      `${person.must_right} of ${person.must}`,
      person.missing,
    ],
    [
      "Right the first time",
      `${person.first_try} of ${person.asked}`,
      person.wrong_first,
    ],
  ];
  return (
    <section className={css.part}>
      <header className={css.who}>
        <PersonAvatar personId={person.id} name={person.name} size={56} />
        <div>
          <h1 tabIndex={-1}>{person.name}</h1>
          <p>{standsAt(person)}</p>
        </div>
      </header>
      {calling ? (
        <p className={css.lead}>
          {`${calling.by} let ${name} call ${dayOfTime(calling.at)}${calling.early ? ", before ready" : ""}.`}
        </p>
      ) : null}
      {person.ready_at ? (
        <p className={css.lead}>Ready since {dayOfTime(person.ready_at)}.</p>
      ) : null}
      <dl className={css.facts}>
        {facts.map(([label, value, list]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
            {list.length ? (
              <dd className={css.which}>
                <ul>
                  {list.map((question) => (
                    <li key={question}>{question}</li>
                  ))}
                </ul>
              </dd>
            ) : null}
          </div>
        ))}
        {person.last ? (
          <div>
            <dt>Last here</dt>
            <dd>{dayOfTime(person.last)}</dd>
          </div>
        ) : null}
      </dl>
      <Problem words={problem} />
      {owner ? (
        <>
          {sure === "call" ? (
            <p className={css.lead} role="status">
              {`${name} is not ready yet. The app remembers that you let them through early.`}
            </p>
          ) : null}
          <button
            data-sx-feature={calling ? "train_stop_calling" : "train_let_call"}
            type="button"
            className={calling ? css.secondary : css.primary}
            disabled={busy}
            onClick={() => {
              if (!calling && person.state === "learning" && sure !== "call")
                return setSure("call");
              setSure(null);
              void run(() => onCall(!calling));
            }}
          >
            {calling
              ? "Close calling again"
              : sure === "call"
                ? "Yes, let them call"
                : "Let them call"}
          </button>
          <button
            data-sx-feature="train_stop_person"
            type="button"
            className={css.quiet}
            data-sure={sure === "stop" || undefined}
            disabled={busy}
            onClick={() =>
              sure === "stop" ? void run(onStop) : setSure("stop")
            }
          >
            {sure === "stop"
              ? `Yes, end it. ${name} can call then.`
              : "End the training"}
          </button>
        </>
      ) : null}
    </section>
  );
}

function DayPart({
  data,
  plan,
  day,
  onChange,
  open,
}: {
  data: Managed;
  plan: Plan;
  day: number;
  /** Null for who only looks. */
  onChange: ((next: Plan) => void) | null;
  open: (next: At) => void;
}) {
  const here = plan.days[day - 1];
  const [shown, setShown] = useState<string | null>(null);
  const nameId = useId();
  const placed = useMemo(
    () => new Set(plan.days.flatMap(({ steps }) => steps)),
    [plan],
  );
  const spare = Object.keys(data.facts).filter((key) => !placed.has(key));
  // What fits this day stands first.
  const fits = [
    ...spare.filter((key) => data.facts[key].day === day),
    ...spare.filter((key) => data.facts[key].day !== day),
  ];
  const toggle = (key: string) =>
    onChange?.({
      ...plan,
      must: plan.must.includes(key)
        ? plan.must.filter((one) => one !== key)
        : [...plan.must, key],
    });
  return (
    <section className={css.part}>
      <h1 tabIndex={-1} className={onChange ? css.heard : undefined}>
        {here.title}
      </h1>
      {onChange ? (
        <div className={css.field}>
          <label htmlFor={nameId}>Day {day}</label>
          <input
            id={nameId}
            value={here.title}
            maxLength={60}
            autoComplete="off"
            onChange={(event) =>
              onChange({
                ...plan,
                days: plan.days.map((one, at) =>
                  at + 1 === day ? { ...one, title: event.target.value } : one,
                ),
              })
            }
          />
        </div>
      ) : null}
      {here.steps.length ? (
        <ul className={css.cards}>
          {here.steps.map((key, at) => {
            const fact = data.facts[key];
            const rest = data.rests[key];
            const must = plan.must.includes(key);
            const check = data.checks[key];
            const up = shown === key;
            return (
              <li key={key} className={css.card}>
                <button
                  data-sx-feature="train_plan_step"
                  type="button"
                  className={css.row}
                  aria-expanded={up}
                  onClick={() => setShown(up ? null : key)}
                >
                  <Mark done={false}>{at + 1}</Mark>
                  <span>
                    <strong>{fact?.question ?? rest?.question}</strong>
                    {fact ? (
                      <small data-needs={(must && !check) || undefined}>
                        {[
                          must ? "Must know" : null,
                          check
                            ? check.rests
                              ? "Look at its question again"
                              : null
                            : must
                              ? "write its question"
                              : "No question yet",
                        ]
                          .filter(Boolean)
                          .join(", ")}
                      </small>
                    ) : (
                      <small data-needs="">{RESTS[rest?.why ?? "gone"]}</small>
                    )}
                  </span>
                </button>
                {up ? (
                  <div className={css.more}>
                    {fact ? <p>{fact.answer}</p> : null}
                    {onChange ? (
                      <div className={css.tools}>
                        {fact ? (
                          <div>
                            <button
                              data-sx-feature="train_plan_must"
                              type="button"
                              aria-pressed={must}
                              onClick={() => {
                                toggle(key);
                                // One they must know has a question: write it now.
                                if (!must && !check)
                                  open({ kind: "question", key });
                              }}
                            >
                              <Star
                                size={18}
                                fill={must ? "currentColor" : "none"}
                                aria-hidden="true"
                              />
                              Must know
                            </button>
                            <button
                              data-sx-feature="train_plan_question"
                              type="button"
                              onClick={() => open({ kind: "question", key })}
                            >
                              <CircleHelp size={18} aria-hidden="true" />
                              {check ? "Its question" : "Add a question"}
                            </button>
                          </div>
                        ) : null}
                        <div>
                          <button
                            data-sx-feature="train_plan_up"
                            type="button"
                            aria-label="Up"
                            disabled={at === 0}
                            onClick={() =>
                              onChange(moveStep(plan, key, day, at - 1))
                            }
                          >
                            <ArrowUp size={18} aria-hidden="true" />
                          </button>
                          <button
                            data-sx-feature="train_plan_down"
                            type="button"
                            aria-label="Down"
                            disabled={at === here.steps.length - 1}
                            onClick={() =>
                              onChange(moveStep(plan, key, day, at + 1))
                            }
                          >
                            <ArrowDown size={18} aria-hidden="true" />
                          </button>
                          <label>
                            Day
                            <select
                              data-sx-feature="train_plan_to_day"
                              value={day}
                              onChange={(event) =>
                                onChange(
                                  moveStep(
                                    plan,
                                    key,
                                    Number(event.target.value),
                                  ),
                                )
                              }
                            >
                              {plan.days.map((_, index) => (
                                <option key={index} value={index + 1}>
                                  {index + 1}
                                </option>
                              ))}
                            </select>
                          </label>
                          <button
                            data-sx-feature="train_plan_take_out"
                            type="button"
                            onClick={() => onChange(moveStep(plan, key, null))}
                          >
                            Take out
                          </button>
                        </div>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <>
          <p className={css.lead}>
            This day needs your answers. We never fill it in for you.
          </p>
          <button
            data-sx-feature="train_answer_now"
            type="button"
            className={css.primary}
            onClick={() => go({ kind: "brain" })}
          >
            Answer now
          </button>
        </>
      )}
      {onChange && fits.length ? (
        <>
          <h2>Add an answer</h2>
          <ul className={css.rows}>
            {fits.map((key) => (
              <li key={key}>
                <button
                  data-sx-feature="train_plan_add"
                  type="button"
                  className={css.row}
                  onClick={() => onChange(moveStep(plan, key, day))}
                >
                  <span>
                    <strong>{data.facts[key].question}</strong>
                    <small>
                      Approved by {data.facts[key].by},{" "}
                      {dayOfTime(data.facts[key].at)}
                    </small>
                  </span>
                  <Plus size={20} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}

/** The question about one answer: written and marked right by a person. */
function QuestionPart({
  data,
  at,
  onSave,
  onDrop,
}: {
  data: Managed;
  at: string;
  onSave: (written: Parameters<typeof saveQuestion>[1]) => Promise<void>;
  onDrop: () => Promise<void>;
}) {
  const fact = data.facts[at];
  const before = data.checks[at];
  const [question, setQuestion] = useState(
    before?.question ?? fact?.question ?? "",
  );
  const [right, setRight] = useState(before?.right ?? "");
  const [wrong, setWrong] = useState<readonly string[]>(
    before ? [...before.wrong, "", ""].slice(0, 3) : ["", "", ""],
  );
  const { busy, problem, run } = useWork();
  if (!fact) return null;
  const others = wrong.map((one) => one.trim()).filter(Boolean);
  const ready = question.trim() && right.trim() && others.length >= 2;
  return (
    <form
      className={css.part}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (ready)
          void run(() =>
            onSave({
              question: question.trim(),
              right: right.trim(),
              wrong: others,
              words: fact.words,
            }),
          );
      }}
    >
      <h1 tabIndex={-1}>
        {before?.rests ? "The answer changed. Still right?" : "One question"}
      </h1>
      <div className={css.quote}>
        <strong>{fact.question}</strong>
        <p>{fact.answer}</p>
      </div>
      <Words
        label="Question"
        value={question}
        most={300}
        onChange={setQuestion}
      />
      <Words
        label="The right answer"
        value={right}
        most={160}
        onChange={setRight}
      />
      {wrong.map((one, index) => (
        <Words
          key={index}
          label={index < 2 ? "A wrong one" : "One more wrong one, if you like"}
          value={one}
          most={160}
          onChange={(next) =>
            setWrong(wrong.map((old, place) => (place === index ? next : old)))
          }
        />
      ))}
      <p className={css.lead}>
        <Lock size={16} aria-hidden="true" />
        Only these words are used. Nothing is made up.
      </p>
      <Problem words={problem} />
      <button
        data-sx-feature="train_question_save"
        type="submit"
        className={css.primary}
        disabled={busy || !ready}
      >
        Save the question
      </button>
      {before ? (
        <button
          data-sx-feature="train_question_remove"
          type="button"
          className={css.quiet}
          disabled={busy}
          onClick={() => void run(onDrop)}
        >
          Remove it
        </button>
      ) : null}
    </form>
  );
}
