"use client";

/**
 * Team: the people on their three steps, and every screen about them, at
 * /organisation/team. One picture stands for all of them, so a plate glides
 * from one screen to the next. Each screen has its own address (address.ts).
 */
import {
  ArrowLeft,
  Building2,
  ChevronLeft,
  UserRoundPlus,
  X,
} from "lucide-react";
import { useSearchParams } from "next/navigation";
import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { AcquisitionShell } from "../../acquisition-shell";
import { useAppRouter } from "../../shell/app-router";
import { SignedOutWelcome } from "../../shell/signed-out-welcome";
import { stepBack } from "../../shell/step-back";
import { useDesk } from "../../ui/desk";
import { tick } from "../../ui/haptics";
import { Skeleton } from "../../ui/kit";
import { NEW_COMPANY_PATH } from "../../welcome/setup-state";
import { useWorkspaceAccess } from "../../workspace-access";
import type { OrgRole } from "../organisation-api";
import { can, mayManage } from "../roles";
import {
  placeOf,
  screenHref,
  TABS,
  teamHref,
  upOf,
  type Place,
  type ScreenName,
  type Tab,
} from "./address";
import {
  CompanyScreen,
  CompanyTable,
  DetailsScreen,
  HolidaysScreen,
  HoursScreen,
  ShareScreen,
} from "./company-screens";
import { InvitedScreen, NewScreen } from "./invite-screens";
import { Go, styles } from "./kit";
import {
  DownScreen,
  OwnerDoneScreen,
  OwnerScreen,
  OwnersScreen,
  OwnerWhoScreen,
} from "./owner-screens";
import { PeoplePicture } from "./people-picture";
import {
  AwayScreen,
  GoneScreen,
  HandOverScreen,
  LeadsScreen,
  LeaveCompanyScreen,
  LeaveScreen,
  LeftScreen,
  MayScreen,
  NotHere,
  PersonScreen,
  TargetScreen,
} from "./person-screens";
import { DrawContext, Screen, type Drawn } from "./screen";
import {
  TeamProvider,
  useTeam,
  useTeamRead,
  type TeamKnown,
  type Viewer,
} from "./team-data";
import {
  MonthScreen,
  OwnScreen,
  PeopleScreen,
  TodayScreen,
} from "./team-screens";

const TAB_NAME: Record<Tab, string> = {
  today: "Today",
  people: "People",
  month: "Month",
};

/** Screens to do one thing on: the whole phone is theirs. */
const STEPS: ReadonlySet<ScreenName> = new Set([
  "may",
  "leads",
  "target",
  "away",
  "handover",
  "leave",
  "left",
  "owner-who",
  "owner",
  "owner-done",
  "down",
  "new",
  "details",
  "hours",
  "holidays",
  "share",
]);
/** They stand on their own, with no way back into what is done. */
const CLOSES: ReadonlySet<ScreenName> = new Set(["left", "owner-done", "new"]);

/** How a screen lies on a computer. */
const kindOf = ({ tab, screen }: Place, alone: boolean) =>
  screen === "hours" || screen === "holidays"
    ? "ask"
    : !screen && (tab === "people" || (tab === "month" && !alone))
      ? "list"
      : "picture";

/** What everybody may open, whoever leads the team or not. */
const OWN: ReadonlySet<ScreenName> = new Set(["away", "leave", "owners"]);
const OWN_PLACE: Place = { tab: "today", screen: null, who: null };

/** An address for whoever leads the team opens anybody else's own page. */
export function placeFor(asked: Place, viewer: Viewer): Place {
  if (can(viewer.role, "leads.manage")) return asked;
  if (!asked.screen || !OWN.has(asked.screen)) return OWN_PLACE;
  return asked.screen === "owners" ||
    asked.who?.toLowerCase() === viewer.personId.toLowerCase()
    ? asked
    : OWN_PLACE;
}

