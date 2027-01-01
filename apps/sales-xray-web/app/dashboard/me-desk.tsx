"use client";

/**
 * Me on a computer, New layout only (owner, desktop bench, 12 Dec 2026, from
 * Codex's Me concepts: "Inbox tab achha lag raha hai ... start here ka utna
 * bada chahiye hi nahi ... desktop se koi call karega hi nahi"). A quiet Next
 * up line, no Call button; the Work inbox (Priority, First calls, Follow-ups,
 * Tasks); then the day by time and what is done of it, side by side. The phone and Classic keep SellerBlocks.
 */

import { controlChoiceValue } from "../ui/kit";
import { ArrowRight, ChartColumn, ListChecks } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { displayName } from "../display-name";
import { forWhom, fromWhom } from "../leads/task-words";
import type { ListedTask, LeadRow } from "../leads/leads-client";
import { initials } from "../ui/kit";
import type { Side } from "../ui/side-selector";
import { HomeLeadHost } from "./home-lead";
import { retryHome, useHomeReading } from "./home-load";
import { MineToday } from "./home-mine";
import { HomeRail } from "./home-rail";
import { SIDE_WORD } from "./home-side";
import type { HomeDesk, HomeSide } from "./my-day-client";
import { QUEUE_FULL, useFollowUpCount, useLateLeads } from "./overdue";
import {
  PendingAction,
  SideBlock,
  TodayPerformance,
  leadsHref,
  onSide,
  useTaskList,
} from "./seller-home";
import { handOverAnswer } from "../leads/lead-handoff";
import { CallsClosedNote } from "../leads/calls-closed-note";
import { useGo } from "../calls/call-rows";
import styles from "./me-desk.module.css";

type Access = { inbound: boolean; cold: boolean };
type Tab = "priority" | "first" | "follow" | "tasks";

type InboxRow =
  | { kind: "lead"; at: string | null; late: boolean; lead: LeadRow }
  | { kind: "task"; at: string | null; late: boolean; task: ListedTask };

const timeOf = (at: string | null) =>
  at ? new Date(at).getTime() : Number.MAX_SAFE_INTEGER;

const sameDay = (when: Date) =>
  when.toDateString() === new Date().toDateString();

const timePart = (when: Date) =>
  when
    .toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" })
    .toUpperCase();

const dayPart = (when: Date) =>
  when.toLocaleDateString("en-IN", {
    weekday: "short",
    day: "numeric",
    month: "short",
  });

const clock = (at: string | null): string => {
  if (!at) return "";
  const when = new Date(at);
  return sameDay(when)
    ? timePart(when)
    : `${dayPart(when)} · ${timePart(when)}`;
};

