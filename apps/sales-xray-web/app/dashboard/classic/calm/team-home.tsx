// Classic computer Home, frozen as v1.122.0 shipped it (b651c72). Shown only at
// 900 px and wider on the Classic layout; phones and New use ../ (sx-uiux gate rule:
// existing desktop stays unchanged; new desktop work goes behind New). 12 Dec 2026.
"use client";

import {
  CalendarDays,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  Clock3,
  ContactRound,
  Phone,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

import { displayName } from "../../../display-name";
import {
  firstName,
  readLeadsPerDay,
  readTeam,
  type LeadRow,
  type Team,
} from "../../../leads/leads-client";
import { waCall, type SlaReport } from "../../../leads/whatsapp-client";
import { can } from "../../../organisation/roles";
import { readEffort } from "../../../performance/performance-client";
import { useProfileFirstName } from "../../../profile-first-name";
import { useWorkspaceAccess } from "../../../workspace-access";
import { DaySheet } from "../day-sheet";
import { greetingFor, useGreetingHour } from "../../dashboard-greeting";
import {
  dayName,
  indiaToday,
  noonOf,
  shiftDay,
  useHomeDay,
} from "../../home-day";
import { useHomeRead } from "../home-load";
import { ModeSwitch } from "../mode-switch";
import { readRevenue } from "../../revenue-client";
import { todayLine } from "../scope-row";
import {
  arrival,
  FIRST_CALL_GOAL,
  readFirstCalls,
  readLeadSetup,
  TO_CALL_TODAY,
  waitingMinutes,
} from "./team-home-data";
import {
  CallActivityCard,
  PlanMinutes,
  RecentReports,
  ReportRows,
  TeamToday,
  useReadyReports,
} from "./team-home-details";
import styles from "./team-home.module.css";

const clock = new Intl.DateTimeFormat("en-IN", {
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
  timeZone: "Asia/Kolkata",
});
const dateLine = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "full",
  timeZone: "Asia/Kolkata",
});
const amount = new Intl.NumberFormat("en-IN", {
  notation: "compact",
  maximumFractionDigits: 2,
});
const tones = ["rose", "blue", "mint", "amber", "blue", "violet"];

function tick(change: () => void) {
  const timer = window.setInterval(change, 30_000);
  return () => window.clearInterval(timer);
}

const currentMinute = () => Math.floor(Date.now() / 60_000) * 60_000;
const noMinute = () => 0;
const initials = (name: string) =>
  name
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toUpperCase();

function timeLabel(at: string) {
  return clock.format(Date.parse(at)).toUpperCase();
}

function rupees(value: number) {
  const parts = amount.formatToParts(value);
  return `₹${parts.map(({ type, value }) => (type === "compact" ? ` ${value}` : value)).join("")}`;
}

function leadUrl(lead: LeadRow, call = false) {
  return `/leads#lead=${encodeURIComponent(lead.lead_id)}${call ? "&call=1" : ""}`;
}