function Shown({ place }: { place: Place }) {
  const team = useTeam();
  const leads = can(team.viewer.role, "leads.manage");
  if (!leads && !place.screen) return <OwnScreen />;
  const person = team.find(place.who);
  const key = `${place.screen}:${place.who}`;
  switch (place.screen) {
    case null:
      return place.tab === "people" ? (
        <PeopleScreen />
      ) : place.tab === "month" ? (
        <MonthScreen />
      ) : (
        <TodayScreen />
      );
    case "new":
      return <NewScreen />;
    case "invited":
      return <InvitedScreen key={key} who={place.who} />;
    case "gone":
      return <GoneScreen key={key} who={place.who} />;
    case "left":
      return <LeftScreen who={place.who} />;
    case "owners":
      return <OwnersScreen />;
    case "owner-who":
      return <OwnerWhoScreen />;
    case "owner-done":
      return <OwnerDoneScreen who={place.who} />;
    case "down":
      return <DownScreen />;
    case "company":
      return <CompanyScreen />;
    case "details":
      return <DetailsScreen />;
    case "hours":
      return <HoursScreen />;
    case "holidays":
      return <HolidaysScreen />;
    case "share":
      return <ShareScreen />;
    case "target":
      if (!place.who) return <TargetScreen key={key} person={null} />;
      break;
  }
  if (!person) return <NotHere />;
  // Whoever lost the right to change somebody sees them, no more.
  const manages = !person.you && mayManage(team.viewer.role, person.role);
  switch (place.screen) {
    case "may":
      return manages ? (
        <MayScreen key={key} person={person} />
      ) : (
        <PersonScreen key={key} person={person} />
      );
    case "leave":
      return person.you && person.role !== "owner" ? (
        <LeaveCompanyScreen key={key} person={person} />
      ) : manages ? (
        <LeaveScreen key={key} person={person} />
      ) : (
        <PersonScreen key={key} person={person} />
      );
    case "leads":
      return <LeadsScreen key={key} person={person} />;
    case "target":
      return <TargetScreen key={key} person={person} />;
    case "away":
      return leads || person.you ? (
        <AwayScreen key={key} person={person} />
      ) : (
        <NotHere />
      );
    case "handover":
      return <HandOverScreen key={key} person={person} />;
    case "owner":
      return <OwnerScreen key={key} person={person} />;
    default:
      return <PersonScreen key={key} person={person} />;
  }
}

function Tabs({ tab }: { tab: Tab }) {
  const team = useTeam();
  return (
    <div className={styles.tabs} role="tablist" aria-label="Team">
      {TABS.map((item) => (
        <button
          key={item}
          data-sx-feature="team_steps_tab"
          type="button"
          role="tab"
          aria-selected={item === tab}
          onClick={() => {
            tick();
            team.tab(item);
          }}
        >
          {TAB_NAME[item]}
        </button>
      ))}
    </div>
  );
}

function Team({
  viewer,
  place,
  at,
}: {
  viewer: Viewer;
  place: Place;
  at: (href: string) => string;
}) {
  const wide = useDesk();
  const router = useAppRouter();
  const read = useTeamRead(viewer);
  const [drawn, setDrawn] = useState<Drawn | null>(null);
  const [table, setTable] = useState(false);
  const draw = useCallback((next: Drawn | null) => {
    // The last picture stays where it was, so the next one starts from it.
    setTable(next === null);
    if (next) setDrawn(next);
  }, []);
  const here = JSON.stringify(place);
  const up = at(upOf(place));
  const actions = useMemo(
    () => ({
      go: (screen: ScreenName, who?: string | null) =>
        router?.push(at(screenHref(screen, who)), { scroll: false }),
      tab: (tab: Tab) => router?.replace(at(teamHref(tab)), { scroll: false }),
      instead: (screen: ScreenName | Tab, who?: string | null) =>
        router?.replace(
          at(
            (TABS as readonly string[]).includes(screen)
              ? teamHref(screen as Tab)
              : screenHref(screen as ScreenName, who),
          ),
          { scroll: false },
        ),
      back: () => stepBack(up, router),
    }),
    [router, up, at],
  );
  const known: TeamKnown = { ...read, ...actions, wide };
  const alone = known.standing.length <= 1;
  const kind = kindOf(place, alone);
  const leads = can(viewer.role, "leads.manage");
  const company = place.screen === "company" || place.screen === "details";
  const picture = kind === "picture" && !company;
  // A new screen starts at its top and says its name to a screen reader.
  const body = useRef<HTMLDivElement>(null);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const page = body.current;
    page?.closest("main")?.scrollTo?.({ top: 0 });
    window.scrollTo?.({ top: 0 });
    const title = page?.querySelector("h1");
    title?.setAttribute("tabindex", "-1");
    title?.focus({ preventScroll: true });
  }, [here]);
  const tabs = leads && !place.screen;
  const closes = place.screen !== null && CLOSES.has(place.screen);
  const invites = can(viewer.role, "members.manage");
  return (
    <TeamProvider value={known}>
      <DrawContext.Provider value={draw}>
        <div
          className={styles.page}
          data-kind={kind}
          data-team-page=""
          data-steps={place.screen && STEPS.has(place.screen) ? "" : undefined}
        >
          <header className={styles.head}>
            <button
              data-sx-feature="team_steps_back"
              type="button"
              className={styles.round}
              aria-label={closes ? "Close" : "Back"}
              onClick={() =>
                place.screen === null
                  ? stepBack(up, router)
                  : closes
                    ? actions.tab("today")
                    : actions.back()
              }
            >
              {closes ? (
                <X aria-hidden="true" />
              ) : wide ? (
                <ArrowLeft aria-hidden="true" />
              ) : (
                <ChevronLeft aria-hidden="true" />
              )}
            </button>
            {tabs ? <Tabs tab={place.tab} /> : <span />}
            {tabs ? (
              <span className={styles.headEnd}>
                {wide ? (
                  <button
                    data-sx-feature="team_steps_company"
                    type="button"
                    className={styles.addWide}
                    onClick={() => actions.go("company")}
                  >
                    <Building2 aria-hidden="true" />
                    The company
                  </button>
                ) : null}
                {invites ? (
                  <button
                    data-sx-feature="team_steps_bring_in"
                    type="button"
                    className={wide ? styles.addWide : styles.round}
                    data-add=""
                    aria-label="Bring someone in"
                    onClick={() => actions.go("new")}
                  >
                    <UserRoundPlus aria-hidden="true" />
                    {wide ? "Bring someone in" : null}
                  </button>
                ) : null}
              </span>
            ) : (
              <span />
            )}
          </header>
          <div className={styles.body} ref={body} aria-busy={known.waiting}>
            {company ? (
              <CompanyTable whole={place.screen === "company"} />
            ) : picture ? (
              drawn && !known.waiting && !table ? (
                <PeoplePicture
                  shot={drawn.shot}
                  size={drawn.size}
                  alt={drawn.alt}
                  onOpen={
                    leads && place.screen !== "owner"
                      ? (id) =>
                          known.find(id) &&
                          !(place.screen === "person" && place.who === id) &&
                          actions.go("person", id)
                      : undefined
                  }
                />
              ) : known.waiting ? (
                <div className={styles.waiting} />
              ) : (
                <div className={styles.none} />
              )
            ) : null}
            {known.waiting ? (
              <section
                className={`${styles.say} ${styles.loading}`}
                aria-label="Loading the team"
              >
                <Skeleton height={36} width="78%" radius={12} />
                <Skeleton height={58} radius="pill" />
                <Skeleton height={128} radius={24} />
              </section>
            ) : known.failed && leads ? (
              <Screen>
                <h1>The team did not load</h1>
                <p className={styles.sub}>Check your connection.</p>
                <div className={styles.act}>
                  <Go feature="team_steps_try_again" onClick={known.refresh}>
                    Try again
                  </Go>
                </div>
              </Screen>
            ) : (
              <Shown place={place} />
            )}
          </div>
        </div>
      </DrawContext.Provider>
    </TeamProvider>
  );
}

