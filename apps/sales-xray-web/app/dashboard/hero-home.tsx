"use client";

/**
 * The team's Home for those who run it (owner, 25 Dec 2026): one big picture on
 * top (hero-deck.tsx), under it the first thing to do and the team's day, then
 * a question for the owner and one's own tasks. All of the Home before it, Team
 * | Me, the day, the lead type, Team controls, every number and way on, stands
 * whole behind "Team today", as it was. Which picture is first and what stands
 * where: hero-order.ts. The figures: hero-data.ts.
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
import { useHeroData } from "./hero-data";
import { HeroDeck } from "./hero-deck";
import styles from "./hero-home.module.css";
import { latePicture } from "./hero-late";
import { monthPicture } from "./hero-month";
import { HeroOutline } from "./hero-outline";
import {
  deckOf,
  keepFirst,
  keptFirst,
  panelsOf,
  smartFirst,
  stillFirst,
  type PanelKey,
} from "./hero-order";
import type { HeroAct, HeroKey, HeroPicture } from "./hero-types";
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
  const name = (one: SellerEffort) =>
    one.person_id === me ? "You" : displayName(one.name);
  const rest = sellers.length - NAMED;
  return (
    <section
      className={styles.team}
      data-open={open ? "" : undefined}
      aria-label="Team today"
    >
      <div className={styles.plate}>
        <button
          type="button"
          className={styles.teamHead}
          aria-expanded={open}
          data-sx-feature="home_hero_team"
          onClick={() => onOpen(!open)}
        >
          <h2>Team today</h2>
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
  // A new day in India: yesterday's figures are gone. The outline keeps the
  // picture's place until today's are in.
  else if (
    stands &&
    !read.settled &&
    !Object.values(PICTURE).some((picture) => picture.has(data))
  )
    setStands(false);

  const there = stands
    ? (Object.keys(PICTURE) as HeroKey[]).filter((key) =>
        PICTURE[key].has(data),
      )
    : [];
  // Decided once for this opening, so nothing changes under the eyes.
  const [front, setFront] = useState<HeroKey | null>(null);
  const [first, setFirst] = useState<HeroKey | null>(null);
  const [arrangedAs, setArrangedAs] = useState(arrangement);
  if (arrangedAs !== arrangement) {
    setArrangedAs(arrangement);
    setFirst(null);
    setFront(null);
  } else if (stands && first === null && there.length) {
    const shown = there.filter((key) => !arrangement.hidden.includes(key));
    const next =
      stillFirst(keptFirst(who), shown, data.now) ??
      smartFirst(data, shown, data.now);
    if (next) setFirst(next);
  }
  const smart = arrangement.mode === "smart";
  useEffect(() => {
    if (!first || !smart) return;
    if (stillFirst(keptFirst(who), [first], Date.now()) !== first)
      keepFirst(who, first, Date.now());
  }, [first, smart, who]);
  const order = deckOf(arrangement, there, first);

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
    else if (act.kind === "go") go(act.href);
    else if (act.kind === "money") setShown(act.half);
    else setShown(act.kind);
  };
  const [arranging, setArranging] = useState(false);

  if (!stands) return <HeroOutline />;

  // The picture in front says this number itself: the row has the next job.
  const others = jobs.filter(({ key }) => key !== "late");
  const waiting =
    (front ?? order[0]) === "late" && others.length ? others : jobs;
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
          key={`${arrangement.mode}-${arrangement.pictures.join()}`}
          pictures={order.map((key) => PICTURE[key])}
          data={data}
          onAct={onAct}
          onFront={setFront}
        />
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
      <ArrangeHome open={arranging} onClose={() => setArranging(false)} />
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
