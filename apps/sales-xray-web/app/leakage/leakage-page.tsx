"use client";

/**
 * Revenue leakage, /reports/leakage (owner, 23 Dec 2026): one number first,
 * then the pipe it leaks from, then who waits right now, what buyers say, who
 * it happens to and what already came back. The address holds the filters and
 * says which page of it shows: the report, a reason (?reason=), a person
 * (?person=&seller=1). A company with too few results for amounts sees the same
 * page in leads: what needs someone now is its one number, and a line says how
 * many results are missing until ₹ shows. Every number opens what it counts.
 */
import {
  ArrowRight,
  ChevronRight,
  Handshake,
  Megaphone,
  MoonStar,
  PhoneCall,
  Scale,
  Sprout,
  Tag,
  UsersRound,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";

import { AcquisitionShell } from "../acquisition-shell";
import { displayName } from "../display-name";
import { keepOnEntry, onEntry } from "../leads/notes/left-at";
import { SlideText } from "../report-library/call-parts";
import { SignedOutWelcome } from "../shell/signed-out-welcome";
import { markStep } from "../shell/step-back";
import { DidntLoad } from "../ui/didnt-load";
import { tick } from "../ui/haptics";
import { Avatar, Empty, PageHeader } from "../ui/kit";
import { late } from "../ui/late";
import { ReadyParts } from "../ui/ready-parts";
import { useWorkspaceAccess } from "../workspace-access";
import {
  agoWords,
  inOrder,
  KIND_KEPT,
  leadsText,
  leakageHref,
  money,
  salesWords,
  useLeakage,
  wholeNumber,
  type LeakageFilterValues,
} from "./leakage-client";
import { useLeakageFilters } from "./leakage-filters";
import { LeakageFilters } from "./leakage-page-filters";
import styles from "./leakage-page.module.css";
import { DryPipe, LeakingPipe, StillPipe } from "./leakage-pipe";
import { LeakIcon } from "./leakage-pipe-icons";
import type {
  LeakageCategoryKey,
  LeakageNowKey,
  LeakageObjection,
  LeakageReport,
} from "./leakage-types";
import {
  CATEGORY_WORDS,
  NOW_WORDS,
  OBJECTION_WORDS,
  reasonWords,
} from "./leakage-words";
import {
  fromTo,
  leadsHref,
  overWords,
  personSentence,
  quietWords,
  WON_BACK,
  wonWhen,
  workDayMinutes,
} from "./reason-words";

const TITLE = "Revenue leakage";
const BACK = { href: "/reports", label: "Results" };

const ReasonPage = late(
  () => import("./reason-page").then((module) => module.ReasonPage),
  LeakageOutline,
);
const ReasonSkeleton = late(
  () => import("./reason-page").then((module) => module.ReasonSkeleton),
  LeakageOutline,
);
const PersonPage = late(
  () => import("./leakage-person").then((module) => module.PersonPage),
  LeakageOutline,
);
const PersonSkeleton = late(
  () => import("./leakage-person").then((module) => module.PersonSkeleton),
  LeakageOutline,
);
const BasisSheet = late(() =>
  import("./leakage-basis").then((module) => module.BasisSheet),
);
/** What a tap on the report opens, and what stands there while it is read. */
const NEXT = [
  ReasonSkeleton,
  PersonSkeleton,
  ReasonPage,
  PersonPage,
  BasisSheet,
];

const turn = (index: number) =>
  ({ "--in": `${index * 55}ms` }) as CSSProperties;

/* ---------- The one number ---------- */

/** Counts to its number once, from close by, and from the last number to the
 *  next when a filter changes. Its room is the final number's, so nothing
 *  beside it moves. */
export function CountTo({
  to,
  say,
}: {
  to: number;
  say: (value: number) => string;
}) {
  const [shown, setShown] = useState(to);
  const from = useRef<number | null>(null);
  useEffect(() => {
    const start = from.current ?? to * 0.45;
    from.current = to;
    let frame = 0;
    if (
      start === to ||
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    ) {
      frame = window.requestAnimationFrame(() => setShown(to));
      return () => window.cancelAnimationFrame(frame);
    }
    const began = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, Math.max(0, now - began) / 700);
      setShown(Math.round(start + (to - start) * (1 - (1 - t) ** 3)));
      if (t < 1) frame = window.requestAnimationFrame(step);
    };
    frame = window.requestAnimationFrame(step);
    return () => window.cancelAnimationFrame(frame);
  }, [to]);
  return (
    <span className={styles.count}>
      <span>{say(to)}</span>
      <span aria-hidden="true">{say(shown)}</span>
    </span>
  );
}

