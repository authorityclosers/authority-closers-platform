"use client";

/**
 * What opens when somebody taps a number of the revenue leakage report: how
 * it was worked out, so anybody can check it. One amount and one sentence;
 * the two groups as two glasses with what is missing between them; the sum
 * whose parts multiply to the amount, each saying where it comes from; how
 * sure it is, or what is still missing before there is an amount; and the
 * leads themselves. The same page answers for something buyers say
 * (objection_<key>) and, with `now`, for the open leads that wait.
 *
 * Every figure is the server's own. The page adds nothing up.
 */
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  Hourglass,
  Minus,
  Sprout,
  X,
} from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";

import { displayName } from "../display-name";
import { keepOnEntry, onEntry } from "../leads/notes/left-at";
import { SlideText } from "../report-library/call-parts";
import { tick } from "../ui/haptics";
import { Avatar, PageHeader, Skeleton } from "../ui/kit";
import {
  fullMoney,
  leakageHref,
  money,
  type LeakageFilterValues,
} from "./leakage-client";
import { LeadProof } from "./leakage-leads";
import { LeakIcon } from "./leakage-pipe-icons";
import type {
  LeakageGroup,
  LeakageObjection,
  LeakagePerson,
  LeakageReason,
  LeakageReport,
  LeakageShare,
} from "./leakage-types";
import { noAmountWords, OBJECTION_WORDS, reasonWords } from "./leakage-words";
import styles from "./reason-page.module.css";
import {
  bandsOf,
  bandsTitle,
  calcOf,
  checkLines,
  checksTitle,
  count,
  countedOnlyWords,
  dateOf,
  doingOf,
  endingsOf,
  groupNames,
  held,
  leadsPartWords,
  leadsWord,
  mixWords,
  nowName,
  nowStory,
  ofHundred,
  overWords,
  pairOf,
  quietStory,
  quietSum,
  ratePartWords,
  reasonStory,
  RECOVERY,
  upToOne,
  valuePartWords,
  waitWords,
  WON_BACK,
  wonWhen,
  workDayMinutes,
  type Calc,
  type CheckLine,
} from "./reason-words";

const BasisSheet = dynamic(() =>
  import("./leakage-basis").then((module) => module.BasisSheet),
);

type Group = "affected" | "compared";

/** What the page is called in the bar. */
export function reasonTitle(key: string, now = false): string {
  if (now) return nowName(key) ?? "Revenue leakage";
  const said = key.startsWith("objection_")
    ? OBJECTION_WORDS[key.slice(10)]
    : null;
  return said ? `“${said}”` : (reasonWords(key)?.name ?? "Revenue leakage");
}

const level = (share: number) =>
  ({ "--level": share.toFixed(4) }) as CSSProperties;

/* ---------- The two glasses ---------- */

function Glass({
  side,
  name,
  group,
  share,
  other,
  early,
  onOpen,
}: {
  side: Group;
  name: string;
  group: LeakageGroup;
  /** How full it is, and how full the other one is: 0 to 1. */
  share: number;
  other: number;
  /** Too few results for "of 100": the leads themselves are named. */
  early: boolean;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      className={styles.glass}
      data-side={side}
      data-early={early ? "" : undefined}
      data-sx-feature="leakage_reason_open_group"
      aria-label={`${name}: ${count(group.paid)} of ${count(group.leads)} bought. See these leads`}
      onClick={onOpen}
    >
      <span
        className={styles.vessel}
        style={{ ...level(share), "--other": other } as CSSProperties}
        aria-hidden="true"
      >
        {!early && other > share ? <i className={styles.missing} /> : null}
        <svg
          className={styles.liquid}
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
        >
          <path d="M0 6c17 5 33-6 50-1s33 6 50-1v96H0Z" />
          <path d="M0 5C18 0 32 10 50 5s32-5 50 0v95H0Z" />
        </svg>
        <i className={styles.deep} />
      </span>
      <strong>
        {early
          ? `${count(group.paid)} of ${count(group.leads)}`
          : ofHundred(group.rate)}
      </strong>
      <small>{early ? "bought" : "of 100 bought"}</small>
      {early ? null : (
        <small>
          {count(group.paid)} of {count(group.leads)}
          <ChevronRight size={13} aria-hidden="true" />
        </small>
      )}
      <b>{name}</b>
    </button>
  );
}

