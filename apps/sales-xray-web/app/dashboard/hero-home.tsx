"use client";

/**
 * The team's Home for those who run it (owner, 25 Dec 2026): one big picture on
 * top (hero-deck.tsx), under it the first thing to do and the team's day, then
 * a question for the owner and one's own tasks. All of the Home before it, Team
 * | Me, the day, the lead type, Team controls, every number and way on, stands
 * whole behind "Team today", as it was. Which picture is first and what stands
 * where: hero-rule.ts and hero-order.ts. The figures: hero-data.ts.
 */
import { ChevronDown, ChevronRight, SlidersHorizontal } from "lucide-react";
import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";

import { useGo } from "../calls/call-rows";
import { displayName } from "../display-name";
import type { Effort, SellerEffort } from "../performance/performance-client";
import type { Desk } from "../leads/leads-client";
import { late } from "../ui/late";
import { Sheet } from "../ui/sheet";
import { ArrangeHome, useArrangement, useWhose } from "./hero-arrange";
import { HeroCall } from "./hero-call";
import { closestPicture } from "./hero-closest";
import { freshPicture } from "./hero-fresh";
import { useHeroData } from "./hero-data";
import { HeroDeck } from "./hero-deck";
import styles from "./hero-home.module.css";
import { latePicture } from "./hero-late";
import { monthPicture } from "./hero-month";
import { HeroOutline } from "./hero-outline";
import {
  deckOf,
  indiaClock,
  keepFirst,
  keptFirst,
  panelsOf,
  halfOf,
  stillFirst,
  type PanelKey,
} from "./hero-order";
import { pathPicture } from "./hero-path";
import { choose, factsOf, MOST, type Choice } from "./hero-rule";
import type { HeroAct, HeroData, HeroKey, HeroPicture } from "./hero-types";
import { weekPicture } from "./hero-week";
import { useHomeDay } from "./home-day";
import { HomeLeadHost, useHomeLead } from "./home-lead";
import { retryHome } from "./home-load";
import { sellerDay, type FloorSide } from "./home-side";
import { MoneyCard } from "./money-card";
import { MonthSheet } from "./revenue-bar";
import { Face, type Need, type StageKeys } from "./team-floor";

const PICTURE: Record<HeroKey, HeroPicture> = {
  month: monthPicture,
  closest: closestPicture,
  late: latePicture,
  week: weekPicture,
  fresh: freshPicture,
  path: pathPicture,
};

/** Where the target is set: Team controls' own page, fetched on the tap. */
const TargetDetail = late(() =>
  import("./revenue-target-card").then((card) => card.RevenueTargetDetail),
);

const COUNT = new Intl.NumberFormat("en-IN");
const say = (count: number, one: string, more: string) =>
  count === 1 ? one : more;

const JOB: Record<string, (count: number) => string> = {
  missed: (n) => say(n, "missed call", "missed calls"),
  // Kept whole where it wraps: the joiner is no letter.
  late: (n) => say(n, "late follow-\u2060up", "late follow-\u2060ups"),
  fresh: (n) => say(n, "new lead", "new leads"),
  unowned: (n) => say(n, "lead with no owner", "leads with no owner"),
  gaps: (n) => say(n, "seller on a long break", "sellers on a long break"),
  recordings: (n) =>
    say(n, "call without a recording", "calls without a recording"),
};
/** So many jobs stand on a computer's plate; the phone's has the first. */
const JOBS = 3;