function Route({ at }: { at: (href: string) => string }) {
  const access = useWorkspaceAccess();
  const query = useSearchParams();
  const asked = placeOf(query);
  const ready =
    access?.authenticated === true &&
    access.status === "ready" &&
    !!access.context;
  if (!ready)
    return !access ||
      access.authenticated === null ||
      access.status === "loading" ? (
      <TeamStepsSkeleton />
    ) : (
      <AcquisitionShell
        authenticated={access.authenticated === true}
        active="organisation"
      >
        <SignedOutWelcome
          title="Sign in to see your team"
          text="Each seller's day, in one place."
        />
      </AcquisitionShell>
    );
  const workspace = access.workspaces?.find(
    (item) => item.tenant_id === access.context?.tenantId,
  );
  if (workspace?.kind !== "organisation")
    return (
      <AcquisitionShell authenticated active="organisation">
        <div className={styles.page} data-kind="ask">
          <div className={styles.body}>
            <section className={styles.say}>
              <h1>You work alone here</h1>
              <p className={styles.sub}>A team starts with a company.</p>
              <div className={styles.act}>
                <Go feature="team_steps_start_company" href={NEW_COMPANY_PATH}>
                  Start a company
                </Go>
              </div>
            </section>
          </div>
        </div>
      </AcquisitionShell>
    );
  const { personId, tenantId } = access.context!;
  const viewer: Viewer = {
    personId,
    tenantId,
    role: workspace.role as OrgRole,
    company: workspace.name,
  };
  const place = placeFor(asked, viewer);
  return (
    <AcquisitionShell
      authenticated
      active="organisation"
      immersive={!!place.screen && STEPS.has(place.screen)}
    >
      <Team
        key={`${personId}:${tenantId}`}
        viewer={viewer}
        place={place}
        at={at}
      />
    </AcquisitionShell>
  );
}

export function TeamStepsSkeleton() {
  const access = useWorkspaceAccess();
  return (
    <AcquisitionShell
      authenticated={access?.authenticated === true}
      loading={!access}
      active="organisation"
    >
      <div
        className={styles.page}
        data-kind="picture"
        data-team-page=""
        aria-busy="true"
        aria-label="Loading the team"
      >
        <div className={styles.head} />
        <div className={styles.body}>
          <div className={styles.waiting} />
          <section className={`${styles.say} ${styles.loading}`}>
            <Skeleton height={36} width="78%" radius={12} />
            <Skeleton height={58} radius="pill" />
            <Skeleton height={128} radius={24} />
          </section>
        </div>
      </div>
    </AcquisitionShell>
  );
}

const asIs = (href: string) => href;

/** `at`: where a Team address opens; its own, but for a preview. */
export function TeamSteps({ at = asIs }: { at?: (href: string) => string }) {
  return (
    <Suspense fallback={<TeamStepsSkeleton />}>
      <Route at={at} />
    </Suspense>
  );
}