function Pair({
  reason,
  pair,
  onOpen,
}: {
  reason: LeakageReason;
  pair: { affected: LeakageGroup; compared: LeakageGroup };
  onOpen: (group: Group) => void;
}) {
  const names = groupNames(reason.key);
  const { affected, compared } = pair;
  const early = reason.state === "few_leads" || reason.state === "few_results";
  // Both glasses on one scale, from empty: twice as full is twice as many.
  const top = Math.max(affected.rate, compared.rate, 1) * 1.45;
  const [low, high] = [affected.rate / top, compared.rate / top];
  const gap = reason.gap;
  const mix = early ? null : mixWords(compared);
  return (
    <section className={styles.pair} aria-label="Bought, side by side">
      <Glass
        side="affected"
        name={names.withIt}
        group={affected}
        share={low}
        other={high}
        early={early}
        onOpen={() => onOpen("affected")}
      />
      <span
        className={styles.between}
        style={{ "--low": low, "--high": high } as CSSProperties}
      >
        {!early && gap !== null && gap > 0 ? (
          <>
            <i className={styles.rise} aria-hidden="true" />
            <span className={styles.more}>
              <strong>{upToOne(gap)}</strong>
              more
            </span>
          </>
        ) : (
          <span className={styles.vs}>{early ? "too few yet" : "no gap"}</span>
        )}
      </span>
      <Glass
        side="compared"
        name={names.without}
        group={compared}
        share={high}
        other={low}
        early={early}
        onOpen={() => onOpen("compared")}
      />
      {mix ? (
        <p className={styles.mix}>
          <b>{names.without}:</b> {mix}
        </p>
      ) : null}
    </section>
  );
}

/* ---------- The sum ---------- */

function Sum({
  calc,
  reason,
  report,
  onOpen,
}: {
  calc: Calc;
  reason: LeakageReason;
  report: LeakageReport;
  onOpen: (group: Group) => void;
}) {
  const id = useId();
  const [part, setPart] = useState<Calc["parts"][number]["key"] | null>(null);
  const [basis, setBasis] = useState<boolean | null>(null);
  const said: Record<Calc["parts"][number]["key"], string[]> = {
    leads: leadsPartWords(reason, report.period),
    rate: ratePartWords(reason, groupNames(reason.key), report.basis),
    value: valuePartWords(report.basis),
  };
  return (
    <section className={styles.block} aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>Check it yourself</h2>
      <div className={styles.sum}>
        <div className={styles.factors}>
          {calc.parts.map((item, index) => (
            <span key={item.key} className={styles.term}>
              {index ? (
                <X size={14} strokeWidth={2.6} aria-label="times" />
              ) : null}
              <button
                type="button"
                className={styles.factor}
                data-sx-feature="leakage_reason_calc_part"
                aria-expanded={part === item.key}
                aria-controls={`${id}-said`}
                onClick={() => {
                  tick();
                  setPart(part === item.key ? null : item.key);
                }}
              >
                <strong>{item.figure}</strong>
                <small>{item.word}</small>
                <ChevronDown size={14} aria-hidden="true" />
              </button>
            </span>
          ))}
        </div>
        <p className={styles.total}>
          <span aria-hidden="true">=</span>
          <strong>{fullMoney(calc.amount)}</strong>
          <small>{overWords(report.period)}</small>
        </p>
      </div>
      <div
        className={styles.said}
        id={`${id}-said`}
        data-open={part ? "" : undefined}
      >
        <div>
          {part ? (
            <div className={styles.answer} key={part}>
              {said[part].map((line) => (
                <p key={line}>{line}</p>
              ))}
              {part === "value" ? (
                <button
                  type="button"
                  data-sx-feature="leakage_reason_how"
                  onClick={() => setBasis(true)}
                >
                  How we work this out
                  <ChevronRight size={14} aria-hidden="true" />
                </button>
              ) : (
                <span className={styles.links}>
                  <button
                    type="button"
                    data-sx-feature="leakage_reason_open_group"
                    onClick={() => onOpen("affected")}
                  >
                    See these leads
                    <ChevronRight size={14} aria-hidden="true" />
                  </button>
                  {part === "rate" ? (
                    <button
                      type="button"
                      data-sx-feature="leakage_reason_open_group"
                      onClick={() => onOpen("compared")}
                    >
                      See the others
                      <ChevronRight size={14} aria-hidden="true" />
                    </button>
                  ) : null}
                </span>
              )}
            </div>
          ) : null}
        </div>
      </div>
      {basis !== null ? (
        <BasisSheet
          report={report}
          open={basis}
          onClose={() => setBasis(false)}
        />
      ) : null}
    </section>
  );
}