/** What is still missing until an amount can show: results in all, or the
 *  reason that is closest to its own share of them. */
export function untilMoney(report: LeakageReport): {
  have: number;
  need: number;
  more: number;
  reason: string | null;
} | null {
  const { have, need } = report.basis;
  const short = (part: { have: number; need: number }) =>
    Math.ceil(part.need - part.have);
  if (need > 0 && have < need)
    return { have, need, more: short({ have, need }), reason: null };
  const closest = report.reasons
    .flatMap((reason) =>
      reason.checks.flatMap((check) =>
        check.ok === false &&
        (check.key === "affected" || check.key === "compared") &&
        check.have !== null &&
        check.need !== null &&
        check.need > check.have
          ? [{ have: check.have, need: check.need, reason: reason.key }]
          : [],
      ),
    )
    .sort((a, b) => short(a) - short(b) || b.have - a.have)[0];
  return closest ? { ...closest, more: short(closest) } : null;
}

function UntilMoney({
  report,
  onBasis,
}: {
  report: LeakageReport;
  onBasis: () => void;
}) {
  const missing = untilMoney(report);
  const noValue = report.basis.value === null && report.can_manage;
  if (!missing && !noValue) return null;
  const words = missing
    ? `Your own ₹ can show after ${wholeNumber(missing.more)} more ${missing.more === 1 ? "result" : "results"}`
    : "₹ can show once a sale has a value";
  return (
    <div className={styles.until}>
      {missing ? (
        <span
          className={styles.gauge}
          role="img"
          aria-label={`${wholeNumber(missing.have)} of ${wholeNumber(missing.need)} results`}
          style={
            {
              "--full": Math.min(1, missing.have / missing.need),
            } as CSSProperties
          }
        >
          <i />
          <b aria-hidden="true">₹</b>
        </span>
      ) : null}
      <p>
        <strong>{words}</strong>
        {missing?.reason ? (
          <span>{`${reasonWords(missing.reason)?.name}: ${wholeNumber(missing.have)} of ${wholeNumber(missing.need)}`}</span>
        ) : missing ? (
          <span>{`${wholeNumber(missing.have)} of ${wholeNumber(missing.need)} leads have bought or said no`}</span>
        ) : null}
      </p>
      {noValue ? (
        <button
          type="button"
          className={styles.quietButton}
          data-sx-feature="leakage_hero_set_value"
          onClick={onBasis}
        >
          Add what one sale is worth
          <ChevronRight size={16} strokeWidth={2.4} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}

/** To a part further down the page, where the number at the top is told. */
function goTo(at: string) {
  const part = document.querySelector<HTMLElement>(`[data-at="${at}"]`);
  part?.scrollIntoView?.({
    block: "start",
    behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
      ? "auto"
      : "smooth",
  });
  part?.querySelector<HTMLElement>("a, button")?.focus({ preventScroll: true });
}

/** The page's one number. A tap says how it was worked out; a number of leads
 *  goes to those leads. */
function Hero({
  report,
  onBasis,
}: {
  report: LeakageReport;
  onBasis: () => void;
}) {
  const { headline, period } = report;
  const time = fromTo(period);
  const over = time ? (
    <p className={styles.range}>Leads that came {time}</p>
  ) : null;
  if (headline.state === "money" && headline.amount !== null)
    return (
      <section className={styles.hero} aria-label="How much more is possible">
        <button
          type="button"
          className={styles.told}
          aria-haspopup="dialog"
          data-sx-feature="leakage_hero_basis"
          onClick={() => {
            tick();
            onBasis();
          }}
        >
          <span className={styles.figure}>
            <strong>
              <CountTo to={headline.amount} say={money} />
            </strong>
            <span>{overWords(period)}</span>
          </span>
          {headline.now_amount !== null && headline.possible_amount !== null ? (
            <span className={styles.path}>
              <span>
                <b>{money(headline.now_amount)}</b> now
              </span>
              <ArrowRight size={16} strokeWidth={2.4} aria-label="to" />
              <span>
                <b>{money(headline.possible_amount)}</b> possible
              </span>
            </span>
          ) : null}
          {headline.more_sales !== null ? (
            <span className={styles.sales}>
              {salesWords(headline.more_sales)}
            </span>
          ) : null}
        </button>
        {over}
      </section>
    );
  const waits = headline.need_now > 0;
  const number = waits ? headline.need_now : headline.leads;
  return (
    <section
      className={styles.hero}
      data-counting=""
      aria-label={waits ? "Leads that need someone now" : "Leads looked at"}
    >
      <button
        type="button"
        className={styles.told}
        data-sx-feature="leakage_hero_leads"
        onClick={() => {
          tick();
          goTo(waits ? "now" : "pipe");
        }}
      >
        <span className={styles.figure}>
          <strong>
            <CountTo to={number} say={wholeNumber} />
          </strong>
          <span>
            {waits
              ? number === 1
                ? "lead needs someone now"
                : "leads need someone now"
              : number === 1
                ? "lead could have gone better"
                : "leads could have gone better"}
          </span>
        </span>
      </button>
      {waits ? null : over}
      <UntilMoney report={report} onBasis={onBasis} />
    </section>
  );
}

/* ---------- Process, Skill, Business ---------- */

const CATEGORY_ICONS: Record<LeakageCategoryKey, LucideIcon> = {
  process: PhoneCall,
  skill: Megaphone,
  business: Tag,
};

function Categories({
  report,
  value,
  onChange,
}: {
  report: LeakageReport;
  value: LeakageCategoryKey | null;
  onChange: (next: LeakageCategoryKey | null) => void;
}) {
  return (
    <div className={styles.kinds} role="group" aria-label="What kind of reason">
      {report.categories.map(({ key, amount, leads }, index) => {
        const Icon = CATEGORY_ICONS[key];
        const on = value === key;
        return (
          <button
            key={key}
            type="button"
            className={styles.kind}
            data-tone={key}
            aria-pressed={on}
            disabled={!leads}
            data-sx-feature={`leakage_kind_${key}`}
            style={turn(index)}
            onClick={() => {
              tick();
              onChange(on ? null : key);
            }}
          >
            <Icon size={20} strokeWidth={2} aria-hidden="true" />
            <span>{CATEGORY_WORDS[key].name}</span>
            <strong>
              {amount === null ? wholeNumber(leads) : money(amount)}
              {amount === null ? (
                <small>{leads === 1 ? " lead" : " leads"}</small>
              ) : null}
            </strong>
          </button>
        );
      })}
    </div>
  );
}

/* ---------- Right now ---------- */

/** What to do about a group, in as few words as its tile has room for. */
const DO_WORDS: Record<LeakageNowKey, string> = {
  unassigned: "Give them out",
  never_called: "Start calling",
  missed_promise: "Call them",
  no_next_step: "Plan them",
  gone_quiet: "Call them",
};

function RightNow({
  report,
  filters,
}: {
  report: LeakageReport;
  filters: LeakageFilterValues;
}) {
  const waiting = report.act_now.filter((item) => item.leads > 0);
  if (!waiting.length)
    return (
      <Block name="Right now" at="now">
        <p className={styles.clear}>
          <Handshake size={22} strokeWidth={1.9} aria-hidden="true" />
          Every open lead has someone and a next step.
        </p>
      </Block>
    );
  const few = waiting.length <= 3;
  const odd = waiting.length % 2 === 1;
  return (
    <Block name="Right now" at="now">
      <ul
        className={styles.now}
        data-odd={odd ? "" : undefined}
        data-few={few ? "" : undefined}
        style={{ "--many": waiting.length } as CSSProperties}
      >
        {waiting.map((item, index) => {
          const oldest = agoWords(item.oldest_at, report.now);
          const list = leakageHref({ reason: item.key, now: true }, filters);
          return (
            <li key={item.key} style={turn(index)}>
              <Link
                href={list}
                data-sx-feature={`leakage_now_${item.key}`}
                onClick={() => tick()}
              >
                <span className={styles.nowIcon} aria-hidden="true">
                  <LeakIcon name={item.key} />
                </span>
                <strong>{wholeNumber(item.leads)}</strong>
                <span className={styles.nowWords}>
                  <b>{NOW_WORDS[item.key]}</b>
                  {oldest ? <small>{`oldest ${oldest}`}</small> : null}
                  {item.from_file ? (
                    <small>{`${wholeNumber(item.from_file)} from a file`}</small>
                  ) : null}
                </span>
              </Link>
              {/* On a phone only a tile of a whole line has room for it. */}
              <Link
                className={styles.nowDo}
                href={leadsHref(item.key, filters) ?? list}
                data-sx-feature="leakage_now_do"
                onClick={() => tick()}
              >
                {DO_WORDS[item.key]}
              </Link>
            </li>
          );
        })}
      </ul>
    </Block>
  );
}

/* ---------- What buyers say ---------- */

/** Two bubbles a row, the most said first; the louder of the two is a little
 *  wider, and the other keeps room for its words. */
export function bubbleRows(objections: readonly LeakageObjection[]) {
  const rows: { item: LeakageObjection; part: number }[][] = [];
  const said = objections.filter((item) => item.buyers > 0);
  for (let index = 0; index < said.length; index += 2) {
    const pair = said.slice(index, index + 2);
    const roots = pair.map((item) => Math.sqrt(item.buyers));
    const sum = roots.reduce((total, value) => total + value, 0);
    rows.push(
      pair.map((item, at) => ({
        item,
        part:
          pair.length === 1
            ? 1
            : Math.min(0.54, Math.max(0.46, roots[at]! / sum)),
      })),
    );
  }
  return rows;
}

function Buyers({
  report,
  filters,
}: {
  report: LeakageReport;
  filters: LeakageFilterValues;
}) {
  const rows = bubbleRows(report.objections);
  if (!rows.length) return null;
  const most = Math.max(...report.objections.map((item) => item.buyers));
  return (
    <Block name="What buyers say" at="buyers">
      <ul className={styles.bubbles}>
        {rows.flat().map(({ item, part }, index) => (
          <li
            key={item.key}
            data-side={index % 2 ? "right" : "left"}
            data-lone={part === 1 ? "" : undefined}
            style={
              {
                ...turn(index),
                "--part": part,
                "--loud": Math.sqrt(item.buyers / Math.max(1, most)),
              } as CSSProperties
            }
          >
            <Link
              href={leakageHref({ reason: `objection_${item.key}` }, filters)}
              data-sx-feature="leakage_buyers_bubble"
              onClick={() => tick()}
            >
              <q>{OBJECTION_WORDS[item.key]}</q>
              <span>
                <b>{wholeNumber(item.buyers)}</b>{" "}
                {item.buyers === 1 ? "buyer" : "buyers"}
              </span>
              <small>{`${wholeNumber(item.handled)} answered well`}</small>
            </Link>
          </li>
        ))}
      </ul>
    </Block>
  );
}

/* ---------- By person ---------- */

function People({
  report,
  filters,
}: {
  report: LeakageReport;
  filters: LeakageFilterValues;
}) {
  const known = new Map(
    report.filters.people.map((person) => [person.person_id, person]),
  );
  const workDay = workDayMinutes(report.basis.hours);
  const rows = report.people.flatMap((line) => {
    const person = known.get(line.person_id);
    return person && line.leads > 0 ? [{ line, person }] : [];
  });
  if (!rows.length) return null;
  return (
    <Block name="By person" at="people">
      <ul className={styles.people}>
        {rows.map(({ line, person }, index) => {
          const name = displayName(person.name);
          const first = line.reasons[0];
          return (
            <li key={line.person_id} style={turn(index)}>
              <Link
                href={leakageHref({ person: line.person_id }, filters)}
                data-sx-feature="leakage_people_person"
                onClick={() => tick()}
              >
                <Avatar name={name} photoUrl={person.photo_url} size={44} />
                <span className={styles.who}>
                  <strong>
                    <SlideText>{name}</SlideText>
                  </strong>
                  {first ? (
                    <small>{personSentence(first, null, workDay)}</small>
                  ) : null}
                </span>
                <span className={styles.theirs}>
                  {line.amount === null ? (
                    <>
                      <strong>{wholeNumber(line.leads)}</strong>
                      <small>{line.leads === 1 ? "lead" : "leads"}</small>
                    </>
                  ) : (
                    <strong>{money(line.amount)}</strong>
                  )}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </Block>
  );
}

/* ---------- Good news ---------- */

const BACK_WORDS: Record<string, string> = {
  follow_ups: "after a late follow-up",
  stalled: "after going quiet",
  objections: "after a clear answer",
  other: "after a long wait",
};

function WonBack({
  report,
  filters,
}: {
  report: LeakageReport;
  filters: LeakageFilterValues;
}) {
  const won = report.won_back;
  if (!won?.leads) return null;
  // Sales without an amount count as sales; they are never shown as ₹0.
  const priced = won.amount > 0;
  const when = wonWhen(won);
  return (
    <section
      className={styles.good}
      data-at="won"
      aria-labelledby="leakage-won-back"
    >
      <span className={styles.goodIcon} aria-hidden="true">
        <Sprout size={24} strokeWidth={2} />
      </span>
      <h2 id="leakage-won-back">Won back</h2>
      <p className={styles.goodFigure}>
        <strong>{priced ? money(won.amount) : leadsText(won.leads)}</strong>
        <span>
          {priced ? `from ${leadsText(won.leads)}` : "bought after all"}
        </span>
      </p>
      {won.parts.length > 1 || priced ? (
        <ul>
          {won.parts.map((part) => (
            <li key={part.key}>
              <span>
                <b>{wholeNumber(part.leads)}</b> {BACK_WORDS[part.key]}
              </span>
              {part.amount > 0 ? <strong>{money(part.amount)}</strong> : null}
            </li>
          ))}
        </ul>
      ) : null}
      <small>
        {when ? `${when}. ` : null}Your team did this. The app is only a part of
        it.
      </small>
      <Link
        className={styles.goodList}
        href={leakageHref({ reason: WON_BACK, now: true }, filters)}
        data-sx-feature="leakage_won_back_leads"
        onClick={() => tick()}
      >
        See these leads
        <ChevronRight size={16} strokeWidth={2.4} aria-hidden="true" />
      </Link>
    </section>
  );
}

function Recovery({
  report,
  filters,
}: {
  report: LeakageReport;
  filters: LeakageFilterValues;
}) {
  const quiet = report.recovery;
  if (quiet?.state !== "shown" || quiet.amount === null) return null;
  return (
    <section
      className={styles.good}
      data-at="recovery"
      data-tone="quiet"
      aria-labelledby="leakage-recovery"
    >
      <span className={styles.goodIcon} aria-hidden="true">
        <MoonStar size={23} strokeWidth={2} />
      </span>
      <h2 id="leakage-recovery">Could still come</h2>
      <p className={styles.goodFigure}>
        <strong>{money(quiet.amount)}</strong>
        <span>{`from ${leadsText(quiet.leads)} that ${quietWords(quiet.leads)}`}</span>
      </p>
      {quiet.rate !== null ? (
        <ul>
          <li
            className={styles.share}
            style={{ "--full": Math.min(1, quiet.rate / 100) } as CSSProperties}
          >
            <span>
              <b>{quiet.rate.toFixed(1)} of 100</b> such leads bought when
              somebody called them again
            </span>
          </li>
        </ul>
      ) : null}
      <Link
        className={styles.goodList}
        href={leakageHref({ reason: "recovery", now: true }, filters)}
        data-sx-feature="leakage_recovery_leads"
        onClick={() => tick()}
      >
        See these leads
        <ChevronRight size={16} strokeWidth={2.4} aria-hidden="true" />
      </Link>
    </section>
  );
}

/* ---------- The page ---------- */

function Block({
  name,
  at,
  children,
}: {
  name: string;
  at: string;
  children: ReactNode;
}) {
  return (
    <section
      className={styles.block}
      data-at={at}
      aria-labelledby={`leakage-${at}`}
    >
      <h2 id={`leakage-${at}`}>{name}</h2>
      {children}
    </section>
  );
}

function Where({
  report,
  filters,
  kind,
}: {
  report: LeakageReport;
  filters: LeakageFilterValues;
  kind: LeakageCategoryKey | null;
}) {
  const all = inOrder(report.reasons);
  const reasons = kind ? all.filter((item) => item.category === kind) : all;
  if (!reasons.some((item) => item.leads > 0)) return null;
  const name = kind
    ? `${CATEGORY_WORDS[kind].name}: where it leaks`
    : "Where it leaks";
  return (
    <section
      className={styles.block}
      data-at="pipe"
      aria-labelledby="leakage-pipe"
    >
      <h2 id="leakage-pipe">{name}</h2>
      <div className={styles.card}>
        <LeakingPipe
          // Another kind is another pipe: it fills again.
          key={kind ?? "all"}
          reasons={reasons}
          filters={filters}
          label={name}
          list={kind ?? "all"}
          workDay={workDayMinutes(report.basis.hours)}
        />
      </div>
    </section>
  );
}

/** The whole report as one page. */
export function LeakageView({
  report,
  filters,
  onFilters,
  basisOpen = false,
}: {
  report: LeakageReport;
  filters: LeakageFilterValues;
  onFilters: (next: LeakageFilterValues) => void;
  basisOpen?: boolean;
}) {
  const [asked, setAsked] = useState(() => onEntry(KIND_KEPT));
  const kind =
    report.categories.find(({ key, leads }) => key === asked && leads > 0)
      ?.key ?? null;
  const setKind = (next: LeakageCategoryKey | null) => {
    keepOnEntry(KIND_KEPT, next ?? "");
    setAsked(next ?? "");
  };
  // Null until it is asked for once: the sheet's code waits for that.
  const [basis, setBasis] = useState<boolean | null>(basisOpen || null);
  const counting = report.headline.state !== "money";
  const filtered = Boolean(filters.person || filters.course || filters.source);
  if (report.headline.state === "empty")
    return (
      <div className={styles.none}>
        <DryPipe />
        {filtered ? (
          <Empty
            icon={Scale}
            title="No leads with these filters"
            action={{
              onClick: () =>
                onFilters({
                  ...filters,
                  person: null,
                  course: null,
                  source: null,
                }),
              label: "Show everyone",
            }}
            data-sx-feature="leakage_empty_clear"
          />
        ) : (
          <Empty
            icon={UsersRound}
            title="It starts with your leads"
            text="Bring them in, and this page shows where sales get stuck."
            action={{ href: "/leads?import=file", label: "Import leads" }}
            data-sx-feature="leakage_empty_import"
          />
        )}
      </div>
    );
  const right = <RightNow report={report} filters={filters} />;
  return (
    <div className={styles.page} data-counting={counting ? "" : undefined}>
      <div className={styles.top}>
        <Hero report={report} onBasis={() => setBasis(true)} />
        <Categories report={report} value={kind} onChange={setKind} />
      </div>
      {/* Without amounts the leads that wait are the page's number, so they
          come right under it. */}
      {counting ? right : null}
      <Where report={report} filters={filters} kind={kind} />
      {counting ? null : right}
      <Buyers report={report} filters={filters} />
      <People report={report} filters={filters} />
      <WonBack report={report} filters={filters} />
      <Recovery report={report} filters={filters} />
      <button
        type="button"
        className={styles.how}
        data-at="how"
        data-sx-feature="leakage_page_basis"
        aria-haspopup="dialog"
        onClick={() => {
          tick();
          setBasis(true);
        }}
      >
        <Scale size={20} strokeWidth={2} aria-hidden="true" />
        <span>How we work this out</span>
        <ChevronRight size={18} strokeWidth={2.2} aria-hidden="true" />
      </button>
      <ReadyParts parts={NEXT} />
      {basis === null ? null : (
        <BasisSheet
          report={report}
          open={basis}
          onClose={() => setBasis(false)}
        />
      )}
    </div>
  );
}

/** Room for so many figures, with nothing written in it: an outline's line is
 *  as tall as the page's own, at any size of text. */
const room = (figures: number) => "\u2007".repeat(figures);

/** The page's own shape while it is read: every part has its room already. */
export function LeakageOutline() {
  return (
    <div className={styles.page} data-still="" aria-busy="true">
      <span className={styles.srOnly} role="status">
        Loading
      </span>
      <div className={styles.top} aria-hidden="true">
        <div className={styles.hero}>
          <p className={styles.figure}>
            <strong>{room(5)}</strong>
            <span>{room(11)}</span>
          </p>
          <p className={styles.path}>
            <span>{room(25)}</span>
          </p>
          <p className={styles.sales}>{room(12)}</p>
        </div>
        <div className={styles.kinds}>
          {Object.keys(CATEGORY_ICONS).map((key) => (
            <span key={key} className={styles.kind} data-tone={key}>
              <i className={styles.ghost} data-as="icon" />
              <span>{room(7)}</span>
              <strong>{room(5)}</strong>
            </span>
          ))}
        </div>
      </div>
      <div className={styles.block} data-at="pipe" aria-hidden="true">
        <i className={styles.ghost} data-as="title" />
        <div className={styles.card}>
          <StillPipe />
        </div>
      </div>
      <div className={styles.block} data-at="now" aria-hidden="true">
        <i className={styles.ghost} data-as="title" />
        <div className={styles.now} style={{ "--many": 5 } as CSSProperties}>
          {[0, 1, 2, 3].map((index) => (
            <i key={index} className={styles.ghost} data-as="tile" />
          ))}
        </div>
      </div>
    </div>
  );
}

/** The pills' room, so the page under them does not move. */
function FiltersRoom() {
  return (
    <div className={styles.filtersRoom} aria-hidden="true">
      <i className={styles.ghost} data-as="pill" />
      <i className={styles.ghost} data-as="pill" />
      <i className={styles.ghost} data-as="round" />
    </div>
  );
}

function Frame({
  authenticated,
  loading,
  own = false,
  children,
}: {
  authenticated: boolean;
  loading?: boolean;
  /** A reason's or a person's page says its own name and Back. */
  own?: boolean;
  children: ReactNode;
}) {
  return (
    <AcquisitionShell
      authenticated={authenticated}
      loading={loading}
      active="dashboard"
      pageName={TITLE}
    >
      {own ? null : (
        <div className={styles.pageHead}>
          <PageHeader
            title={TITLE}
            titleInBar
            back={BACK}
            data-sx-feature="leakage_page_back"
          />
        </div>
      )}
      {children}
    </AcquisitionShell>
  );
}

export function LeakageSkeleton() {
  return (
    <Frame authenticated={false} loading>
      <FiltersRoom />
      <LeakageOutline />
    </Frame>
  );
}

function Report() {
  const params = useSearchParams();
  const [filters, setFilters] = useLeakageFilters();
  const reason = params.get("reason");
  const now = params.get("now") === "1";
  const person = params.get("seller") === "1" ? filters.person : null;
  const read = useLeakage(filters);
  // A link straight to one: its page is here by the time the report is read.
  useEffect(() => {
    if (reason) void ReasonPage.load();
    else if (person) void PersonPage.load();
  }, [reason, person]);
  // A reason and a person are pages of their own on this address: each is a
  // step for the app's own Back, as another address would be (step-back.ts).
  // The same page for everyone again takes its own place.
  const here = params.toString();
  const page = JSON.stringify([reason, now, person]);
  const marked = useRef<string | null>(null);
  useEffect(() => {
    markStep(marked.current === page);
    marked.current = page;
  }, [here, page]);
  // Another company was chosen while one salesperson's leads showed: this one
  // shows everyone's.
  if (read.unknown)
    setFilters({ ...filters, person: null, course: null, source: null });
  // The last report of any filter names the people while the next is read.
  const [last, setLast] = useState<LeakageReport | null>(null);
  if (read.report && read.report !== last) setLast(read.report);
  const known = read.report ?? last;
  const own = Boolean(reason || person);
  if (read.denied)
    return (
      <Frame authenticated>
        <Empty
          icon={Scale}
          title="Only owners and managers see this"
          action={{ href: "/reports", label: "Open Results" }}
          data-sx-feature="leakage_denied_results"
        />
      </Frame>
    );
  if (own)
    return (
      <Frame authenticated own={Boolean(read.report)}>
        {read.report ? (
          reason ? (
            <ReasonPage
              reason={reason}
              now={now}
              report={read.report}
              filters={filters}
            />
          ) : (
            <PersonPage
              person={person!}
              report={read.report}
              filters={filters}
            />
          )
        ) : read.failed ? (
          <DidntLoad
            what={TITLE}
            note="Your leads are safe."
            onRetry={read.again}
          />
        ) : reason ? (
          <ReasonSkeleton now={now} />
        ) : (
          <PersonSkeleton />
        )}
      </Frame>
    );
  return (
    <Frame authenticated>
      {known ? (
        <LeakageFilters
          report={known}
          value={filters}
          busy={read.busy && !read.report}
          onChange={setFilters}
        />
      ) : read.failed ? null : (
        <FiltersRoom />
      )}
      {read.failed ? (
        <div className={styles.failed}>
          <DidntLoad
            what={TITLE}
            note={
              read.report
                ? "What you see is from before."
                : "Your leads are safe."
            }
            onRetry={read.again}
          />
        </div>
      ) : null}
      {read.report ? (
        <LeakageView
          report={read.report}
          filters={filters}
          onFilters={setFilters}
          basisOpen={params.get("basis") === "1"}
        />
      ) : read.failed ? null : (
        <LeakageOutline />
      )}
    </Frame>
  );
}

export function LeakageRoute() {
  const access = useWorkspaceAccess();
  const authenticated =
    access?.authenticated === true &&
    access.status === "ready" &&
    !!access.context;
  if (authenticated)
    return (
      <Report key={`${access.context?.personId}:${access.context?.tenantId}`} />
    );
  const loading =
    !access || access.authenticated === null || access.status === "loading";
  return loading ? (
    <LeakageSkeleton />
  ) : (
    <Frame authenticated={access?.authenticated === true}>
      <SignedOutWelcome
        title="Sign in to see where sales get stuck"
        text="Your own leads show it: where, why, and how much more is possible."
      />
    </Frame>
  );
}