function HomeLead({
  lead,
  now,
  index,
}: {
  lead: LeadRow;
  now: number;
  index: number;
}) {
  const minutes = waitingMinutes(lead, now);
  const late = minutes > FIRST_CALL_GOAL;
  const name = displayName(lead.name);
  const primary = index === 0;
  return (
    <li className={styles.lead} data-first={primary || undefined}>
      <span
        className={styles.avatar}
        data-tone={tones[index % tones.length]}
        aria-hidden="true"
      >
        {initials(name)}
      </span>
      <div className={styles.leadName}>
        <Link data-sx-feature="home_team_lead_open" href={leadUrl(lead)}>
          {name}
        </Link>
        <span
          title={[lead.interest, lead.source_label].filter(Boolean).join(" · ")}
        >
          {[lead.interest, lead.city].filter(Boolean).join(" · ") ||
            lead.source_label}
          {" → "}
          {lead.owner_name ? (
            displayName(lead.owner_name)
          ) : (
            <b data-alert="">No person</b>
          )}
        </span>
      </div>
      <div className={styles.wait}>
        <b data-alert={late || undefined}>
          waiting{" "}
          {minutes >= 60 ? `${Math.floor(minutes / 60)} h` : `${minutes} min`}
        </b>
        <span>Came in {timeLabel(arrival(lead))}</span>
      </div>
      <div className={styles.callCell}>
        {lead.phone_last4 || lead.phone ? (
          <Link
            data-sx-feature="home_team_call"
            className={styles.call}
            href={leadUrl(lead, true)}
            data-primary={primary || undefined}
            aria-label={`Call ${name}`}
            prefetch={false}
          >
            <Phone size={16} aria-hidden="true" />
            {primary ? `Call ${firstName(name)}` : null}
          </Link>
        ) : (
          <span
            className={styles.call}
            aria-label="No phone number"
            title="No phone number"
          >
            <Phone size={16} aria-hidden="true" />
          </span>
        )}
      </div>
    </li>
  );
}

function SetupCard({
  workspace,
  team,
  mayInvite,
}: {
  workspace: string;
  team: Team | null;
  mayInvite: boolean;
}) {
  const key = `sx:home-setup-hidden:${workspace}`;
  const [hidden, setHidden] = useState(() => {
    try {
      return localStorage.getItem(key) === indiaToday();
    } catch {
      return false;
    }
  });
  const { value } = useHomeRead("calm-home:lead-setup", readLeadSetup);
  if (hidden || !team || !value) return null;
  const steps = [
    [!mayInvite || team.reps.length > 1, "Invite team", "/settings/team"],
    [value.connected, "Connect Facebook & Instagram", "/settings/sources"],
    [value.forms, "Choose forms", "/settings/sources"],
    [value.routed, "Who gets new leads", "/settings/lead-rules"],
    [value.tested, "Send a test lead", "/settings/apps"],
  ] as const;
  const next = steps.find(([done]) => !done);
  if (!next) return null;
  return (
    <section className={styles.setup} aria-label="Setup guide">
      <div>
        <h2>Set up your workspace</h2>
        <p>
          {steps.filter(([done]) => done).length} of {steps.length} done
        </p>
      </div>
      <Link data-sx-feature="home_team_setup_next" href={next[2]}>
        {next[1]} <ChevronRight size={14} aria-hidden="true" />
      </Link>
      <button
        data-sx-feature="home_team_skip_for_now"
        type="button"
        onClick={() => {
          try {
            localStorage.setItem(key, indiaToday());
          } catch {
            /* The current view can still dismiss it. */
          }
          setHidden(true);
        }}
      >
        Skip for now
      </button>
    </section>
  );
}