/* ---------- How sure ---------- */

function CheckMark({ line }: { line: CheckLine }) {
  if (line.part !== undefined)
    return (
      <svg className={styles.ring} viewBox="0 0 28 28" aria-hidden="true">
        <circle cx="14" cy="14" r="11" pathLength="1" />
        <circle
          cx="14"
          cy="14"
          r="11"
          pathLength="1"
          strokeDasharray={`${Math.max(0.02, line.part)} 1`}
        />
      </svg>
    );
  return (
    <span className={styles.mark} aria-hidden="true">
      {line.state === "yes" ? (
        <Check size={16} strokeWidth={3} />
      ) : line.state === "no" ? (
        <Minus size={16} strokeWidth={3} />
      ) : (
        <Hourglass size={15} strokeWidth={2.2} />
      )}
    </span>
  );
}

function Checks({ lines, title }: { lines: CheckLine[]; title: string }) {
  const id = useId();
  return (
    <section className={styles.block} aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      <ul className={styles.checks}>
        {lines.map((line) => (
          <li key={line.key} data-state={line.state}>
            <CheckMark line={line} />
            <span>
              {line.text}
              {line.note ? <small>{line.note}</small> : null}
            </span>
            {line.value ? <b>{line.value}</b> : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

/* ---------- Bands ---------- */

function Bands({ reason }: { reason: LeakageReason }) {
  const id = useId();
  const bands = bandsOf(reason);
  if (bands.length < 2) return null;
  const top = Math.max(
    ...bands.filter((band) => !band.few).map((band) => band.rate),
    1,
  );
  return (
    <section className={styles.block} aria-labelledby={id}>
      <h2 id={id}>{bandsTitle(reason.key)}</h2>
      <ol className={styles.bands}>
        {bands.map((band) => (
          <li key={band.key} data-tone={band.tone}>
            <strong>{band.few ? null : ofHundred(band.rate)}</strong>
            <span
              className={styles.bar}
              style={level(band.few ? 0 : band.rate / top)}
              aria-hidden="true"
            >
              <i />
            </span>
            <b>{band.name}</b>
            <small>
              {count(band.paid)} of {count(band.leads)}
            </small>
          </li>
        ))}
      </ol>
    </section>
  );
}

/* ---------- What happened to everyone who said it ---------- */

function Endings({ objection }: { objection: LeakageObjection }) {
  const id = useId();
  const endings = endingsOf(objection);
  if (!endings.length) return null;
  return (
    <section className={styles.block} aria-labelledby={id}>
      <h2 id={id}>
        What became of all{" "}
        {objection.buyers === 1 ? "1 buyer" : `${count(objection.buyers)}`} who
        said it
      </h2>
      <div className={styles.endings}>
        <span className={styles.stream} aria-hidden="true">
          {endings.map((ending) => (
            <i
              key={ending.key}
              data-end={ending.key}
              style={{ flexGrow: ending.leads }}
            />
          ))}
        </span>
        <ul>
          {endings.map((ending) => (
            <li key={ending.key} data-end={ending.key}>
              <strong>{count(ending.leads)}</strong>
              {ending.word}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

/* ---------- By person ---------- */

function People({
  shares,
  known,
  minutes,
  workDay,
  chosen,
  onPick,
}: {
  shares: readonly LeakageShare[];
  known: ReadonlyMap<string, LeakagePerson>;
  /** The figure is a wait. */
  minutes: "minutes" | "days" | "calls" | "score" | null;
  workDay: number;
  chosen: string | null;
  onPick: (person: string) => void;
}) {
  const id = useId();
  const [all, setAll] = useState(false);
  const rows = shares.filter(
    (share) => !share.person_id || known.has(share.person_id),
  );
  if (!rows.some((share) => share.person_id)) return null;
  const usual = (figure: number) =>
    held(
      minutes === "minutes"
        ? `usually ${waitWords(figure, workDay)}`
        : minutes === "days"
          ? `usually ${count(Math.round(figure))} days`
          : minutes === "score"
            ? `usually ${upToOne(figure)} of 5`
            : `usually ${upToOne(figure)} tries`,
    );
  // One more row is shorter than a button for it.
  const shown = all || rows.length < 7 ? rows : rows.slice(0, 5);
  return (
    <section className={styles.block} aria-labelledby={id}>
      <h2 id={id}>By person</h2>
      <ul className={styles.people}>
        {shown.map((share) => {
          const person = share.person_id ? known.get(share.person_id) : null;
          const name = person ? displayName(person.name) : "Nobody had them";
          const line = [
            leadsWord(share.leads),
            share.figure === null || !minutes ? null : usual(share.figure),
          ]
            .filter(Boolean)
            .join(", ");
          const body = (
            <>
              {person ? (
                <Avatar name={name} photoUrl={person.photo_url} size={36} />
              ) : (
                <span className={styles.nobody} aria-hidden="true">
                  <LeakIcon name="unassigned" size={20} />
                </span>
              )}
              <span className={styles.person}>
                <strong>
                  <SlideText>{name}</SlideText>
                </strong>
                <small>{line}</small>
              </span>
              {/* Without an amount its place stays, so the arrow keeps the edge. */}
              {share.amount ? <b>{money(share.amount)}</b> : <span />}
            </>
          );
          return (
            <li key={share.person_id ?? "nobody"}>
              {person ? (
                <button
                  type="button"
                  data-sx-feature="leakage_reason_person"
                  aria-pressed={chosen === person.person_id}
                  onClick={() => {
                    tick();
                    onPick(person.person_id);
                  }}
                >
                  {body}
                  <ChevronRight size={16} aria-hidden="true" />
                </button>
              ) : (
                <span>{body}</span>
              )}
            </li>
          );
        })}
      </ul>
      {rows.length > shown.length ? (
        <button
          type="button"
          className={styles.all}
          data-sx-feature="leakage_reason_people_all"
          onClick={() => setAll(true)}
        >
          See all {count(rows.length)}
        </button>
      ) : null}
    </section>
  );
}

/* ---------- The page ---------- */

function Doings({
  reason,
  now,
  report,
  filters,
}: {
  reason: string;
  now: boolean;
  report: LeakageReport;
  filters: LeakageFilterValues;
}) {
  const doings = doingOf(reason, now, report);
  if (!doings.length) return null;
  return (
    <nav className={styles.doings} aria-label="What to do">
      {doings.map((doing, index) => (
        <Link
          key={doing.key}
          href={
            doing.now
              ? leakageHref({ reason: doing.now, now: true }, filters)
              : (doing.href ?? "#")
          }
          data-first={index === 0 ? "" : undefined}
          data-sx-feature="leakage_reason_do"
          onClick={tick}
        >
          {doing.label}
          <ArrowRight size={16} aria-hidden="true" />
        </Link>
      ))}
    </nav>
  );
}

/** Whose leads the page is about, while it is one person's. */
function OnlyTheirs({ person, href }: { person: LeakagePerson; href: string }) {
  const name = displayName(person.name);
  return (
    <p className={styles.only}>
      <Avatar name={name} photoUrl={person.photo_url} size={22} />
      <SlideText>{name}</SlideText>
      <Link href={href} replace data-sx-feature="leakage_reason_everyone">
        Everyone
      </Link>
    </p>
  );
}

const nameOf = (person: LeakagePerson) =>
  displayName(person.name).split(" ")[0] ?? displayName(person.name);

const WHO = "sxLeakWho";
const GROUP = "sxLeakGroup";
const kept = (name: string) =>
  typeof window === "undefined" ? "" : onEntry(name);

/** The leads, with whose and which of the two groups; both stay on the page's
 *  own history entry, so Back from a lead finds the same list. */
function Leads({
  title,
  tabs,
  group,
  onGroup,
  person,
  onEveryone,
  children,
}: {
  title: string;
  tabs: { key: Group; label: string }[];
  group: Group;
  onGroup: (group: Group) => void;
  person: LeakagePerson | null;
  onEveryone: () => void;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section
      className={styles.leads}
      aria-labelledby={id}
      data-leak-leads=""
      tabIndex={-1}
    >
      <header>
        <h2 id={id}>{title}</h2>
        {person ? (
          <button
            type="button"
            className={styles.pick}
            data-sx-feature="leakage_reason_everyone"
            onClick={() => {
              tick();
              onEveryone();
            }}
          >
            <Avatar
              name={displayName(person.name)}
              photoUrl={person.photo_url}
              size={20}
            />
            {nameOf(person)}
            <X size={14} aria-label="Show everyone" />
          </button>
        ) : null}
      </header>
      {tabs.length > 1 ? (
        <div className={styles.tabs} role="group" aria-label="Which leads">
          {tabs.map((tab) => (
            <button
              key={tab.key}
              type="button"
              aria-pressed={group === tab.key}
              data-sx-feature="leakage_reason_group"
              onClick={() => {
                tick();
                onGroup(tab.key);
              }}
            >
              {tab.label}
            </button>
          ))}
        </div>
      ) : null}
      {children}
    </section>
  );
}

export type ReasonPageProps = {
  /** A reason's key, "objection_<key>", or with `now` a "Right now" key. */
  reason: string;
  now?: boolean;
  report: LeakageReport;
  filters: LeakageFilterValues;
};

export function ReasonPage(props: ReasonPageProps) {
  const { reason, now = false, filters } = props;
  const router = useRouter();
  const known = now ? nowName(reason) !== null : reasonWords(reason) !== null;
  const up = leakageHref({}, filters);
  // A page this app has no words for (an old link, a newer server).
  useEffect(() => {
    if (!known) router.replace(up);
  }, [known, router, up]);
  if (!known) return null;
  const place = `${now ? "now" : "why"}:${reason}:${filters.person ?? ""}`;
  return (
    <>
      <div className={styles.name}>
        <PageHeader
          title={reasonTitle(reason, now)}
          titleInBar
          back={{ href: up, label: "Revenue leakage" }}
          data-sx-feature="leakage_reason_back"
        />
      </div>
      {now ? (
        <NowPage key={place} {...props} />
      ) : (
        <WhyPage key={place} {...props} />
      )}
    </>
  );
}

function NowPage({ reason, report, filters }: ReasonPageProps) {
  const row = report.act_now.find((item) => item.key === reason) ?? null;
  // Quiet leads a call could still win have an amount of their own.
  const quiet = reason === RECOVERY ? report.recovery : null;
  // Sales that came after all: the one list here of leads that are done.
  const won = reason === WON_BACK ? report.won_back : null;
  const leads = quiet?.leads ?? won?.leads ?? row?.leads ?? 0;
  const amount = quiet?.amount ?? (won?.amount || null);
  const when = won ? wonWhen(won) : null;
  const sum = quiet ? quietSum(quiet) : null;
  const people = report.filters.people;
  const person =
    people.find((item) => item.person_id === filters.person) ?? null;
  return (
    <div className={styles.page} data-leak-reason={reason} data-now="">
      <section
        className={styles.hero}
        data-tone={amount === null ? "wait" : "won"}
      >
        <span className={styles.icon} aria-hidden="true">
          {reason === WON_BACK ? (
            <Sprout size={26} strokeWidth={1.9} />
          ) : (
            <LeakIcon name={quiet ? "gone_quiet" : reason} size={26} />
          )}
        </span>
        <p className={styles.figure}>
          <strong>{amount === null ? count(leads) : money(amount)}</strong>
          <span>
            {reason === WON_BACK
              ? amount !== null
                ? `from ${leadsWord(leads)}`
                : leads === 1
                  ? "lead bought after all"
                  : "leads bought after all"
              : amount !== null
                ? "could still come"
                : leads === 1
                  ? "lead waits"
                  : "leads wait"}
          </span>
        </p>
        <p className={styles.story}>
          {quiet
            ? quietStory(quiet)
            : reason === WON_BACK
              ? "They had waited too long or gone quiet. Your team called again, and they bought."
              : nowStory(row, reason)}
        </p>
        {sum ? <p className={styles.why}>{sum}</p> : null}
        {when ? <p className={styles.range}>{when}</p> : null}
        {row && row.from_file > 0 ? (
          <p className={styles.range}>
            {row.from_file === row.leads
              ? "All of them came from a file."
              : `${count(row.from_file)} of them came from a file.`}
          </p>
        ) : null}
        {person ? (
          <OnlyTheirs
            person={person}
            href={leakageHref(
              { reason, now: true },
              { ...filters, person: null },
            )}
          />
        ) : null}
        <Doings reason={reason} now report={report} filters={filters} />
      </section>
      <section className={styles.leads} data-leak-leads="" tabIndex={-1}>
        <h2>
          {reason === WON_BACK ? "Latest sale first" : "Longest wait first"}
        </h2>
        <LeadProof
          reason={reason}
          of="now"
          filters={filters}
          asOf={report.now}
          workDay={workDayMinutes(report.basis.hours)}
          people={people}
          empty={
            reason === WON_BACK
              ? "No sale like this in this time."
              : "Nobody waits here now."
          }
        />
      </section>
    </div>
  );
}

function WhyPage({ reason: key, report, filters }: ReasonPageProps) {
  const names = groupNames(key);
  const reason = report.reasons.find((item) => item.key === key) ?? null;
  const objection =
    report.objections.find((item) => `objection_${item.key}` === key) ?? null;
  const people = report.filters.people;
  const known = new Map(people.map((person) => [person.person_id, person]));
  const workDay = workDayMinutes(report.basis.hours);
  const [group, setGroup] = useState<Group>(() =>
    kept(GROUP) === "compared" ? "compared" : "affected",
  );
  const [who, setWho] = useState<string | null>(() => kept(WHO) || null);
  const page = useRef<HTMLDivElement>(null);
  const toLeads = () =>
    requestAnimationFrame(() => {
      const list =
        page.current?.querySelector<HTMLElement>("[data-leak-leads]");
      list?.scrollIntoView?.({
        block: "start",
        behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)")
          .matches
          ? "auto"
          : "smooth",
      });
      list?.focus?.({ preventScroll: true });
    });
  const pickGroup = (next: Group) => {
    keepOnEntry(GROUP, next === "compared" ? next : "");
    setGroup(next);
  };
  const pickWho = (next: string | null) => {
    keepOnEntry(WHO, next ?? "");
    setWho(next);
  };
  const open = (next: Group) => {
    tick();
    pickWho(null);
    pickGroup(next);
    toLeads();
  };
  const only = people.find((item) => item.person_id === filters.person) ?? null;
  const calc = reason ? calcOf(reason, report.period) : null;
  const pair = pairOf(reason);
  const leads = reason?.leads ?? 0;
  const lines = reason ? checkLines(reason, report.basis) : [];
  const amount = reason?.amount ?? null;
  const story = reason
    ? reasonStory(key, {
        leads,
        figure: reason.figure,
        target: reason.target,
        workDay,
      })
    : objection
      ? "Every one of them got a clear answer or a next step."
      : "No lead had this in the time you picked.";
  const why = !reason
    ? null
    : reason.state === "count_only"
      ? countedOnlyWords(key)
      : noAmountWords(reason);
  const picked = who ? (known.get(who) ?? null) : null;
  const both = Boolean(reason?.compared && reasonWords(key)?.without);
  const theirs = who
    ? (reason?.people.find((share) => share.person_id === who) ?? null)
    : null;
  // The list says itself how many it holds; what the report knows stands
  // there until then.
  const list = `${both ? group : "affected"}:${who ?? ""}`;
  const [listed, setHeld] = useState<{ of: string; total: number } | null>(
    null,
  );
  const total =
    listed?.of === list
      ? listed.total
      : both && group === "compared"
        ? null
        : who
          ? objection
            ? null
            : (theirs?.leads ?? null)
          : (objection?.buyers ?? leads);
  return (
    <div className={styles.page} data-leak-reason={key} ref={page}>
      <section
        className={styles.hero}
        data-tone={amount === null ? "count" : "leak"}
      >
        <span className={styles.icon} aria-hidden="true">
          <LeakIcon name={key} size={26} />
        </span>
        <p className={styles.figure}>
          <strong>
            {amount === null
              ? count(reason ? leads : (objection?.buyers ?? 0))
              : money(amount)}
          </strong>
          <span>
            {amount === null
              ? objection
                ? (reason ? leads : objection.buyers) === 1
                  ? "buyer"
                  : "buyers"
                : leads === 1
                  ? "lead"
                  : "leads"
              : overWords(report.period)}
          </span>
        </p>
        <p className={styles.story}>
          {amount === null ? null : <b>{leadsWord(leads)}. </b>}
          {story}
        </p>
        {why ? <p className={styles.why}>{why}</p> : null}
        <p className={styles.range}>
          Leads that came {dateOf(report.period.start)} to{" "}
          {dateOf(report.period.end)}
        </p>
        {only ? (
          <OnlyTheirs
            person={only}
            href={leakageHref({ reason: key }, { ...filters, person: null })}
          />
        ) : null}
        <Doings reason={key} now={false} report={report} filters={filters} />
      </section>
      <div className={styles.how}>
        {reason && pair ? (
          <Pair reason={reason} pair={pair} onOpen={open} />
        ) : null}
        {reason && (calc || lines.length) ? (
          <div className={styles.proof}>
            {calc ? (
              <Sum calc={calc} reason={reason} report={report} onOpen={open} />
            ) : null}
            {lines.length ? (
              <Checks lines={lines} title={checksTitle(reason.state)} />
            ) : null}
          </div>
        ) : null}
        {objection ? <Endings objection={objection} /> : null}
        {reason ? <Bands reason={reason} /> : null}
        {reason && !only ? (
          <People
            shares={reason.people}
            known={known}
            // A lead nobody called has no usual wait.
            minutes={key === "never_called" ? null : reason.figure_kind}
            workDay={workDay}
            chosen={who}
            onPick={(person) => {
              pickGroup("affected");
              pickWho(person);
              toLeads();
            }}
          />
        ) : null}
      </div>
      {reason || objection ? (
        <Leads
          title={total === null ? "Leads" : leadsWord(total)}
          tabs={
            both
              ? [
                  { key: "affected", label: names.withIt },
                  { key: "compared", label: names.without },
                ]
              : []
          }
          group={both ? group : "affected"}
          onGroup={pickGroup}
          person={picked}
          onEveryone={() => pickWho(null)}
        >
          <LeadProof
            key={list}
            reason={key}
            of={both ? group : "affected"}
            filters={who ? { ...filters, person: who } : filters}
            asOf={report.now}
            workDay={workDay}
            people={people}
            counts={!both ? null : amount === null ? "leads" : "money"}
            onTotal={(value) => setHeld({ of: list, total: value })}
            split={
              objection && !(both && group === "compared")
                ? {
                    at: theirs?.leads ?? leads,
                    before: "No clear answer",
                    after: "Answered well",
                  }
                : null
            }
          />
        </Leads>
      ) : null}
    </div>
  );
}

/** The page's own shape while the report is read: nothing moves after. */
export function ReasonSkeleton({ now = false }: { now?: boolean }) {
  return (
    <div className={styles.page} aria-busy="true" aria-label="Loading">
      <section className={styles.hero} data-tone="ghost">
        <span className={styles.icon} aria-hidden="true" />
        <p className={styles.figure}>
          <Skeleton width={132} height={36} radius={12} />
          <Skeleton width={96} height={16} />
        </p>
        <p className={styles.story}>
          <Skeleton width="92%" height={14} />
        </p>
        <p className={styles.range}>
          <Skeleton width={180} height={12} />
        </p>
        <span className={styles.doings}>
          <Skeleton width={196} height={48} radius="pill" />
        </span>
      </section>
      {now ? null : (
        <div className={styles.how} aria-hidden="true">
          <section className={styles.pair}>
            {[0, 1, 2].map((place) =>
              place === 1 ? (
                <span key={place} className={styles.between} />
              ) : (
                <span key={place} className={styles.glass} data-side="ghost">
                  <span className={styles.vessel} style={level(0)} />
                  <Skeleton width={64} height={28} radius={10} />
                  <Skeleton width={88} height={12} />
                  <Skeleton width={104} height={14} />
                </span>
              ),
            )}
          </section>
          <div className={styles.proof}>
            <section className={styles.block}>
              <Skeleton width={140} height={16} />
              <Skeleton width="100%" height={76} radius={20} />
              <Skeleton width="100%" height={220} radius={22} />
            </section>
          </div>
        </div>
      )}
      <section className={styles.leads} aria-hidden="true">
        <Skeleton width={96} height={16} />
        {[0, 1, 2].map((row) => (
          <Skeleton key={row} width="100%" height={118} radius={20} />
        ))}
      </section>
    </div>
  );
}