function Jobs({
  jobs,
  onCall,
}: {
  jobs: readonly Need[];
  /** Calls the first of the late ones, where there is one to call. */
  onCall: (() => void) | null;
}) {
  if (!jobs.length) return null;
  return (
    <section className={styles.plate} aria-label="Do now">
      <ul className={styles.jobs}>
        {jobs.slice(0, JOBS).map((job) => {
          const words = (
            <>
              <b>{COUNT.format(job.count)}</b>
              <span>{JOB[job.key]?.(job.count) ?? job.label}</span>
            </>
          );
          const calls = job.key === "late" && onCall;
          return (
            <li key={job.key}>
              <Link
                href={job.href}
                className={styles.job}
                data-sx-feature="home_hero_job_open"
              >
                {words}
                {calls ? null : (
                  <ChevronRight
                    size={20}
                    strokeWidth={2.2}
                    aria-hidden="true"
                  />
                )}
              </Link>
              {calls ? (
                <HeroCall
                  data-sx-feature="home_hero_job_call"
                  data-sx-value="call"
                  aria-label="Call the first late follow-up"
                  onClick={calls}
                >
                  Call
                </HeroCall>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Rows on the plate before the rest is behind it. */
const NAMED = 4;

function Team({
  effort,
  held,
  me,
  open,
  onOpen,
  children,
}: {
  effort: Effort | null;
  /** Late follow-ups by seller. */
  held: ReadonlyMap<string, number>;
  me: string | null;
  open: boolean;
  onOpen: (open: boolean) => void;
  children: ReactNode;
}) {
  const sellers = [...(effort?.sellers ?? [])].sort(
    (a, b) => sellerDay(b, "all").attempted - sellerDay(a, "all").attempted,
  );
  const calls = effort
    ? effort.inbound.attempted + effort.cold.attempted
    : null;
  const taken = effort
    ? effort.inbound.connected + effort.cold.connected
    : null;
  const idle = sellers.filter((one) => !sellerDay(one, "all").attempted).length;
  const team = sellers.length > 1;
  // One person alone is no team: the day on one line.
  const alone = effort !== null && !team;
  const title = alone ? "Today" : "Team today";
  const name = (one: SellerEffort) =>
    one.person_id === me ? "You" : displayName(one.name);
  const rest = sellers.length - NAMED;
  return (
    <section
      className={styles.team}
      data-open={open ? "" : undefined}
      data-alone={alone ? "" : undefined}
      aria-label={title}
    >
      <div className={styles.plate}>
        <button
          type="button"
          className={styles.teamHead}
          aria-expanded={open}
          data-sx-feature="home_hero_team"
          onClick={() => onOpen(!open)}
        >
          <h2>{title}</h2>
          <ChevronDown size={18} strokeWidth={2.4} aria-hidden="true" />
        </button>
        {open ? null : (
          <>
            <dl className={styles.day}>
              <div>
                <dt>Calls</dt>
                <dd>{calls === null ? "–" : COUNT.format(calls)}</dd>
              </div>
              <div>
                <dt>Picked up</dt>
                <dd>{taken === null ? "–" : COUNT.format(taken)}</dd>
              </div>
              {team && idle ? (
                <div data-tone="late">
                  <dt>Not started</dt>
                  <dd>{COUNT.format(idle)}</dd>
                </div>
              ) : null}
            </dl>
            {team ? (
              <table className={styles.people}>
                <thead>
                  <tr>
                    <th scope="col">Seller</th>
                    <th scope="col">Calls</th>
                    <th scope="col">Picked up</th>
                    {held.size ? <th scope="col">Late</th> : null}
                  </tr>
                </thead>
                <tbody>
                  {sellers.slice(0, NAMED).map((one) => {
                    const day = sellerDay(one, "all");
                    const waits = held.get(one.person_id) ?? 0;
                    return (
                      <tr key={one.person_id}>
                        <th scope="row">
                          <span className={styles.face} aria-hidden="true">
                            <Face seller={one} />
                          </span>
                          <span className={styles.name}>{name(one)}</span>
                        </th>
                        {day.attempted ? (
                          <>
                            <td>
                              {COUNT.format(day.attempted)}
                              <small>
                                {" "}
                                {say(day.attempted, "call", "calls")}
                              </small>
                            </td>
                            <td>{COUNT.format(day.connected)}</td>
                          </>
                        ) : (
                          <td colSpan={2} className={styles.idle}>
                            Not started
                          </td>
                        )}
                        {held.size ? (
                          <td>{waits ? COUNT.format(waits) : ""}</td>
                        ) : null}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            ) : null}
            {rest > 0 ? (
              <button
                type="button"
                className={styles.rest}
                data-sx-feature="home_hero_team"
                onClick={() => onOpen(true)}
              >
                {rest} more
              </button>
            ) : null}
          </>
        )}
      </div>
      {open ? <div className={styles.full}>{children}</div> : null}
    </section>
  );
}

/** Figures read so soon after coming back are this opening's. */
const BACK_MS = 15_000;

/** When the person last came back to the page, after it was out of sight. */
function useCameBack(): number {
  const [at, setAt] = useState(0);
  useEffect(() => {
    const back = () => {
      if (document.visibilityState === "visible") setAt(Date.now());
    };
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
  }, []);
  return at;
}

/** The example call report, a made-up call (analysis/sample). */
const EXAMPLE = "/analysis/sample";

/** Until the first call: what the app gives, on an example; and the first steps
 *  put away and brought back, kept for this person in this company as Arrange
 *  Home keeps it. Nobody has to do them to go on. */
function StepsWays({ steps }: { steps: boolean }) {
  const [arrangement, arrange] = useArrangement();
  const away = arrangement.hidden.includes("path");
  return (
    <div className={styles.ways}>
      <Link
        className={styles.arrange}
        href={EXAMPLE}
        prefetch={false}
        data-sx-feature="home_steps_example"
      >
        See an example report
      </Link>
      {steps || away ? (
        <button
          type="button"
          className={styles.arrange}
          data-sx-feature="home_steps_skip"
          data-sx-value={away ? "on" : "off"}
          onClick={() =>
            arrange({
              ...arrangement,
              hidden: away
                ? arrangement.hidden.filter((key) => key !== "path")
                : [...arrangement.hidden, "path"],
            })
          }
        >
          {away ? "Show first steps" : "Skip for now"}
        </button>
      ) : null}
    </div>
  );
}

type Shown = "coming" | "slipping" | "takes" | "target" | null;

function Page({
  stages,
  undecided,
  me,
  side,
  onSide,
  ask,
  mine,
  floor,
}: HeroHomeProps) {
  const read = useHeroData(stages, !undecided);
  const { data, jobs, effort, revenue } = read;
  const [arrangement] = useArrangement();
  const who = useWhose();
  // Once it is there it stays: a later read changes figures, not the page.
  const [stands, setStands] = useState(false);
  if (read.settled && !stands) setStands(true);

  const there = stands
    ? (Object.keys(PICTURE) as HeroKey[]).filter((key) =>
        PICTURE[key].has(data),
      )
    : [];
  // A new day in India: yesterday's figures are gone. The outline keeps the
  // picture's place until today's are in, and Home is chosen from all of them, not from the first.
  if (stands && !read.settled && !there.length) setStands(false);
  // Decided once for this opening, so nothing changes under the eyes. Coming
  // back to it in another half of a day is another opening: the app often
  // stays open from one day to the next.
  const cameBack = useCameBack();
  const half = halfOf(data.now);
  // It opens on what the last visit kept. When this visit's own answers show
  // that the company passed a point since (its first sale), it is chosen once
  // more, right then and only while nobody has turned the pictures.
  const [openedAt] = useState(() => Date.now());
  const [looked, setLooked] = useState(false);
  const [front, setFront] = useState<HeroKey | null>(null);
  const [choice, setChoice] = useState<(Choice & { half: string }) | null>(
    null,
  );
  const [arrangedAs, setArrangedAs] = useState(arrangement);
  if (arrangedAs !== arrangement) {
    setArrangedAs(arrangement);
    setChoice(null);
    setFront(null);
  } else if (stands && choice && read.answered && !looked) {
    setLooked(true);
    const now = factsOf(data, indiaClock(data.now));
    if (
      front === null &&
      data.now - openedAt < BACK_MS &&
      choose(now).point !== choice.point
    )
      setChoice(null);
  } else if (
    stands &&
    // Anew only when nothing of what was chosen can be drawn any more.
    (!choice?.order.some((key) => there.includes(key)) ||
      (choice.half !== half &&
        data.now >= cameBack &&
        data.now - cameBack < BACK_MS))
  ) {
    const facts = factsOf(data, indiaClock(data.now));
    const can = there.filter((key) => !arrangement.hidden.includes(key));
    const next = choose(facts, can);
    const kept = stillFirst(keptFirst(who), next, facts, can, data.now);
    if (next.order.length) {
      setChoice({
        point: next.point,
        half,
        order: kept
          ? [kept, ...next.order.filter((key) => key !== kept)].slice(0, MOST)
          : next.order,
      });
      setFront(null);
    }
  }
  const smart = arrangement.mode === "smart";
  useEffect(() => {
    const first = choice?.order[0];
    if (!first || !smart) return;
    const kept = keptFirst(who);
    // The first look of a half day is what it is kept from.
    if (kept?.first === first && kept.point === choice.point) {
      const at = [kept.at, Date.now()].map(halfOf);
      if (at[0] === at[1]) return;
    }
    keepFirst(who, first, Date.now(), choice.point);
  }, [choice, smart, who]);
  const order = deckOf(arrangement, there, choice?.order ?? []);

  const [day, chooseDay] = useHomeDay();
  const [opened, setOpened] = useState(false);
  // A past day or one lead type is the whole Home's: it is open for them.
  const open = opened || day !== null || side !== "all";
  const onOpen = (next: boolean) => {
    setOpened(next);
    if (next) return;
    if (day !== null) chooseDay(null);
    if (side !== "all") onSide("all");
  };

  const here = useHomeLead();
  const go = useGo();
  const [shown, setShown] = useState<Shown>(null);
  const onAct = (act: HeroAct) => {
    if (act.kind === "call") here?.lead(act.lead.lead_id, "call", act.lead);
    else if (act.kind === "whatsapp")
      here?.lead(act.lead.lead_id, "message", act.lead);
    else if (act.kind === "lead") here?.lead(act.lead.lead_id, null, act.lead);
    else if (act.kind === "number")
      here?.lead(act.lead.lead_id, "number", act.lead);
    else if (act.kind === "go") go(act.href);
    else if (act.kind === "money") setShown(act.half);
    else setShown(act.kind);
  };
  const [arranging, setArranging] = useState(false);

  if (!stands) return <HeroOutline />;

  // The picture in front says this number itself: the row has the next job.
  const others = jobs.filter(({ key }) => key !== "late");
  // With no other job, the picture Home opens on is enough: it has its own Call.
  const waiting =
    (front ?? order[0]) === "late" && others.length
      ? others
      : order[0] === "late" && !others.length
        ? []
        : jobs;
  const firstLate = data.late?.leads[0];
  const held = new Map(
    (data.late?.sellers ?? []).flatMap(({ id, count }) =>
      id ? [[id, count] as const] : [],
    ),
  );
  const PANEL: Record<PanelKey, ReactNode> = {
    todo: (
      <Jobs
        jobs={waiting}
        onCall={
          firstLate ? () => onAct({ kind: "call", lead: firstLate }) : null
        }
      />
    ),
    team: (
      <Team effort={effort} held={held} me={me} open={open} onOpen={onOpen}>
        {arrangement.hidden.includes("ask") ? ask : null}
        {floor(arrangement.hidden.includes("mine"))}
      </Team>
    ),
    ask: ask ? <div className={styles.ask}>{ask}</div> : null,
    mine: mine ? <div className={styles.mine}>{mine}</div> : null,
  };
  const panels = panelsOf(arrangement);
  return (
    <div className={styles.home} data-hero-home="">
      {order.length ? (
        <HeroDeck
          key={`${arrangement.mode}-${arrangement.pin}-${arrangement.pictures.join()}-${smart ? choice?.half : ""}`}
          pictures={order.map((key) => PICTURE[key])}
          data={data}
          onAct={onAct}
          onFront={setFront}
        />
      ) : null}
      {data.company && !data.company.called ? (
        <StepsWays steps={order.includes("path")} />
      ) : null}
      <div
        className={styles.panels}
        data-first={panels[0]}
        data-open={open ? "" : undefined}
      >
        {/* On a computer: the team on one side, what is yours on the other. */}
        {panels.map((key) => (
          <div key={key} className={styles.panel} data-panel={key}>
            {PANEL[key]}
          </div>
        ))}
      </div>
      <button
        type="button"
        className={styles.arrange}
        data-sx-feature="home_arrange_open"
        aria-haspopup="dialog"
        onClick={() => setArranging(true)}
      >
        <SlidersHorizontal size={18} strokeWidth={2} aria-hidden="true" />
        Arrange Home
      </button>
      <ArrangeHome
        open={arranging}
        onClose={() => setArranging(false)}
        can={there}
        shown={order}
        company={data.company}
        alone={effort !== null && effort.sellers.length < 2}
      />
      {revenue ? (
        <MonthSheet
          revenue={revenue}
          open={shown === "takes"}
          onClose={() => setShown(null)}
        />
      ) : null}
      <Sheet
        data-sx-feature="home_hero_money"
        open={shown === "coming" || shown === "slipping"}
        onClose={() => setShown(null)}
        title="Money in your leads"
        hideTitle
      >
        {shown === "coming" || shown === "slipping" ? (
          <MoneyCard side="all" />
        ) : null}
      </Sheet>
      <Sheet
        data-sx-feature="home_hero_target"
        open={shown === "target"}
        onClose={() => setShown(null)}
        title="Monthly target"
      >
        {shown === "target" ? <TargetDetail /> : null}
      </Sheet>
    </div>
  );
}

export type HeroHomeProps = {
  stages: StageKeys | undefined;
  /** Home does not know yet whether this company is new. */
  undecided: boolean;
  desk: Desk["me"] | null;
  me: string | null;
  side: FloorSide;
  onSide: (side: FloorSide) => void;
  /** Today's question for the owner, and one's own tasks. */
  ask: ReactNode;
  mine: ReactNode;
  /** The team's whole Home as it was; with one's own tasks in it when they
   *  are not shown on the page. */
  floor: (withMine: boolean) => ReactNode;
};

export function HeroHome(props: HeroHomeProps) {
  return (
    <HomeLeadHost me={props.desk} onChanged={retryHome}>
      <Page {...props} />
    </HomeLeadHost>
  );
}

/** A company with nothing in it yet: nothing is read, one step is there. */
const NOTHING: Omit<HeroData, "now"> = {
  side: "all",
  month: null,
  money: null,
  moneyKnown: false,
  near: [],
  waiting: 0,
  late: null,
  calls: null,
  company: {
    since: null,
    trade: null,
    sellers: 1,
    leads: 0,
    open: 0,
    waiting: 0,
    called: false,
    warm: 0,
    sold: 0,
    sales: [],
    week: [],
  },
};
const FIRST_STEPS = [pathPicture];

/** The same page a minute after signing up: the first steps on top, what else
 *  can be set up under them. */
export function HeroStart({ children }: { children: ReactNode }) {
  const go = useGo();
  const [data] = useState<HeroData>(() => ({ ...NOTHING, now: Date.now() }));
  const [{ hidden }] = useArrangement();
  return (
    <div className={styles.home} data-hero-home="">
      {hidden.includes("path") ? null : (
        <HeroDeck
          pictures={FIRST_STEPS}
          data={data}
          onAct={(act) => {
            if (act.kind === "go") go(act.href);
          }}
          onFront={() => {}}
        />
      )}
      <StepsWays steps />
      <div className={styles.begin}>{children}</div>
    </div>
  );
}