export function CalmTeamHome({
  newStep,
  onMe,
}: {
  newStep: string | null;
  onMe: () => void;
}) {
  const access = useWorkspaceAccess();
  const workspace = access?.workspaces?.find(
    (item) => item.tenant_id === access.context?.tenantId,
  );
  const organisationReports =
    workspace?.role === "owner" || workspace?.role === "admin";
  const reports = useReadyReports(organisationReports);
  const [selection, setSelection] = useState<"first" | "reports" | null>(null);
  const tabsId = useId();
  const name = useProfileFirstName();
  const hour = useGreetingHour();
  const now = useSyncExternalStore(tick, currentMinute, noMinute);
  const [day, chooseDay] = useHomeDay();
  const [picking, setPicking] = useState(false);
  const [panel, setPanel] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      setPanel(document.querySelector<HTMLElement>("[data-calm-home-panel]"));
    });
    return () => window.cancelAnimationFrame(frame);
  }, []);
  const today = indiaToday();
  const shownDay = day ?? today;
  const before = shiftDay(shownDay, -1);
  const { value: queue, failed } = useHomeRead(
    `calm-home:queue:${newStep ?? ""}`,
    (signal) => readFirstCalls(newStep, signal),
  );
  const { value: team } = useHomeRead("calm-home:team", readTeam);
  const { value: effort } = useHomeRead(
    `calm-home:effort:${shownDay}`,
    (signal) => readEffort(1, signal, false, day ?? undefined),
  );
  const { value: leads } = useHomeRead(
    `calm-home:leads:${shownDay}`,
    (signal) => readLeadsPerDay(before, shownDay, null, signal),
  );
  const { value: revenue } = useHomeRead("calm-home:revenue", (signal) =>
    readRevenue("team", signal),
  );
  const { value: sla } = useHomeRead(`calm-home:sla:${shownDay}`, (signal) =>
    waCall<SlaReport>(`/reports/sla?start=${shownDay}&end=${shownDay}`, {
      signal,
    }),
  );
  const rows = queue?.rows ?? [];
  const tab =
    selection ??
    (queue && rows.length === 0 && !queue.more ? "reports" : "first");
  const late = rows.filter(
    (lead) => waitingMinutes(lead, now) > FIRST_CALL_GOAL,
  ).length;
  const current = leads?.days.find((item) => item.day === shownDay)?.count;
  const previous = leads?.days.find((item) => item.day === before)?.count;
  const delta =
    current === undefined || previous === undefined ? null : current - previous;
  const inTime = sla?.sellers.reduce((total, item) => total + item.inTime, 0);
  const measured = sla?.sellers.reduce(
    (total, item) => total + item.inTime + item.breached,
    0,
  );
  const share =
    measured && inTime !== undefined
      ? Math.round((100 * inTime) / measured)
      : null;
  const median = effort?.inbound.first_call_minutes;
  const missed = day ? null : effort?.inbound.not_called_back;
  const unassigned = team?.unassigned;
  const alerts =
    (missed ?? 0) > 0 || (unassigned ?? 0) > 0 ? (
      <section className={styles.alerts} aria-label="Needs you now">
        <header>
          <h2>Needs you now</h2>
          <Link data-sx-feature="home_team_all_alerts" href="/leads/alerts">
            All alerts
          </Link>
        </header>
        {missed ? (
          <Link
            data-sx-feature="home_team_missed_calls"
            className={styles.alert}
            href="/leads/alerts?kind=missed_call"
          >
            <span data-tone="rose">{missed}</span>
            <div>
              <b>Missed calls</b>
              <small>Call back ›</small>
            </div>
          </Link>
        ) : null}
        {unassigned ? (
          <Link
            data-sx-feature="home_team_leads_with_no_person"
            className={styles.alert}
            href="/leads?tab=all&stage=open&who=unassigned&side=inbound"
          >
            <span data-tone="amber">{unassigned}</span>
            <div>
              <b>Leads with no person</b>
              <small>Assign ›</small>
            </div>
          </Link>
        ) : null}
      </section>
    ) : null;

  return (
    <section className={styles.home} data-home="" data-calm-home="">
      {panel
        ? createPortal(
            <div className={styles.panelColumn}>
              {alerts}
              {day === null && <TeamToday effort={effort} now={now} />}
              {can(workspace?.role, "billing.view") && <PlanMinutes />}
              <RecentReports calls={reports.calls} />
            </div>,
            panel,
          )
        : null}
      <header className={styles.header}>
        <p>
          {greetingFor(hour)}
          {name ? `, ${name}` : ""} ·{" "}
          {dateLine.format(noonOf(today)).replace(/ \d{4}$/, "")}
        </p>
        <div className={styles.controls}>
          <ModeSwitch
            value="team"
            onChange={(scope) => {
              if (scope === "mine") onMe();
            }}
          />
          <button
            data-sx-feature="home_team_picking"
            className={styles.day}
            type="button"
            aria-haspopup="dialog"
            onClick={() => setPicking(true)}
          >
            <CalendarDays size={15} aria-hidden="true" />
            {day
              ? dayName(day)
              : `Today, ${todayLine(noonOf(today)).replace(",", "")}`}
            <ChevronDown size={14} aria-hidden="true" />
          </button>
        </div>
        <DaySheet
          open={picking}
          onClose={() => setPicking(false)}
          day={day}
          onPick={chooseDay}
        />
      </header>
      <h1>
        {!queue
          ? "First calls"
          : rows.length === 0 && !queue.more
            ? "Nobody is waiting."
            : queue.more
              ? "Leads are waiting for a first call."
              : rows.length === 1
                ? "1 lead is waiting for a first call."
                : `${rows.length} leads are waiting for a first call.`}
      </h1>
      <p className={styles.summary}>
        {failed && !queue
          ? "The call list couldn’t load."
          : late
            ? `${queue?.more ? "At least " : ""}${late} ${late === 1 ? "has" : "have"} waited more than ${FIRST_CALL_GOAL} minutes.`
            : "New leads come first, longest wait at the top."}
      </p>
      <div className={styles.grid}>
        <section
          className={styles.queue}
          aria-label="To call today"
          aria-busy={
            (tab === "first"
              ? !queue && !failed
              : !reports.calls && !reports.failed) || undefined
          }
        >
          <header className={styles.tabs}>
            <div
              className={styles.tabButtons}
              role="tablist"
              aria-label="Calls on Home"
              onKeyDown={(event) => {
                if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
                event.preventDefault();
                const next = tab === "first" ? "reports" : "first";
                setSelection(next);
                event.currentTarget
                  .querySelector<HTMLButtonElement>(`[data-tab="${next}"]`)
                  ?.focus();
              }}
            >
              <button
                data-sx-feature="home_team_never_called"
                data-sx-value="first"
                data-sx-kind="change"
                type="button"
                role="tab"
                data-tab="first"
                id={`${tabsId}-first`}
                aria-selected={tab === "first"}
                aria-controls={`${tabsId}-panel`}
                tabIndex={tab === "first" ? 0 : -1}
                onClick={() => setSelection("first")}
              >
                Never called{" "}
                {queue && (
                  <small>
                    {rows.length}
                    {queue.more ? "+" : ""}
                  </small>
                )}
              </button>
              <button
                data-sx-feature="home_team_reports_ready"
                data-sx-value="reports"
                data-sx-kind="change"
                type="button"
                role="tab"
                data-tab="reports"
                id={`${tabsId}-reports`}
                aria-selected={tab === "reports"}
                aria-controls={`${tabsId}-panel`}
                tabIndex={tab === "reports" ? 0 : -1}
                onClick={() => setSelection("reports")}
              >
                Reports ready{" "}
                {reports.count !== null && <small>{reports.count}</small>}
              </button>
            </div>
            {tab === "first" && queue && (
              <span className={styles.live}>
                <span>Live</span>
              </span>
            )}
            {tab === "reports" ? (
              <Link
                data-sx-feature="home_team_all_calls"
                className={styles.allReports}
                href="/analysis/calls?tab=ready"
              >
                All calls <ChevronRight size={16} aria-hidden="true" />
              </Link>
            ) : (
              <Link
                data-sx-feature="home_team_to_call_today"
                href={TO_CALL_TODAY}
              >
                To call today{queue ? ` · ${queue.toCall}` : ""}
                <ChevronRight size={16} aria-hidden="true" />
              </Link>
            )}
          </header>
          <div
            id={`${tabsId}-panel`}
            role="tabpanel"
            aria-labelledby={`${tabsId}-${tab}`}
            className={styles.tabPanel}
          >
            {tab === "reports" ? (
              <ReportRows reports={reports} />
            ) : queue ? (
              rows.length ? (
                <ol className={styles.list}>
                  {rows.slice(0, 6).map((lead, index) => (
                    <HomeLead
                      key={lead.lead_id}
                      lead={lead}
                      now={now}
                      index={index}
                    />
                  ))}
                </ol>
              ) : (
                <p className={styles.empty}>
                  There are no new leads waiting for a first call.
                </p>
              )
            ) : failed ? null : (
              <div
                className={styles.loading}
                aria-label="Loading first calls"
              />
            )}
          </div>
          {tab === "first" && (
            <footer className={styles.queueFoot}>
              <Clock3 size={14} aria-hidden="true" /> Goal: a first call within{" "}
              {FIRST_CALL_GOAL} minutes of Came in.
            </footer>
          )}
        </section>
        <div className={styles.side}>
          <section className={styles.goal} aria-label="First response">
            <div className={styles.ring}>
              <svg viewBox="0 0 120 120" aria-hidden="true">
                <circle cx="60" cy="60" r="50" pathLength="100" />
                {share !== null && share > 0 && (
                  <circle
                    cx="60"
                    cy="60"
                    r="50"
                    pathLength="100"
                    strokeDasharray={`${share} 100`}
                  />
                )}
              </svg>
              <strong>
                {share ?? "—"}
                {share !== null && <small>%</small>}
              </strong>
            </div>
            <div>
              <h2>
                {sla
                  ? `First response within ${sla.settings.minutes} min`
                  : "First response"}
              </h2>
              {measured ? (
                <p>
                  <b>{inTime}</b> of {measured} within target
                </p>
              ) : (
                <p>No response rate yet</p>
              )}
              <small>
                {median == null
                  ? "First call median unavailable"
                  : `First call median ${median} min`}
              </small>
            </div>
          </section>
          <div className={styles.figures}>
            <Link
              data-sx-feature="home_team_figure"
              className={styles.figure}
              href="/leads?view=all&who=team"
            >
              <h2>
                <ContactRound size={15} aria-hidden="true" />{" "}
                {day ? "New leads" : "Leads today"}
              </h2>
              <strong>{current ?? "—"}</strong>
              <small>
                {delta === null
                  ? dayName(shownDay)
                  : delta === 0
                    ? "Same as previous day"
                    : `${delta > 0 ? "Up" : "Down"} ${Math.abs(delta)} from ${day ? "previous day" : "yesterday"}`}
              </small>
            </Link>
            <Link
              data-sx-feature="home_team_growth_open"
              className={styles.figure}
              data-tone="violet"
              href="/growth"
            >
              <h2>
                <CircleCheck size={15} aria-hidden="true" /> Bookings
              </h2>
              <strong>{revenue?.deals ?? "—"}</strong>
              <small>
                {revenue && revenue.won > 0 && revenue.currency === "INR"
                  ? `${rupees(revenue.won)} this month`
                  : "This month"}
              </small>
            </Link>
          </div>
          {workspace &&
          (workspace.role === "owner" || workspace.role === "admin") ? (
            <SetupCard
              key={workspace.tenant_id}
              workspace={workspace.tenant_id}
              team={team}
              mayInvite={can(workspace.role, "members.manage")}
            />
          ) : null}
          <CallActivityCard team={organisationReports} />
          {queue && queue.followUps.length > 0 ? (
            <section className={styles.followUps}>
              <header>
                <h2>Follow-ups due</h2>
                <Link
                  data-sx-feature="home_team_to_call_today"
                  href={TO_CALL_TODAY}
                >
                  To call today <ChevronRight size={14} aria-hidden="true" />
                </Link>
              </header>
              {queue.followUps.slice(0, 3).map(({ lead, at }) => (
                <Link
                  data-sx-feature="home_team_lead_open"
                  key={lead.lead_id}
                  href={leadUrl(lead)}
                >
                  {displayName(lead.name)}{" "}
                  <time dateTime={at}>{timeLabel(at)}</time>
                </Link>
              ))}
            </section>
          ) : null}
        </div>
      </div>
    </section>
  );
}
