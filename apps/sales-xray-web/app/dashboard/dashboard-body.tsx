"use client";

import { can } from "../organisation/roles";
import { AlertCircle } from "lucide-react";
import Link from "next/link";
import {
  useEffect,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from "react";

import type { Allowance, LibrarySubmission } from "../acquisition-client";
import { useTeamCoachingHere } from "../coaching/team-coaching-access";
import { Delta, Meter, Spark } from "../ui/kit";
import { SectionBoundary } from "../ui/section-boundary";
import { useWorkspaceAccess } from "../workspace-access";
import {
  isEmptyAccount,
  type CallActivity,
  type CallSummary,
  type ReadResult,
} from "./dashboard-data";
import { DashboardGreeting } from "./dashboard-greeting";
import { FirstRun } from "./first-run";
import { keptHomeRole, noteHomeRole } from "./home-shape";
import {
  DayBars,
  DayBarsSkeleton,
  StatusSplit,
  StatusSplitSkeleton,
} from "./dashboard-visuals";
import { RecentCallsList, RecentCallsSkeleton } from "./recent-calls";
import { Slides } from "./slides";
import { CALLS_PATH } from "../analysis-routes";
import styles from "./dashboard.module.css";
import type { SandboxFacts } from "./dashboard-data";

export type ReadState<T> =
  | { status: "loading" }
  | { status: "ready"; value: T }
  | { status: "error"; forbidden: boolean };

/** 403 means this workspace has no Sales Xray: said once, not per panel. */
export const toState = <T,>(result: ReadResult<T>): ReadState<T> =>
  result.ok
    ? { status: "ready", value: result.value }
    : { status: "error", forbidden: result.status === 403 };

const LOADING = { status: "loading" } as const;
const subscribeNothing = () => () => {};

/**
 * Owners and admins of an organisation see team-wide counts (labels say so).
 * Null while the workspace list is still loading, or could not be read: labels
 * wait as placeholders, so no label changes its words after the page appears.
 */
export function useDashboardTeam(): boolean | null {
  const access = useWorkspaceAccess();
  if (!access || access.status === "loading") return null;
  if (access.status === "unavailable" && !access.workspaces) return null;
  const current = access.workspaces?.find(
    (item) => item.tenant_id === access.context?.tenantId,
  );
  return current?.kind === "organisation" && can(current.role, "team.view");
}

/**
 * In an organisation, Home starts with sales (owner, 22 Oct 2026): owners and
 * admins see the team's, everyone else their own day. Null outside one, or
 * while the workspace list loads.
 */
export function useSalesRole(): "manager" | "seller" | null {
  const access = useWorkspaceAccess();
  const team = useDashboardTeam();
  const inOrganisation =
    access?.workspaces?.find(
      (workspace) => workspace.tenant_id === access.context?.tenantId,
    )?.kind === "organisation";
  return inOrganisation && team !== null ? (team ? "manager" : "seller") : null;
}

/**
 * Which Home to outline while the workspace list loads (home-outline.tsx): the
 * role this device saw last, a seller's until it has seen one, and none where
 * it last saw no organisation. Once the list is in, the live answer, kept for
 * the next visit (orchestrator, 9 Nov 2026).
 */
export function useHomeOutline(): "manager" | "seller" | null {
  const access = useWorkspaceAccess();
  const team = useDashboardTeam();
  const live = useSalesRole();
  const listed = team !== null && access?.workspaces !== undefined;
  const kept = useSyncExternalStore(subscribeNothing, keptHomeRole, () => null);
  useEffect(() => {
    if (listed) noteHomeRole(live ?? "none");
  }, [listed, live]);
  // Another workspace opens: the list says whose Home it is before the server
  // has confirmed the change.
  const opening = access?.workspaces?.find(
    (workspace) => workspace.tenant_id === access.context?.tenantId,
  );
  if (team !== null) return live;
  if (opening)
    return opening.kind !== "organisation"
      ? null
      : can(opening.role, "team.view")
        ? "manager"
        : "seller";
  return kept === "none" ? null : kept === "manager" ? "manager" : "seller";
}

/** A word-shaped placeholder inside a line of text, so the line keeps its height. */
function Ph({ w }: { w: string }) {
  return (
    <i
      className={styles.ph}
      style={{ "--w": w } as CSSProperties}
      aria-hidden="true"
    />
  );
}

type DashboardBodyProps = {
  team: boolean | null;
  /** The fictional AC Sandbox's contents, when this workspace is the sandbox. */
  sandbox?: SandboxFacts | null;
  /** The sales block above has drawn its content, so the sandbox card may follow. */
  salesDrawn?: boolean;
  summary?: ReadState<CallSummary | null>;
  activity?: ReadState<CallActivity | null>;
  allowance?: ReadState<Allowance>;
  recent?: ReadState<LibrarySubmission[]>;
  viewerId?: string | null;
  hiddenRecent?: number;
  onHiddenChange?: (count: number) => void;
  /** The page's one loading state: the loaded layout with placeholders. */
  skeleton?: boolean;
  /**
   * In an organisation, Home starts with sales (owner, 22 Oct 2026): this
   * block comes first. Managers still see call analysis after it; a seller
   * sees only their recent calls after it.
   */
  sales?: ReactNode;
  salesRole?: "manager" | "seller" | null;
};

/**
 * The dashboard's blocks. Its skeleton is this same tree with placeholders,
 * so the route's loading screen, the page while it reads, and the loaded
 * page share every line and edge: nothing moves when the numbers arrive.
 */
export function DashboardBody({
  team,
  sandbox = null,
  salesDrawn = false,
  summary: summaryState = LOADING,
  activity: activityState = LOADING,
  allowance: allowanceState = LOADING,
  recent: recentState = LOADING,
  viewerId = null,
  hiddenRecent = 0,
  onHiddenChange,
  skeleton = false,
  sales = null,
  salesRole = null,
}: DashboardBodyProps) {
  const summary = summaryState.status === "ready" ? summaryState.value : null;
  const activity =
    activityState.status === "ready" ? activityState.value : null;
  const recent = recentState.status === "ready" ? recentState.value : null;
  const failing = [summaryState, activityState, allowanceState, recentState]
    .map((state) => state.status)
    .includes("error");
  const settled =
    summaryState.status !== "loading" &&
    activityState.status !== "loading" &&
    recentState.status === "ready";
  const showGetStarted =
    !skeleton &&
    settled &&
    !failing &&
    isEmptyAccount(summary, activity, recent);
  const activityAllZero =
    activity !== null && activity.days.every((d) => d.analysed === 0);
  // The tile's sparkline: the last two weeks of the daily chart, today lit.
  const lastTwoWeeks = activity?.days.slice(-14).map((day) => day.analysed);
  const hydrated = useSyncExternalStore(
    subscribeNothing,
    () => true,
    () => false,
  );
  const label = (teamText: string, ownText: string, width: string) =>
    team === null ? <Ph w={width} /> : team ? teamText : ownText;

  // The sandbox's own card closes the page: the work comes first (Home
  // studio, 4 Nov 2026: leading it, the card pushed the next call under the
  // tab bar for the sandbox sellers the robot and the testers use). A sandbox
  // is always an organisation, whose Home is the sales Home, so the end is
  // the card's one place, and it is drawn there once the sales block above
  // has drawn its content. Drawn first, or under a sales block still empty,
  // it was pushed down the page as Home filled in (QA robot 474deee5, 9 Nov
  // 2026: 0.22 to 0.44 on load at 363 and 390, seen 345 times).
  const sandboxCard =
    // owner 15 Nov: the sandbox banner is gone from Home.
    process.env.NEXT_PUBLIC_SX_SANDBOX_CARD === "1" &&
    sandbox?.sandbox &&
    (!sales || salesDrawn) ? (
      <SandboxCard facts={sandbox} team={team === true} />
    ) : null;
  const content = (
    <>
      {/* One steady heading; New analysis lives in the shell, not here too.
          The workspace is named in the bar above, so the line stays put. */}
      {sales ?? (
        <header className={styles.header}>
          <DashboardGreeting
            placeholder={skeleton}
            subtitle="Last 30 days, India time"
          />
        </header>
      )}

      {showGetStarted && !sales ? (
        <FirstRun team={team ? "invite" : "create"} />
      ) : (
        <>
          {/* Sales first, call analysis second (owner, 22 Oct 2026); a
              seller's Home keeps only their recent calls below today. */}
          {/* An organisation's Home carries its own Recent calls and a way
              to every report (owner, 28 Oct 2026, bugs #70–#72: "so much
              text", "graphs and design are very terrible"): no call-analysis
              charts under it. */}
          {sales || salesRole === "seller" ? null : (
            <>
              {/* Needs attention is a dot beside the title, only while calls
                  wait (owner, 25 Oct 2026). */}
              <div className={styles.partHead}>
                {sales ? (
                  <h2 className={styles.partTitle}>Call analysis</h2>
                ) : null}
                {summary && summary.needsAttention > 0 ? (
                  <Link
                    data-sx-feature="home_dashboard_body_attention"
                    className={styles.attention}
                    href={`${CALLS_PATH}?tab=review`}
                  >
                    <span className={styles.warnDot} aria-hidden="true" />
                    {summary.needsAttention === 1
                      ? "1 call needs a look"
                      : `${summary.needsAttention} calls need a look`}
                  </Link>
                ) : null}
                {/* Every kind of report in one place (owner, 25 Oct 2026). */}
                <Link
                  data-sx-feature="home_dashboard_body_all_reports"
                  className={styles.allReports}
                  href="/reports"
                >
                  All reports
                </Link>
              </div>
              {activityState.status === "ready" &&
              summaryState.status === "ready" &&
              activity === null &&
              summary === null ? (
                <Quiet
                  text="Your call analysis shows here once a call is analysed."
                  action={{ href: "/analysis/new", label: "Analyse a call" }}
                />
              ) : (
                // Calls analysed and Reports ready, one at a time on a phone
                // (owner, 25 Oct 2026: an auto-sliding widget with page dots).
                <Slides
                  label="Dashboard figures"
                  names={["Calls analysed", "Reports ready"]}
                >
                  <dl className={styles.slideFigure}>
                    <Figure
                      id="metric-analysed"
                      label={label(
                        "Your calls analysed",
                        "Calls analysed",
                        "8em",
                      )}
                      status={activityState.status}
                      value={activity?.analysedLast30Days}
                      delta={
                        activity &&
                        (activity.analysedLast30Days ||
                          activity.analysedPrevious30Days) ? (
                          <Delta
                            value={activity.analysedLast30Days}
                            previous={activity.analysedPrevious30Days}
                          />
                        ) : null
                      }
                      context={
                        activity === null
                          ? null
                          : activity.analysedPrevious30Days ||
                              activity.analysedLast30Days
                            ? `${activity.analysedPrevious30Days} in the 30 days before`
                            : "in the last 30 days"
                      }
                      accessory={
                        lastTwoWeeks ? (
                          <span className={styles.figureSpark}>
                            <Spark
                              values={lastTwoWeeks}
                              label={`Calls analysed per day, last 14 days: ${lastTwoWeeks.join(", ")}`}
                            />
                          </span>
                        ) : null
                      }
                    />
                  </dl>
                  <dl className={styles.slideFigure}>
                    <Figure
                      id="metric-reports-ready"
                      label="Reports ready"
                      status={summaryState.status}
                      value={summary?.completed}
                      context={
                        summary === null ? null : team === null ? (
                          <Ph w="9em" />
                        ) : (
                          `of ${summary.total} ${team ? "team" : "saved"} ${summary.total === 1 ? "call" : "calls"}`
                        )
                      }
                      accessory={
                        summary && summary.total > 0 ? (
                          <span className={styles.figureShare}>
                            <Meter
                              value={summary.completed}
                              max={summary.total}
                              label={`${Math.round((summary.completed / summary.total) * 100)}% of saved calls have a ready report`}
                            />
                          </span>
                        ) : null
                      }
                    />
                  </dl>
                </Slides>
              )}

              <div className={styles.columns}>
                <section
                  className={styles.section}
                  aria-labelledby="panel-last-30-days"
                >
                  <div className={styles.sectionHead}>
                    <h2 id="panel-last-30-days">
                      {label(
                        "Your calls analysed per day",
                        "Calls analysed per day",
                        "13em",
                      )}
                    </h2>
                    <span className={styles.wideMeta}>
                      Last 30 days, India time
                    </span>
                  </div>
                  <div className={styles.surface}>
                    {activityState.status === "loading" ? (
                      <DayBarsSkeleton />
                    ) : activityState.status === "error" ? (
                      <NotLoaded />
                    ) : activity === null ? (
                      <Quiet text="Daily numbers are not available yet." />
                    ) : activityAllZero ? (
                      <Quiet text="No calls analysed in the last 30 days." />
                    ) : (
                      <SectionBoundary name="The daily chart">
                        <DayBars days={activity.days} />
                      </SectionBoundary>
                    )}
                  </div>
                </section>

                <section
                  className={styles.section}
                  aria-labelledby="panel-call-status"
                >
                  <div className={styles.sectionHead}>
                    <h2 id="panel-call-status">Call status</h2>
                    <span>
                      {label(
                        "Everyone in the organisation",
                        "All saved calls",
                        "10em",
                      )}
                    </span>
                  </div>
                  <div className={styles.surface}>
                    {summaryState.status === "loading" ? (
                      <StatusSplitSkeleton />
                    ) : summaryState.status === "error" ? (
                      <NotLoaded />
                    ) : summary === null ? (
                      <Quiet text="Call status is not available yet." />
                    ) : summary.total === 0 ? (
                      <Quiet text="No saved calls yet." />
                    ) : (
                      <SectionBoundary name="Call status">
                        <StatusSplit summary={summary} />
                      </SectionBoundary>
                    )}
                  </div>
                </section>
              </div>
            </>
          )}

          {/* Under the sales Home, an empty "Calls analysed" panel is noise:
              a new workspace has the sample report, a seller Recent calls
              (orchestrator for the owner, 27 Oct 2026). */}
          {sales ? null : (
            <section
              className={styles.section}
              aria-labelledby="panel-recent-calls"
            >
              <div className={styles.sectionHead}>
                <h2 id="panel-recent-calls">
                  {sales ? "Calls analysed" : "Recent calls"}
                </h2>
                {recent && recent.length > 0 ? (
                  <Link
                    data-sx-feature="home_dashboard_body_view_all_calls"
                    className={styles.textLink}
                    href="/analysis/calls"
                  >
                    View all calls
                    {hiddenRecent > 0 ? ` (+${hiddenRecent})` : ""}
                  </Link>
                ) : null}
              </div>
              <div className={styles.surface} data-flush="">
                {/* Rows carry dates and names in the browser's own language
                  and time zone, so a page rendered on the server (dev) draws
                  them once the app starts, in the rows' own boxes. */}
                {recentState.status === "loading" || !hydrated ? (
                  <RecentCallsSkeleton />
                ) : recentState.status === "error" ? (
                  <NotLoaded />
                ) : recent === null || recent.length === 0 ? (
                  <Quiet
                    text="No calls yet."
                    action={{ href: "/analysis/new", label: "Analyse a call" }}
                  />
                ) : (
                  <SectionBoundary name="Recent calls">
                    <RecentCallsList
                      calls={recent}
                      viewerId={viewerId}
                      onHiddenChange={onHiddenChange}
                    />
                  </SectionBoundary>
                )}
              </div>
            </section>
          )}
        </>
      )}
      {sandboxCard}
    </>
  );

  return skeleton ? (
    <div
      className={styles.page}
      role="status"
      aria-busy="true"
      aria-label="Loading your dashboard"
    >
      {content}
    </div>
  ) : (
    <div className={styles.page}>{content}</div>
  );
}

/** One figure: label, value (or why there is none), one line of context. */
function Figure({
  id,
  label,
  status,
  value,
  delta,
  context,
  accessory,
}: {
  id: string;
  label: ReactNode;
  status: "loading" | "ready" | "error";
  value: number | string | null | undefined;
  /** Change against the period before, beside the value (kit Delta). */
  delta?: ReactNode;
  context: ReactNode;
  /** A sparkline, share bar or ring at the row's end. */
  accessory?: ReactNode;
}) {
  return (
    <div className={styles.kpi} id={id}>
      <dt>{label}</dt>
      <dd>
        {status === "loading" ? (
          <i className={styles.skeletonValue} aria-hidden="true" />
        ) : status === "error" ? (
          <span className={styles.unknown}>Not loaded</span>
        ) : value === null || value === undefined ? (
          <span className={styles.unknown}>Not available yet</span>
        ) : (
          <span className={styles.valueLine}>
            <b>{value}</b>
            {delta}
          </span>
        )}
        {status === "ready" ? accessory : null}
      </dd>
      <dd className={styles.kpiContext}>
        {status === "loading" ? (
          <i className={styles.skeletonContext} aria-hidden="true" />
        ) : status === "ready" ? (
          context
        ) : null}
      </dd>
    </div>
  );
}

/** Nothing to show yet; where it is a list's first use, one way to start. */
function Quiet({
  text,
  action,
}: {
  text: string;
  action?: { href: string; label: string };
}) {
  return (
    <p className={styles.quiet}>
      {text}
      {action ? (
        <Link
          data-sx-feature="home_dashboard_body_text"
          className={styles.textLink}
          href={action.href}
        >
          {action.label}
        </Link>
      ) : null}
    </p>
  );
}

/** A failed read says so in place; the corner card offers the retry. */
function NotLoaded() {
  return (
    <p className={styles.quiet}>
      <AlertCircle size={14} aria-hidden="true" /> Not loaded. It retries by
      itself.
    </p>
  );
}

/** A brand-new account: one panel in place of zero figures and empty charts. */
/**
 * Why there is a made-up team here, what it holds, and where to look at it.
 * Insights only for those who see the team (`team`), Team coaching only where
 * the server answers it (team-coaching-access.ts).
 */
function SandboxCard({ facts, team }: { facts: SandboxFacts; team: boolean }) {
  const teamCoaching = useTeamCoachingHere() === true;
  const n = (value: number) => value.toLocaleString("en-IN");
  // Only what is there: no zeros under a promise of full numbers.
  const shown = [
    ["Fictional businesses", facts.businesses],
    ["Fictional reps", facts.representatives],
    ["Calls with reports", facts.calls],
    ["Recorded outcomes", facts.outcomes],
    ["Call history since 2017", facts.historySummaries],
  ].filter(([, value]) => Number(value) > 0) as [string, number][];
  if (!shown.length) return null;
  return (
    <section className={styles.sandbox} aria-labelledby="sandbox-title">
      <div className={styles.sandboxCopy}>
        <p className={styles.sandboxEyebrow}>
          Fictional AC Sandbox · only you and your admins see it
        </p>
        <h2 id="sandbox-title">
          A made-up sales team, so you can see Sales XRay at scale
        </h2>
      </div>
      <dl className={styles.sandboxFacts} aria-label="What the sandbox holds">
        {shown.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{n(value)}</dd>
          </div>
        ))}
      </dl>
      <nav className={styles.sandboxLinks} aria-label="Sandbox views">
        {team ? (
          <Link
            data-sx-feature="home_dashboard_body_insights_all_time"
            href="/organisation/insights?range=all"
          >
            Insights, all time
          </Link>
        ) : null}
        {teamCoaching ? (
          <Link
            data-sx-feature="home_dashboard_body_team_coaching"
            href="/coaching?view=team"
          >
            Team coaching
          </Link>
        ) : null}
        {team ? (
          <>
            <Link
              data-sx-feature="home_dashboard_body_people"
              href="/settings/team"
            >
              People
            </Link>
            <Link
              data-sx-feature="home_dashboard_body_all_calls"
              href="/analysis/calls"
            >
              All calls
            </Link>
          </>
        ) : null}
      </nav>
    </section>
  );
}
