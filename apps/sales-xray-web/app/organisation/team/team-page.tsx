"use client";

/**
 * Team today: one row a seller, those who need help first. For whoever
 * leads the team (owner, admin, sales manager): the numbers are Home's own
 * (the Performance engine's read of today), beside the targets set here. A
 * row opens that seller's page, where late leads are handed over, a task is
 * given and a message is written.
 */
import { AlarmClock, ChevronRight, ShieldCheck, Target } from "lucide-react";
import Link from "next/link";
import { useMemo, useState, useSyncExternalStore } from "react";

import { AcquisitionShell } from "../../acquisition-shell";
import {
  retryHome,
  useHomeAutoRefresh,
  useHomeRead,
} from "../../dashboard/home-load";
import { displayName } from "../../display-name";
import { readTeam } from "../../leads/leads-client";
import {
  readTeamTargets,
  type SellerTargets,
} from "../../leads/team-engine-client";
import { readEffort } from "../../performance/performance-client";
import { SlideText } from "../../report-library/call-parts";
import { DaySummaryRow } from "../../settings/day-summary";
import { SignedOutWelcome } from "../../shell/signed-out-welcome";
import { PageHeader, Skeleton, SkeletonRow } from "../../ui/kit";
import { useWorkspaceAccess } from "../../workspace-access";
import { Initials, Ring } from "../family";
import family from "../family.module.css";
import { can } from "../roles";
import { TargetsSheet } from "./targets-sheet";
import styles from "./team.module.css";
import {
  count,
  teamGroups,
  teamRows,
  teamTotals,
  type TeamRow,
} from "./team-rows";

const BACK = { href: "/dashboard", label: "Home" };
/** A long list shows this many of a group first. */
const FIRST = 15;

const everyMinute = (onChange: () => void) => {
  const timer = window.setInterval(onChange, 30_000);
  return () => window.clearInterval(timer);
};
const thisMinute = () => Math.floor(Date.now() / 60_000);
const noMinute = () => 0;

function Loading() {
  return (
    <div className={styles.page} aria-busy="true" aria-label="Loading the team">
      <Skeleton height={124} radius={22} />
      <div className={family.card}>
        {Array.from({ length: 6 }, (_, index) => (
          <SkeletonRow key={index} avatar={44} />
        ))}
      </div>
    </div>
  );
}

export function TeamSkeleton() {
  const access = useWorkspaceAccess();
  return (
    <AcquisitionShell
      authenticated={access?.authenticated === true}
      loading={!access}
      active="organisation"
    >
      <PageHeader title="Team today" back={BACK} />
      <Loading />
    </AcquisitionShell>
  );
}

function Seller({ row, you }: { row: TeamRow; you: boolean }) {
  const name = you ? "You" : displayName(row.name);
  const idle = row.needs.includes("no_calls") || row.needs.includes("quiet");
  const share = row.target ? Math.min(1, row.calls / row.target) : null;
  return (
    <li>
      <Link
        data-sx-feature="team_seller_open"
        className={styles.seller}
        href={`/organisation/people/${encodeURIComponent(row.personId)}`}
      >
        <Initials
          name={row.name}
          id={row.personId}
          photo={row.photo}
          size={44}
        />
        <span className={styles.who}>
          <strong>
            <SlideText>{name}</SlideText>
          </strong>
          <small data-tone={idle ? "action" : undefined}>{row.status}</small>
        </span>
        <span className={styles.day}>
          {row.calls || row.target ? (
            <>
              <strong>
                {row.target ? (
                  <>
                    {row.calls}
                    <i> of {row.target}</i>
                  </>
                ) : (
                  count(row.calls, "call")
                )}
              </strong>
              {row.talked ? <small>{row.talked} talked</small> : null}
            </>
          ) : null}
        </span>
        <ChevronRight className={styles.go} size={18} aria-hidden="true" />
        {share !== null || row.late ? (
          <span className={styles.under}>
            {share !== null ? (
              <span
                className={styles.bar}
                data-tone={
                  share >= 1 ? "good" : row.behind ? "action" : undefined
                }
                aria-hidden="true"
              >
                <i style={{ transform: `scaleX(${share})` }} />
              </span>
            ) : null}
            {row.late ? (
              <span className={family.chip} data-tone="amber">
                <AlarmClock aria-hidden="true" />
                {count(row.late, "late follow-up")}
              </span>
            ) : null}
          </span>
        ) : null}
      </Link>
    </li>
  );
}

function Group({
  title,
  rows,
  me,
}: {
  title: string;
  rows: readonly TeamRow[];
  me: string | null;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, FIRST);
  return (
    <section aria-label={title}>
      <h2 className={styles.groupTitle}>
        {title}
        <span>{rows.length}</span>
      </h2>
      <ul className={`${family.card} ${styles.sellers}`}>
        {shown.map((row) => (
          <Seller key={row.personId} row={row} you={row.personId === me} />
        ))}
        {rows.length > shown.length ? (
          <li>
            <button
              data-sx-feature="team_show_all"
              type="button"
              className={styles.more}
              onClick={() => setAll(true)}
            >
              Show all {rows.length}
            </button>
          </li>
        ) : null}
      </ul>
    </section>
  );
}

