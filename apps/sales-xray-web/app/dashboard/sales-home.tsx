"use client";

/**
 * Home in an organisation (owner's 28 Oct 2026 meeting, section 03: "today's
 * work on top, recent work below"; bugs #70–#72 from his Android phone).
 *
 * - Today's line, with its few controls on it: My day or Team, and for those
 *   who manage leads, Team controls behind the gear.
 * - The top four, each red until its rule is met and one tap into Leads: for
 *   the team, new leads, open leads as a share of all, late follow-ups and
 *   leads with no owner; for you, new and open leads, today's follow-ups and
 *   today's tasks.
 * - One primary action: Call the next lead (you), or review the late
 *   follow-ups (the team).
 * - The second figures sideways in a slider (the team's outcomes).
 * - The team's recent calls, with Activity beside them; then My work.
 * - A seller's Home (Leads redesign, section 6; Dipak and the owner, 30 Oct
 *   2026): today's work counting down and the pending work first; then what
 *   was done (Analyse yourself, then recent calls with Activity beside them,
 *   three each); the longest breaks last.
 *
 * Only real numbers: nothing here is estimated or invented.
 */

import { HomeHello } from "./home-hello";
import { ChartColumn, FileText, UserRoundCog, UsersRound } from "lucide-react";
import Link from "next/link";
import {
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { DayInScopeRow } from "./my-past-day";

import type { LibrarySubmission } from "../acquisition-client";
import { can } from "../organisation/roles";
import { VisitMetricsCard } from "./visit-metrics";
import { useWideHome } from "./wide-home";
import { WorkQueue } from "./work-queue";
import { FirstRun } from "./first-run";
import { MyTasks, SellerBlocks, useSidesAccess } from "./seller-home";
import { MeDesk } from "./me-desk";
import { MineToday } from "./home-mine";
import type { Side } from "../ui/side-selector";
import type { FloorSide } from "./home-side";
import { SetupRail, SetupStart } from "./home-v2";
import { ChooseFaceLine } from "../people/choose-face-once";
import { TeamFloor, type StageKeys } from "./team-floor";
import {
  HomeLoadWatch,
  keepHome,
  retryHome,
  sharedRead,
  useHomeAutoRefresh,
  useHomeAnyDay,
  useHomeRead,
} from "./home-load";
import { PullMark, usePullToRefresh } from "../shell/pull-refresh";
import { TeamDayCard, TeamDayRow, TeamDayWay } from "./day-cards";
import { FoundersBrainLink } from "./founders-brain-link";
import { MarketLink } from "./market-link";
import { FaceStep } from "./setup-step";
import { WhatYouSell } from "./what-you-sell";
import { RevenueBar } from "./revenue-bar";
import { MoneyCard, MoneyOutline } from "./money-card";
import { ControlsRoom, TeamControls } from "./team-controls";
import { readDesk, readTeam, type Desk } from "../leads/leads-client";
import { useDesktopUi } from "../shell/calm/desktop-ui";
import { OlderNotice } from "../shell/calm/older/older-notice";
import { OtherLists } from "./other-lists";
import { ScopeRow } from "./scope-row";
import type { HomeDesk } from "./my-day-client";
import { HeroOutline, useRunsTeam } from "./hero-outline";
import { late } from "../ui/late";
import { one, PlateRow } from "../ui/one/one";
import styles from "./sales-home.module.css";

/** The team's Home with its picture on top: a seller never fetches it. */
const HeroHome = late(
  () => import("./hero-home").then((home) => home.HeroHome),
  HeroOutline,
);

/** The desk, read once (and again on Retry); the last good one if a read fails. */
function useDesk(calm: boolean):
  | { status: "loading" }
  /** `stale`: what it showed last; the new read failed. */
  | { status: "ready"; desk: Desk; stale: boolean }
  | { status: "error" } {
  const { value, failed } = useHomeRead(
    calm ? "desk:fresh" : "desk",
    (signal) => (calm ? readDesk(signal, null, true) : readDesk(signal)),
  );
  return value
    ? { status: "ready", desk: value, stale: failed }
    : failed
      ? { status: "error" }
      : { status: "loading" };
}

/** All the organisation's leads, for an owner or admin; undefined until read,
 *  null if the read fails (Home then stays as it is). Read beside the desk, not
 *  after it, so a new company opens on its first steps and never on the team's
 *  page first. */
function useTeamLeadCount(enabled: boolean): number | null | undefined {
  const [total, setTotal] = useState<number | null | undefined>(undefined);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    sharedRead(
      "team:reps",
      (signal) => readTeam(signal),
      controller.signal,
    ).then(
      (team) => {
        if (controller.signal.aborted) return;
        // Team today's card has it at once.
        keepHome("team:reps", team);
        setTotal(
          Object.values(team.by_stage).reduce((sum, n) => sum + n, 0) +
            (team.unassigned ?? 0),
        );
      },
      () => {
        if (!controller.signal.aborted) setTotal((known) => known ?? null);
      },
    );
    return () => controller.abort();
  }, [enabled]);
  return total;
}

