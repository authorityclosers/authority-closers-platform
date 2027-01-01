"use client";

/**
 * The team's Home for those who run it (owner, 25 Dec 2026): one big picture on
 * top (hero-deck.tsx), under it one thing at a time (home-rail.tsx): whom to
 * call now, the team's day, one's own day, the next thing to set up. All of the
 * Home before it, Team | Me, the day, the lead type, Team controls, every
 * number and way on, stands whole behind "Team today", as it was. Which picture is first and what stands
 * where: hero-rule.ts and hero-order.ts. The figures: hero-data.ts.
 */
import {
  ChevronLeft,
  ListChecks,
  PhoneOutgoing,
  SlidersHorizontal,
  Sparkles,
  UsersRound,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { useGo } from "../calls/call-rows";
import type { Desk } from "../leads/leads-client";
import { late } from "../ui/late";
import { Sheet } from "../ui/sheet";
import { ArrangeHome, useArrangement, useWhose } from "./hero-arrange";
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
import { NowPlate, TeamPlate } from "./home-plates";
import { HomeRail } from "./home-rail";
import type { FloorSide } from "./home-side";
import { MoneyCard } from "./money-card";
import { MonthSheet } from "./revenue-bar";
import type { StageKeys } from "./team-floor";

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

const SIGN: Record<PanelKey, { name: string; icon: LucideIcon }> = {
  todo: { name: "Do now", icon: PhoneOutgoing },
  team: { name: "Team", icon: UsersRound },
  mine: { name: "Yours", icon: ListChecks },
  ask: { name: "Set up", icon: Sparkles },
};

/** The whole of the team's day, in the place of the plates: its head leads
 *  back to them, where they were. */
function WholeDay({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const box = useRef<HTMLElement>(null);
  const [opened] = useState(() =>
    typeof window === "undefined" ? 0 : window.scrollY,
  );
  useEffect(() => {
    // Its first line stands where the plates stood.
    const at = box.current?.getBoundingClientRect().top ?? 0;
    if (at < 0) box.current?.scrollIntoView?.({ block: "start" });
  }, []);
  return (
    <section ref={box} className={styles.whole} aria-label={title} data-open="">
      <button
        type="button"
        className={styles.wholeHead}
        aria-expanded
        data-sx-feature="home_hero_team"
        onClick={() => {
          onClose();
          window.requestAnimationFrame?.(() =>
            window.scrollTo?.({ top: opened, behavior: "instant" }),
          );
        }}
      >
        <ChevronLeft size={22} strokeWidth={2.4} aria-hidden="true" />
        <h2>{title}</h2>
      </button>
      <div className={styles.full}>{children}</div>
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
  others: lists = null,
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

  // The picture Home opened on says this one itself, with its own Call. Not the
  // one in front: turning the pictures never changes what stands under them.
  const said = order[0] === "late" || order[0] === "fresh" ? order[0] : null;
  const fresh = data.near.filter(({ stage }) => stage === "new");
  const held = new Map(
    (data.late?.sellers ?? []).flatMap(({ id, count }) =>
      id ? [[id, count] as const] : [],
    ),
  );
  const dayName =
    effort !== null && effort.sellers.length < 2 ? "Today" : "Team today";
  const PANEL: Record<PanelKey, ReactNode> = {
    todo: (
      <NowPlate
        jobs={jobs}
        said={said}
        late={data.late?.leads ?? []}
        fresh={fresh}
        now={data.now}
        onCall={(lead) => onAct({ kind: "call", lead })}
        onWrite={(lead) => onAct({ kind: "whatsapp", lead })}
        onOpen={(lead) => onAct({ kind: "lead", lead })}
      />
    ),
    team: (
      <TeamPlate
        effort={effort}
        company={data.company}
        held={held}
        me={me}
        now={data.now}
        onOpen={() => onOpen(true)}
      />
    ),
    ask,
    mine,
  };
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
      {open ? (
        <WholeDay title={dayName} onClose={() => onOpen(false)}>
          {arrangement.hidden.includes("ask") ? ask : null}
          {floor(arrangement.hidden.includes("mine"))}
        </WholeDay>
      ) : (
        <HomeRail
          id="team"
          label="Today"
          plates={panelsOf(arrangement).map((key) => ({
            key,
            ...SIGN[key],
            ...(key === "team" && dayName === "Today"
              ? { name: "Today" }
              : null),
            body: PANEL[key],
          }))}
        />
      )}
      {lists}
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
  /** The lists beside Sales with somebody waiting: a quiet line each. */
  others?: ReactNode;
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