export function TeamDay({
  me,
  mayInvite,
}: {
  me: string | null;
  mayInvite: boolean;
}) {
  useHomeAutoRefresh();
  // Home's own keys where Home reads the same, so the page opens with them.
  const effort = useHomeRead("effort:1", (signal) => readEffort(1, signal));
  const team = useHomeRead("team:reps", (signal) => readTeam(signal), false);
  const aims = useHomeRead(
    "team:targets",
    (signal) => readTeamTargets(signal),
    false,
  );
  // What was just saved stands until the next read brings it.
  const [saved, setSaved] = useState<{
    over: unknown;
    sellers: SellerTargets[];
  } | null>(null);
  const [setting, setSetting] = useState(false);
  const minute = useSyncExternalStore(everyMinute, thisMinute, noMinute);
  const targets = useMemo(
    () =>
      (saved?.over === aims.value ? saved?.sellers : null) ??
      aims.value?.sellers ??
      [],
    [saved, aims.value],
  );
  const rows = useMemo(
    () =>
      effort.value
        ? teamRows({
            effort: effort.value,
            team: team.value,
            targets,
            now: minute * 60_000,
          })
        : [],
    [effort.value, team.value, targets, minute],
  );
  // All three together, so no row moves once it is on the screen; a read that
  // fails leaves its part out instead of holding the page.
  const waiting =
    (!effort.value && !effort.failed) ||
    (!team.value && !team.failed) ||
    (!aims.value && !aims.failed);
  if (waiting) return <Loading />;
  if (!effort.value)
    return (
      <div className={styles.empty} role="status">
        <p>The team didn&apos;t load.</p>
        <button
          data-sx-feature="team_try_again"
          type="button"
          className={family.neutral}
          onClick={retryHome}
        >
          Try again
        </button>
      </div>
    );
  if (!rows.length)
    return (
      <div className={styles.empty}>
        <p>Your sellers&apos; day shows here once they join.</p>
        {mayInvite ? (
          <Link
            data-sx-feature="team_invite"
            className={family.primary}
            href="/settings/team?invite=1"
          >
            Invite your team
          </Link>
        ) : null}
      </div>
    );
  const totals = teamTotals(rows);
  const facts = [
    totals.talked ? `${totals.talked.toLocaleString("en-IN")} talked` : null,
  ].filter(Boolean);
  const aimed = totals.target > 0;
  return (
    <div className={styles.page}>
      <section
        className={family.hero}
        data-ringless={aimed ? undefined : ""}
        aria-label="The team today"
      >
        {aimed ? (
          <Ring
            done={totals.aimedCalls}
            total={totals.target}
            label={`${totals.aimedCalls} of ${totals.target} calls today`}
          >
            <b>{Math.round((totals.aimedCalls / totals.target) * 100)}%</b>
            <small>of target</small>
          </Ring>
        ) : null}
        <div className={family.heroBody}>
          <h2 className={family.heroTitle}>
            {totals.calls
              ? `${count(totals.calls, "call")} today`
              : "No calls yet today"}
          </h2>
          {facts.length ? (
            <p className={family.heroLine}>{facts.join(", ")}</p>
          ) : null}
          {aims.value ? (
            <div className={family.heroActions}>
              <button
                data-sx-feature="team_targets_open"
                type="button"
                className={aimed ? family.outline : family.primary}
                onClick={() => setSetting(true)}
              >
                <Target size={17} aria-hidden="true" />
                {aimed ? "Targets" : "Set daily targets"}
              </button>
            </div>
          ) : null}
        </div>
      </section>
      {teamGroups(rows).map((group) => (
        <Group key={group.key} title={group.title} rows={group.rows} me={me} />
      ))}
      <ul className={`${family.card} ${styles.links}`} aria-label="More">
        <DaySummaryRow />
        <li>
          <Link
            data-sx-feature="team_people_roles"
            className={family.row}
            href="/settings/team"
          >
            <span className={family.tile}>
              <ShieldCheck aria-hidden="true" />
            </span>
            <span className={family.rowTitle}>People and roles</span>
            <ChevronRight className={family.chevron} aria-hidden="true" />
          </Link>
        </li>
      </ul>
      <TargetsSheet
        open={setting}
        onClose={() => setSetting(false)}
        people={rows}
        who="Everyone"
        current={targets}
        onSaved={(sellers) => setSaved({ over: aims.value, sellers })}
      />
    </div>
  );
}

export function TeamRoute() {
  const access = useWorkspaceAccess();
  const ready =
    access?.authenticated === true &&
    access.status === "ready" &&
    !!access.context;
  if (!ready)
    return !access ||
      access.authenticated === null ||
      access.status === "loading" ? (
      <TeamSkeleton />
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
  const leads =
    workspace?.kind === "organisation" && can(workspace.role, "leads.manage");
  return (
    <AcquisitionShell authenticated active="organisation">
      <PageHeader title="Team today" back={BACK} />
      {leads ? (
        <TeamDay
          key={`${access.context?.personId}:${access.context?.tenantId}`}
          me={access.context?.personId ?? null}
          mayInvite={can(workspace.role, "members.manage")}
        />
      ) : (
        <div className={styles.page}>
          <section className={family.hero} data-ringless="">
            <div className={family.heroBody}>
              <h2 className={family.heroTitle}>
                This page is for whoever leads the team.
              </h2>
              <div className={family.heroActions}>
                {/* A seller's own calls and leads, in the same words. */}
                {workspace &&
                can(workspace.role, "leads.work") &&
                access.context ? (
                  <Link
                    data-sx-feature="team_own_day"
                    className={family.primary}
                    href={`/organisation/people/${encodeURIComponent(access.context.personId)}`}
                  >
                    See your day
                  </Link>
                ) : null}
                <Link
                  data-sx-feature="team_home"
                  className={family.neutral}
                  href="/dashboard"
                >
                  Home
                </Link>
              </div>
            </div>
          </section>
        </div>
      )}
    </AcquisitionShell>
  );
}