/** How long since a moment, in one part: "45 min", "5 h", "3 days". */
const since = (at: string): string => {
  const minutes = Math.max(
    1,
    Math.floor((Date.now() - new Date(at).getTime()) / 60_000),
  );
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} h`;
  const days = Math.floor(minutes / (24 * 60));
  return `${days} ${days === 1 ? "day" : "days"}`;
};

/** How late a promised time is: "5 h late". */
const lateWords = (at: string | null) => (at ? `${since(at)} late` : "Late");

/** Why a lead is urgent, in one tag: its follow-up is late, or a new enquiry
 *  still waits for its first call. Null when it isn't: a Cold list waits on
 *  nobody (leads/desk-view.tsx, waiting). */
const urgentWords = (lead: LeadRow): string | null =>
  !lead.overdue
    ? null
    : lead.next_action_at || lead.stage !== "new"
      ? lateWords(lead.next_action_at)
      : lead.side === "cold"
        ? null
        : `Waiting ${since(lead.created_at)}`;

const leadHref = (id: string) => `/leads?lead=${id}`;

function NextUp({ lead }: { lead: LeadRow | null }) {
  if (!lead) return null;
  const name = displayName(lead.name);
  const urgent = urgentWords(lead);
  return (
    <p className={styles.nextUp} data-late={urgent ? "" : undefined}>
      <span className={styles.nextLabel}>Next up</span>
      <Link
        data-sx-feature="home_me_desk_next_name"
        className={styles.nextName}
        href={leadHref(lead.lead_id)}
      >
        {name}
      </Link>
      <span className={styles.nextWhy}>
        {lead.why}
        {/* A late one's tag says the time: how long ago it was. */}
        {lead.next_action_at && !urgent
          ? ` · ${clock(lead.next_action_at)}`
          : ""}
      </span>
      {urgent ? <span className={styles.tagLate}>{urgent}</span> : null}
      <Link
        data-sx-feature="home_me_desk_open_lead"
        className={styles.nextOpen}
        href={leadHref(lead.lead_id)}
      >
        Open lead
        <ArrowRight size={14} aria-hidden="true" />
      </Link>
    </p>
  );
}

/** Under a task: its lead, who gave it or whose it is, else that it is your own. */
const taskWho = (
  task: Extract<InboxRow, { kind: "task" }>["task"],
  me: string | null,
) =>
  task.lead_name
    ? displayName(task.lead_name)
    : forWhom(task, me) || fromWhom(task, me) || "Personal task";

function Row({ row, me }: { row: InboxRow; me: string | null }) {
  if (row.kind === "task") {
    const task = row.task;
    const href = task.lead_id ? leadHref(task.lead_id) : "/leads?tab=tasks";
    return (
      <li className={styles.row}>
        <span className={styles.rowIcon} data-kind="task" aria-hidden="true">
          <ListChecks size={16} />
        </span>
        <Link
          data-sx-feature="home_task_open"
          className={styles.rowMain}
          href={href}
        >
          <b>{task.title}</b>
          <small>{taskWho(task, me)}</small>
        </Link>
        <span className={row.late ? styles.tagLate : styles.tagTime}>
          {row.late ? lateWords(row.at) : clock(row.at)}
        </span>
        <Link
          data-sx-feature="home_me_desk_open"
          className={styles.rowGo}
          href={href}
        >
          Open
        </Link>
      </li>
    );
  }
  const lead = row.lead;
  const name = displayName(lead.name);
  const first = lead.stage === "new";
  const urgent = urgentWords(lead);
  return (
    <li className={styles.row}>
      <span className={styles.rowIcon} data-kind="lead" aria-hidden="true">
        {initials(name)}
      </span>
      <Link
        data-sx-feature="home_lead_open"
        className={styles.rowMain}
        href={leadHref(lead.lead_id)}
      >
        <b>{name}</b>
        <small>{first ? "First call" : lead.why}</small>
      </Link>
      <span className={urgent ? styles.tagLate : styles.tagTime}>
        {urgent ?? (first ? "New" : clock(row.at) || "Due")}
      </span>
      <Link
        data-sx-feature="home_me_desk_open"
        className={styles.rowGo}
        href={leadHref(lead.lead_id)}
      >
        Open
      </Link>
    </li>
  );
}

const TABS: { key: Tab; label: string; title: string }[] = [
  {
    key: "priority",
    label: "Priority",
    title: "Needs attention",
  },
  {
    key: "first",
    label: "First calls",
    title: "First calls",
  },
  {
    key: "follow",
    label: "Follow-ups",
    title: "Follow-ups",
  },
  {
    key: "tasks",
    label: "Tasks",
    title: "Tasks",
  },
];

const SHOWN = 6;

/** The inbox's rows, from what Home already read: the desk's queue on this
 *  side, its next planned follow-ups, and today's tasks with the late ones.
 *  The queue is the day's first leads of both sides, so a long Cold list can
 *  leave an Inbound lead out: the one Next up names is always in its tab. */
function buildRows(
  side: Side,
  queue: LeadRow[],
  next: LeadRow | null,
  upcoming: LeadRow[],
  tasks: ListedTask[] | null,
) {
  const queued = onSide(queue, side);
  const leads =
    next && !queued.some((lead) => lead.lead_id === next.lead_id)
      ? [next, ...queued]
      : queued;
  const firsts: InboxRow[] = leads
    .filter((lead) => lead.stage === "new")
    .map((lead) => ({
      kind: "lead",
      at: lead.created_at,
      late: lead.overdue === true,
      lead,
    }));
  const seen = new Set(leads.map((lead) => lead.lead_id));
  const follows: InboxRow[] = [
    ...leads.filter((lead) => lead.stage !== "new"),
    ...upcoming.filter((lead) => !seen.has(lead.lead_id)),
  ]
    .map(
      (lead): InboxRow => ({
        kind: "lead",
        at: lead.next_action_at,
        late: lead.overdue === true,
        lead,
      }),
    )
    .sort((a, b) => timeOf(a.at) - timeOf(b.at));
  const taskRows: InboxRow[] = (tasks ?? [])
    .filter((task) => task.status !== "done")
    .map(
      (task): InboxRow => ({
        kind: "task",
        at: task.starts_at,
        late: task.overdue === true,
        task,
      }),
    )
    .sort((a, b) => timeOf(a.at) - timeOf(b.at));
  return { firsts, follows, taskRows };
}

/** Still ahead after today: it needs nobody yet. */
const afterToday = (row: InboxRow) => {
  if (row.late || !row.at) return false;
  const when = new Date(row.at);
  return when.getTime() > Date.now() && !sameDay(when);
};

/** A promised call whose time hasn't come yet. */
const stillAhead = (lead: { next_action_at: string | null }) =>
  timeOf(lead.next_action_at) > Date.now();

/** What waits while a tab has no row to show: the day's queue holds only its
 *  first leads. Empty when nothing does. Under Priority `named` is a first call
 *  Next up already says, and `today` the follow-ups no card here shows. */
function leftOut(
  tab: Tab,
  total: Record<Tab, number | "wait" | null>,
  today = 0,
  named = false,
): string {
  const say = (count: number, one: string, end: string) =>
    `${count} ${one}${count === 1 ? "" : "s"} ${end} Open the full list to see ${count === 1 ? "it" : "them"}.`;
  const more = tab === "priority" && named;
  const first = (Number(total.first) || 0) - (more ? 1 : 0);
  if ((tab === "first" || tab === "priority") && first > 0)
    return say(first, more ? "more first call" : "first call", "waiting.");
  if (tab === "priority" && today > 0)
    return say(today, "follow-up", "due today.");
  if (tab !== "follow") return "";
  if (total.follow === null)
    return "Follow-ups didn't load. Open the full list to see them.";
  return Number(total.follow) > 0
    ? say(Number(total.follow), "follow-up", "planned.")
    : "";
}

function WorkInbox({
  side,
  queue,
  own,
  tasks,
  loading,
  failed,
  me,
  lateLeft = 0,
  onOther = null,
}: {
  side: Side;
  queue: LeadRow[];
  /** Late leads past the ones read here. */
  lateLeft?: number;
  own: HomeSide | null;
  tasks: ListedTask[] | null;
  loading: boolean;
  /** The leads didn't load: an empty list is no answer. */
  failed: boolean;
  me: string | null;
  /** Opens the other lead type, while someone waits for a call there. */
  onOther?: (() => void) | null;
}) {
  const [tab, setTab] = useState<Tab>("priority");
  const planned = useFollowUpCount(side);
  const reading = useHomeReading("desk");
  const { firsts, follows, taskRows } = buildRows(
    side,
    queue,
    own?.next_lead ?? null,
    own?.upcoming ?? [],
    tasks,
  );
  // What needs you today; a call promised for later waits under Follow-ups.
  // Nothing is said twice: Next up right above names its lead, and Upcoming
  // follow-ups below holds the calls still ahead.
  const named = own?.next_lead ?? null;
  const later = (own?.upcoming ?? []).filter(stillAhead);
  const ahead = new Set(later.map((lead) => lead.lead_id));
  const told = [
    ...later.filter((lead) => lead.lead_id !== named?.lead_id),
    ...(named && named.stage !== "new" ? [named] : []),
  ].filter(
    (lead) => lead.next_action_at && sameDay(new Date(lead.next_action_at)),
  ).length;
  const elsewhere = (row: InboxRow) =>
    row.kind === "lead" &&
    (row.lead.lead_id === named?.lead_id ||
      (!row.late && ahead.has(row.lead.lead_id)));
  const priority = [
    ...follows.filter((row) => row.late),
    ...taskRows.filter((row) => row.late),
    ...firsts,
    // A task still to come stands in My tasks right below, not here too.
    ...follows.filter((row) => !row.late && !afterToday(row)),
  ].filter((row) => !elsewhere(row));
  const lists: Record<Tab, InboxRow[]> = {
    priority,
    first: firsts,
    // A missed call with no time planned waits under Priority only: the
    // Follow-ups list doesn't hold it.
    follow: follows.filter((row) => row.at !== null),
    tasks: taskRows,
  };
  // Each number is the length of the list it opens, also where the day's queue
  // holds only its first leads.
  const first = Math.max(firsts.length, own?.counts?.new ?? 0);
  const total: Record<Tab, number | "wait" | null> = {
    priority: priority.length + (first - firsts.length) + lateLeft,
    first,
    follow: planned,
    tasks: taskRows.length,
  };
  const full: Record<Tab, string> = {
    // Your own leads, as counted: who sees the team's would open the team's.
    priority: leadsHref(side, { view: "to_call", who: "mine" }),
    first: leadsHref(side, { view: "to_call", step: "new", who: "mine" }),
    follow: leadsHref(side, { view: "follow_ups", who: "mine" }),
    tasks: "/leads?tab=tasks",
  };
  const current = TABS.find((one) => one.key === tab) ?? TABS[0];
  const rows = lists[tab];
  const waiting =
    loading ||
    (tab === "tasks" && tasks === null) ||
    (rows.length === 0 && total[tab] === "wait");
  const shown = Math.min(rows.length, SHOWN);
  const count = total[tab];
  const unseen =
    rows.length === 0
      ? leftOut(
          tab,
          total,
          (own?.counts?.follow_ups_today ?? 0) - told,
          named?.stage === "new",
        )
      : "";
  return (
    <section className={styles.inbox} aria-labelledby="me-inbox-title">
      <nav className={styles.tabs} aria-label="Work inbox">
        <h2 id="me-inbox-title">Work inbox</h2>
        <div role="tablist" aria-label="Work inbox">
          {TABS.map((one) => (
            <button
              data-sx-feature="home_inbox_tab_select"
              data-sx-value={controlChoiceValue(
                ["priority", "first", "follow", "tasks"],
                one.key,
              )}
              data-sx-kind="change"
              key={one.key}
              type="button"
              role="tab"
              id={`me-tab-${one.key}`}
              aria-selected={tab === one.key}
              aria-controls="me-inbox-panel"
              className={styles.tab}
              onClick={() => setTab(one.key)}
            >
              <span>{one.label}</span>
              {one.key === "priority" ? null : (
                <b>
                  {(one.key === "tasks" && tasks === null) ||
                  typeof total[one.key] !== "number"
                    ? "–"
                    : total[one.key]}
                </b>
              )}
            </button>
          ))}
        </div>
      </nav>
      <div
        className={styles.panel}
        role="tabpanel"
        id="me-inbox-panel"
        aria-labelledby={`me-tab-${tab}`}
      >
        <header className={styles.panelHead}>
          <h3>{current.title}</h3>
          <Link
            data-sx-feature="home_me_desk_open_full_list"
            className={styles.fullList}
            href={full[tab]}
          >
            Open full list
            <ArrowRight size={14} aria-hidden="true" />
          </Link>
        </header>
        {failed && rows.length === 0 && tab !== "tasks" ? (
          <p className={styles.quiet} role="alert">
            Your leads didn&apos;t load.{" "}
            <button
              data-sx-feature="home_next_call_retry"
              type="button"
              className={styles.fullList}
              disabled={reading}
              onClick={retryHome}
            >
              {reading ? "Trying…" : "Try again"}
            </button>
          </p>
        ) : waiting ? (
          <p className={styles.quiet} role="status">
            {!loading && tab === "tasks"
              ? "Loading tasks…"
              : "Loading your work…"}
          </p>
        ) : unseen ? (
          <p className={styles.quiet}>{unseen}</p>
        ) : rows.length === 0 && tab === "priority" && (named || told) ? (
          <p className={styles.quiet}>Nothing else right now.</p>
        ) : rows.length === 0 && onOther && tab !== "tasks" ? (
          <p className={styles.quiet}>
            Nothing left on {SIDE_WORD[side]}.{" "}
            <button
              data-sx-feature="home_me_desk_other_side"
              type="button"
              className={styles.fullList}
              onClick={onOther}
            >
              Go to {SIDE_WORD[side === "cold" ? "inbound" : "cold"]}
              <ArrowRight size={14} aria-hidden="true" />
            </button>
          </p>
        ) : rows.length === 0 ? (
          <p className={styles.quiet}>Nothing here right now.</p>
        ) : (
          <ul className={styles.rows}>
            {rows.slice(0, SHOWN).map((row) => (
              <Row
                key={row.kind === "task" ? row.task.task_id : row.lead.lead_id}
                row={row}
                me={me}
              />
            ))}
          </ul>
        )}
        {!waiting && shown > 0 && typeof count === "number" && count > shown ? (
          <p className={styles.count}>
            Showing {shown} of {count}
          </p>
        ) : null}
      </div>
    </section>
  );
}

export function MeDesk({
  desk,
  failed = false,
  side,
  onSide: chooseSide,
  access,
}: {
  desk: HomeDesk | null;
  /** The desk's new read failed: `desk` is what it showed last, or nothing. */
  failed?: boolean;
  side: Side;
  onSide: (side: Side) => void;
  access: Access | null;
}) {
  const { tasks, late } = useTaskList(true);
  const go = useGo();
  const shown: Side =
    access && !access.inbound && access.cold
      ? "cold"
      : access && access.inbound && !access.cold
        ? "inbound"
        : side;
  const own = desk?.sides?.[shown] ?? null;
  const all =
    tasks === null
      ? null
      : [
          ...late.filter(
            (one) => !tasks.some((task) => task.task_id === one.task_id),
          ),
          ...tasks,
        ];
  // The day's queue holds only its first leads: read this side's late ones
  // where it was cut short, so Needs attention never leaves one out.
  const queued = desk?.queue ?? [];
  const lateLeads = useLateLeads(shown, queued.length >= QUEUE_FULL);
  const known = new Set(queued.map((lead) => lead.lead_id));
  const queue = [
    ...queued,
    ...(lateLeads?.leads ?? []).filter((lead) => !known.has(lead.lead_id)),
  ];
  const beside: Side = shown === "cold" ? "inbound" : "cold";
  const more =
    access?.inbound && access.cold && desk?.sides?.[beside]?.next_lead;
  return (
    <HomeLeadHost me={desk?.me ?? null} onChanged={retryHome}>
      <div className={styles.me} data-me-desk="">
        {desk ? (
          <PendingAction
            calls={desk.unanswered}
            onFinish={(leadId, calledAt) => {
              handOverAnswer(leadId, calledAt);
              go("/leads");
            }}
          />
        ) : null}
        {access ? (
          <SideBlock
            side={shown}
            access={access}
            own={own}
            inbound={desk?.sides?.inbound ?? null}
            onSide={chooseSide}
            short
          />
        ) : null}
        {desk?.me?.calls_closed ? (
          <CallsClosedNote closed={desk.me.calls_closed} />
        ) : (
          <NextUp lead={own?.next_lead ?? null} />
        )}
        <WorkInbox
          side={shown}
          queue={queue}
          lateLeft={lateLeads ? lateLeads.total - lateLeads.leads.length : 0}
          own={own}
          tasks={all}
          loading={desk === null}
          failed={failed || (desk !== null && own === null)}
          me={desk?.me?.person_id ?? null}
          onOther={more ? () => chooseSide(beside) : null}
        />
        {/* The day once, by time, and what is done of it. The inbox above
            already holds every lead and task that waits. */}
        {desk ? (
          <HomeRail
            id="me"
            label="Your day"
            plates={[
              {
                key: "today",
                name: "Today",
                icon: ListChecks,
                body: (
                  <MineToday
                    desk={desk}
                    side={shown}
                    named={own?.next_lead?.lead_id}
                  />
                ),
              },
              {
                key: "done",
                name: "Done",
                icon: ChartColumn,
                body: (
                  <TodayPerformance
                    side={shown}
                    own={own}
                    failed={own === null}
                    other={
                      desk.sides?.[shown === "cold" ? "inbound" : "cold"] ??
                      null
                    }
                  />
                ),
              },
            ]}
          />
        ) : null}
      </div>
    </HomeLeadHost>
  );
}