/** The stages Home's lead cards open, as the server found them by meaning; an older
 *  server (no sides) or a desk that failed keeps the first and Open Leads keys. */
function stagesOf(desk: ReturnType<typeof useDesk>): StageKeys | undefined {
  if (desk.status === "loading") return undefined;
  const side =
    desk.status === "ready" ? (desk.desk as HomeDesk).sides?.inbound : null;
  return side
    ? { newKey: side.new_key, openKey: side.open_key }
    : { newKey: "new", openKey: "open_leads" };
}

/** The team's Home: the floor, on the side the address names; the
 *  owner's own tasks beside it when they work leads. */
/** The ways on from the team's Home (owner's chosen lower Home, 08, 14 Nov
 *  2026): Performance, the team, call reports, each its tinted icon. */
export function TeamMore({ sellers }: { sellers: number }) {
  const ways = [
    {
      key: "performance",
      icon: ChartColumn,
      tone: "violet",
      title: "Performance",
      note: "Each seller's calls, talk time and breaks",
      href: "/growth",
    },
    {
      key: "team",
      icon: UsersRound,
      tone: "emerald",
      title: "Your team",
      note: sellers
        ? `${sellers} ${sellers === 1 ? "seller" : "sellers"} and how each one does`
        : "Sellers and how each one does",
      href: "/settings/team",
    },
    {
      key: "reports",
      icon: FileText,
      tone: "orange",
      title: "Call reports",
      note: "Every analysed call",
      href: "/reports",
    },
  ] as const;
  // Go deeper, as tiles (owner, live bench, 11 Dec 2026: "clearer, for
  // the team"): Performance across the top, then the team with its count
  // and the call reports, side by side.
  return (
    <section className={styles.ways} aria-labelledby="ways-title">
      <div className={styles.waysHead}>
        <h2 id="ways-title">Go deeper</h2>
      </div>
      <ul className={styles.wayTiles}>
        {ways.map((way) => {
          const Icon = way.icon;
          return (
            <li key={way.key} data-way={way.key}>
              <Link
                data-sx-feature="home_sales_way_tile"
                className={styles.wayTile}
                href={way.href}
                data-tone={way.tone}
                aria-label={`${way.title}: ${way.note}`}
              >
                {/* Quiet tiles (owner, live bench, 11 Dec 2026: "cluttered"):
                    the icon, its name, the team's size as a small badge. */}
                <span className={styles.wayIcon} aria-hidden="true">
                  <Icon size={20} strokeWidth={2} />
                  {way.key === "team" && sellers ? (
                    <b className={styles.wayCount}>{sellers}</b>
                  ) : null}
                </span>
                <strong>{way.title}</strong>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** On a phone the last two rows of the Team plate: Performance is Growth, in the
 *  bar below. */
export function TeamDoors({ sellers }: { sellers: number }) {
  return (
    <>
      <li>
        <PlateRow
          data-sx-feature="home_sales_way_tile"
          href="/settings/team"
          icon={<UserRoundCog size={20} strokeWidth={1.75} />}
          name="Your team"
          value={sellers || null}
        />
      </li>
      <li>
        <PlateRow
          data-sx-feature="home_sales_way_tile"
          href="/reports"
          icon={<FileText size={20} strokeWidth={1.75} />}
          name="Results"
        />
      </li>
    </>
  );
}

function TeamHome({
  manages,
  mine,
  me,
  stages,
  undecided,
  older,
  revenue = null,
  asking = false,
  mineHere = true,
}: {
  revenue?: ReactNode;
  /** False: one's own tasks stand on the page already (hero-home.tsx). */
  mineHere?: boolean;
  /** Whether this person manages leads is still being read. */
  asking?: boolean;
  manages: boolean;
  mine: HomeDesk | null;
  me: string | null;
  stages: StageKeys | undefined;
  /** Home does not know yet whether this company is new. */
  undecided: boolean;
  older?: number;
}) {
  const [side, setSide] = useTeamSide();
  // A phone has one place about the team (team-floor.tsx, "Team").
  const wide = useWideHome();
  return (
    <TeamFloor
      side={side}
      onSide={setSide}
      controls={manages ? <TeamControls /> : asking ? <ControlsRoom /> : null}
      revenue={revenue}
      manages={manages}
      mine={
        <>
          {manages && wide ? <TeamDayCard /> : null}
          {mineHere ? (
            <>
              {mine ? <MyTasks desk={mine} side={side} team /> : null}
              <ChooseFaceLine />
            </>
          ) : null}
        </>
      }
      me={me}
      stages={stages}
      undecided={undecided}
      older={older}
      // The team's size is in the read the floor already makes (22 Dec 2026:
      // the week's whole report was read for this one badge).
      more={wide ? (sellers) => <TeamMore sellers={sellers} /> : null}
      helpRow={
        wide ? null : manages ? <TeamDayRow /> : asking ? <TeamDayWay /> : null
      }
      doors={(sellers) => <TeamDoors sellers={sellers} />}
      money={
        manages ? <MoneyCard side={side} /> : asking ? <MoneyOutline /> : null
      }
    />
  );
}

const SIDES_KEY = "sx:home-sides";
const subscribeNothing = () => () => {};
const readKeptSides = (): string | null => {
  try {
    return window.localStorage.getItem(SIDES_KEY);
  } catch {
    return null;
  }
};

/** Which sides this seller works: the read, or while it is on the way the
 *  last answer on this device, so the Inbound | Cold selector is in its place
 *  from the first frame (the test robot, 1 Nov 2026: 0.06 at 360 px when it
 *  arrived after Today). */
export function useKeptSides(
  access: { inbound: boolean; cold: boolean } | null,
): { inbound: boolean; cold: boolean } | null {
  const kept = useSyncExternalStore(
    subscribeNothing,
    readKeptSides,
    () => null,
  );
  useEffect(() => {
    if (!access) return;
    try {
      window.localStorage.setItem(
        SIDES_KEY,
        `${Number(access.inbound)}${Number(access.cold)}`,
      );
    } catch {
      // Not kept this time; the read still answers.
    }
  }, [access]);
  if (access) return access;
  return kept === "11"
    ? { inbound: true, cold: true }
    : kept === "10"
      ? { inbound: true, cold: false }
      : kept === "01"
        ? { inbound: false, cold: true }
        : null;
}

function SellerHome({
  state,
  onDrawn,
}: {
  state: ReturnType<typeof useDesk>;
  onDrawn?: () => void;
}) {
  const calm = useDesktopUi();
  const [side, setSide] = useHomeSide();
  const access = useKeptSides(useSidesAccess());
  const answered = state.status !== "loading";
  const known = access !== null;
  useEffect(() => {
    if (known && answered) onDrawn?.();
  }, [known, answered, onDrawn]);
  // Loading and a failed read draw the same blocks in the same places, with
  // placeholders or "–" (FRAMEWORK L6: a skeleton the shape of the result;
  // the four cards and the next call never vanish on a bad network).
  // Home keeps no Taking new leads pill (Dipak's picture, 2 Nov 2026): it is
  // in Settings and on Leads.
  // A device that has never seen this seller's sides draws Today's outline at
  // once, the selector's place held, and fills both in when the sides are
  // known: never a blank page on a slow line (QA robot 4cf9a9c7 and 054a9c20,
  // 9 Nov 2026, 3G at 360 and 390), and the selector never lands above Today
  // (the test robot, 1 Nov 2026: 0.06 at 360 px). Later visits draw at once
  // from the kept answer.
  const status = access ? state.status : "loading";
  // The New layout's computer: the Work inbox Me (owner, desktop bench,
  // 12 Dec 2026); the phone and Classic keep SellerBlocks.
  if (calm)
    return (
      <MeDesk
        desk={
          access && state.status === "ready" ? (state.desk as HomeDesk) : null
        }
        failed={
          state.status === "error" || (state.status === "ready" && state.stale)
        }
        side={side}
        onSide={setSide}
        access={access}
      />
    );
  return (
    <SellerBlocks
      desk={
        access && state.status === "ready" ? (state.desk as HomeDesk) : null
      }
      state={status}
      stale={state.status === "ready" && state.stale}
      side={side}
      onSide={setSide}
      access={access}
    />
  );
}

const readSide = (): Side =>
  new URLSearchParams(window.location.search).get("side") === "cold"
    ? "cold"
    : "inbound";

/** Your day's side, Inbound or Cold (Dipak's handoff, items 05-06), kept in
 *  the address like the view, so Back returns to the same mode. Home opens on
 *  Inbound, as Leads does. */
function useHomeSide(): [Side, (next: Side) => void] {
  const side = useSyncExternalStore<Side>(onView, readSide, () => "inbound");
  const choose = (next: Side) => {
    const params = new URLSearchParams(window.location.search);
    if (next === "cold") params.set("side", "cold");
    else params.delete("side");
    const query = params.toString();
    window.history.replaceState(
      window.history.state,
      "",
      `${window.location.pathname}${query ? `?${query}` : ""}`,
    );
    window.dispatchEvent(new Event(VIEW_EVENT));
  };
  return [side, choose];
}

const readTeamSide = (): FloorSide => {
  const side = new URLSearchParams(window.location.search).get("side");
  return side === "cold" || side === "inbound" ? side : "all";
};

/** The team's lead type: both together until one is picked (22 Dec 2026), kept
 *  in the address as your own day's side is. */
function useTeamSide(): [FloorSide, (next: FloorSide) => void] {
  const side = useSyncExternalStore<FloorSide>(
    onView,
    readTeamSide,
    () => "all",
  );
  const choose = (next: FloorSide) => {
    const params = new URLSearchParams(window.location.search);
    if (next === "all") params.delete("side");
    else params.set("side", next);
    const query = params.toString();
    window.history.replaceState(
      window.history.state,
      "",
      `${window.location.pathname}${query ? `?${query}` : ""}`,
    );
    window.dispatchEvent(new Event(VIEW_EVENT));
  };
  return [side, choose];
}

type HomeView = "team" | "mine";

const VIEW_EVENT = "sx:home-view";

const readView = (): HomeView =>
  new URLSearchParams(window.location.search).get("view") === "mine"
    ? "mine"
    : "team";

const onView = (change: () => void) => {
  window.addEventListener("popstate", change);
  window.addEventListener(VIEW_EVENT, change);
  return () => {
    window.removeEventListener("popstate", change);
    window.removeEventListener(VIEW_EVENT, change);
  };
};

/** Owners and admins: Team, or My day (their own calls), kept in the address.
 *  The server draws Team and the address's choice follows on the phone, so the
 *  two never disagree (a direct ?view=mine threw a hydration error and showed
 *  "Something glitched", 25 Oct 2026). */
function useHomeView(): [HomeView, (next: HomeView) => void] {
  const view = useSyncExternalStore<HomeView>(onView, readView, () => "team");
  const choose = (next: HomeView) => {
    const params = new URLSearchParams(window.location.search);
    if (next === "mine") params.set("view", "mine");
    else params.delete("view");
    const query = params.toString();
    window.history.replaceState(
      window.history.state,
      "",
      `${window.location.pathname}${query ? `?${query}` : ""}`,
    );
    window.dispatchEvent(new Event(VIEW_EVENT));
  };
  return [view, choose];
}

/** Nothing here yet: no leads (none waiting in the team either), nothing
 *  coming up, no calls, not the sandbox. */
function brandNew(desk: HomeDesk): boolean {
  return (
    !desk.sandbox &&
    !desk.team_pool?.open &&
    desk.counts.open === 0 &&
    !desk.counts.unassigned &&
    desk.queue.length === 0 &&
    (desk.upcoming?.length ?? 0) === 0 &&
    desk.numbers.calls === 0
  );
}

/** The first steps as a picture, for who runs a company with nothing in it yet. */
const HeroStart = late(
  () => import("./hero-home").then((home) => home.HeroStart),
  HeroOutline,
);

/** Visits and bookings on desktop Home only (see wide-home.ts). */
function DesktopVisitMetrics({ scope }: { scope: "team" | "mine" }) {
  return useWideHome() ? <VisitMetricsCard scope={scope} /> : null;
}

export function SalesHome({
  manager,
  layout = "v1",
  onDrawn,
}: {
  manager: boolean;
  /** Kept for callers; Home has one layout now (28 Oct 2026). */
  team?: "v1" | "v2";
  /** "v2": a new workspace starts with steps and the sample report. */
  layout?: "v1" | "v2";
  /** The latest saved calls the dashboard already read, for Recent calls. */
  recent?: readonly LibrarySubmission[] | null;
  /**
   * Called once this block has drawn its content (the desk has answered and,
   * on My day, the seller's sides are known): the dashboard puts the sandbox
   * card after it only then, so the card never sits where this content lands
   * (QA robot 474deee5, 9 Nov 2026).
   */
  onDrawn?: () => void;
}) {
  const calm = useDesktopUi();
  const wide = useWideHome();
  const desk = useDesk(calm);
  // Pull Home down at its top, or pull the top bar, to read everything again
  // (owner, 10 Nov 2026, his OnePlus: "Refresh isn't well done").
  const { area, spinner } = usePullToRefresh(
    retryHome,
    "home_page_pull_refresh",
  );
  useHomeAutoRefresh();
  const [view, setView] = useHomeView();
  const [side, setSide] = useTeamSide();
  const runs = useRunsTeam();
  // Fetched beside Home's reads, not after them.
  useEffect(() => {
    if (manager && runs) void HeroHome.load();
  }, [manager, runs]);
  // Team | Me: Team every visit for those who manage, Me only once chosen in
  // this visit, in the address so Back returns to it. Nothing switches the
  // view after Home has drawn (owner, 10 Nov 2026, his OnePlus: on Home, even
  // as admin, he was "redirected from Team to Me"; a choice of Me remembered
  // on the device was applied once the desk had answered).
  // The screen slides in from its side when a person switches Team | Me, not
  // as Home first draws: Home's outline stands there first, and the page takes
  // its place without a flicker (home-outline.tsx).
  const [switched, setSwitched] = useState(false);
  const chooseView = (next: HomeView) => {
    setSwitched(true);
    setView(next);
  };
  // A Viewer sees the team and works no leads (Roles B, 27 Oct 2026): the Team
  // view only, with no My day and no first steps; editing stays with managers.
  // Who they are here and the stages' keys outlast a day: a new morning opens
  // with them, so what is not about today can stand at once.
  const before = useHomeAnyDay<Desk>(calm ? "desk:fresh" : "desk");
  const me =
    desk.status === "ready"
      ? desk.desk.me
      : desk.status === "loading"
        ? (before?.me ?? null)
        : null;
  const works = me === null || can(me.role, "leads.work");
  const manages = me?.can_manage === true;
  // A brand-new workspace: three first steps, not empty figures (owner, #20).
  const empty = desk.status === "ready" && works && brandNew(desk.desk);
  const teamLeads = useTeamLeadCount(manager);
  const starting = empty && (!manager || teamLeads === 0);
  // Until it is known whether this company is new.
  const undecided =
    manager &&
    (desk.status === "loading" || (empty && teamLeads === undefined));
  // Team | Me (owner, 31 Oct 2026): for those who manage sellers and work
  // leads, one toggle; the whole screen slides in from its side.
  const shown: HomeView =
    manager && (view === "team" || !works) ? "team" : "mine";
  // Founders Brain asks on the team's view: under Team | Me on a phone, beside
  // the greeting on a computer.
  // Today's question on the team's Home; a seller's has it while there is an
  // answer to read.
  const brain = !manager || shown === "team";
  // The first steps and the team's view are drawn once the desk has
  // answered; My day says so itself, once the seller's sides are known too.
  const answered = desk.status !== "loading";
  // The owner's own question, with Founders Brain's under it.
  const strip = (
    <>
      <FoundersBrainLink drawn={answered} />
      {manager ? <MarketLink drawn={answered} /> : null}
    </>
  );
  // One at a time on the team's Home: the first of them that is still open.
  const setUp = (
    <WhatYouSell drawn={answered} one>
      <FoundersBrainLink drawn={answered} one>
        <MarketLink drawn={answered} one>
          <FaceStep />
        </MarketLink>
      </FoundersBrainLink>
    </WhatYouSell>
  );
  const question = manager ? (
    <WhatYouSell drawn={answered}>{strip}</WhatYouSell>
  ) : (
    strip
  );
  useEffect(() => {
    if (answered && !undecided && (starting || shown === "team")) onDrawn?.();
  }, [answered, undecided, starting, shown, onDrawn]);
  // On a computer in the New layout, Team is the callboard below (owner,
  // desktop bench, 12 Dec 2026: "Callboard", chosen over the First calls
  // Team Home of v1.121).
  if (starting && runs && manages && layout === "v2" && desk.status === "ready")
    return (
      <div {...one(styles.home)} data-home="">
        {calm ? <ScopeRow value={view} onChange={chooseView} /> : null}
        <HeroStart>
          <SetupRail desk={desk.desk} company={setUp} />
        </HeroStart>
      </div>
    );
  if (starting)
    return (
      <div className={styles.home}>
        <HomeHello />
        {calm && manager ? (
          <ScopeRow value={view} onChange={chooseView} />
        ) : null}
        {manager ? <WhatYouSell drawn>{strip}</WhatYouSell> : null}
        {layout === "v2" ? (
          <SetupStart desk={desk.desk} manager={manager && manages} />
        ) : (
          <FirstRun team={manager && manages ? "invite" : null} />
        )}
      </div>
    );
  // The team's Home with its picture on top, for those who run the team
  // (hero-home.tsx); all of what stands below is behind its "Team today".
  if (shown === "team" && (me ? runs && manages : runs)) {
    const mine = works && desk.status === "ready" ? desk.desk : null;
    return (
      <DayInScopeRow.Provider value={manager && works}>
        <div {...one(styles.home)} data-home="" ref={area}>
          <PullMark mark={spinner} />
          <HomeLoadWatch />
          <HeroHome
            stages={stagesOf(desk)}
            undecided={undecided}
            desk={me}
            me={me?.person_id ?? null}
            side={side}
            onSide={setSide}
            ask={setUp}
            mine={mine ? <MineToday desk={mine} side={side} /> : null}
            others={
              desk.status === "ready" ? (
                <OtherLists lists={desk.desk.lists} />
              ) : null
            }
            floor={(withMine) => (
              <>
                {works ? <ScopeRow value={view} onChange={chooseView} /> : null}
                {calm ? null : <RevenueBar scope="team" />}
                <div className={styles.mode} data-mode="team" data-still="">
                  <TeamHome
                    manages={manages}
                    asking={desk.status === "loading"}
                    mine={mine}
                    mineHere={withMine}
                    me={me?.person_id ?? null}
                    stages={stagesOf(desk)}
                    undecided={undecided}
                    older={
                      calm && desk.status === "ready"
                        ? desk.desk.older
                        : undefined
                    }
                    revenue={calm ? <RevenueBar scope="team" /> : null}
                  />
                </div>
              </>
            )}
          />
        </div>
      </DayInScopeRow.Provider>
    );
  }
  const month =
    calm && shown === "team" ? null : (
      <RevenueBar
        key={`revenue-${shown}`}
        scope={shown === "team" ? "team" : "mine"}
      />
    );
  // A seller's phone: whom to call next is first, the month under the work.
  const monthLast = shown === "mine" && !calm && !wide;
  return (
    <DayInScopeRow.Provider value={manager && works}>
      <div {...one(styles.home)} data-home="" ref={area}>
        <PullMark mark={spinner} />
        <HomeLoadWatch />
        <HomeHello>{calm && brain ? question : null}</HomeHello>
        {/* No internet is said once, by every screen's own line
          (shell/offline-watch.tsx). */}
        {/* Team | Me and today's date on a row of their own, as in the
          owner's chosen Home (01_Home.png, 14 Nov 2026). */}
        {manager && works ? (
          <ScopeRow value={view} onChange={chooseView} />
        ) : null}
        {/* One question, where people look first. */}
        {brain && !calm ? question : null}
        {/* The month's revenue against its target, above both modes
          (capture-setup session, 31 Oct 2026). */}
        {/* On a computer's Team Home the strip sits under the one control row
          (Team | Me, Inbound | Cold, Updated), not between them (owner, 15 Dec
          2026: "check this empty space", "making it compact"). */}
        {monthLast ? null : month}
        <div
          key={shown}
          className={styles.mode}
          data-mode={shown}
          data-still={switched ? undefined : ""}
        >
          {shown === "team" ? (
            <TeamHome
              manages={manages}
              asking={desk.status === "loading" && me === null}
              mine={works && desk.status === "ready" ? desk.desk : null}
              me={desk.status === "ready" ? desk.desk.me.person_id : null}
              stages={stagesOf(
                desk.status === "loading" && before
                  ? { status: "ready", desk: before, stale: false }
                  : desk,
              )}
              undecided={undecided}
              older={
                calm && desk.status === "ready" ? desk.desk.older : undefined
              }
              revenue={calm ? <RevenueBar scope="team" /> : null}
            />
          ) : (
            <SellerHome state={desk} onDrawn={onDrawn} />
          )}
        </div>
        {monthLast ? month : null}
        {desk.status === "ready" ? (
          <OtherLists lists={desk.desk.lists} />
        ) : null}
        {shown === "mine" && calm && answered ? <ChooseFaceLine /> : null}
        {calm && shown === "mine" && desk.status === "ready" ? (
          <OlderNotice count={desk.desk.older} />
        ) : null}
        {/* Visits and bookings leave the New layout's computer Home (owner,
            desktop bench, 12 Dec 2026: "yeh to poora real estate ka specific
            sa tha"); Classic keeps it. */}
        {calm ? null : <DesktopVisitMetrics scope={shown} />}
        {shown === "mine" ? <WorkQueue /> : null}
      </div>
    </DayInScopeRow.Provider>
  );
}
