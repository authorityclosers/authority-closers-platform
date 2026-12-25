"use client";

/**
 * The Leads screen's outline while it opens, light enough for the app's root
 * loading screen (design system v2, 20 Oct): only the kit, styles and the
 * shell, never the Lead Desk page or its API client.
 *
 * It is the page's own first screen in its real shapes (Leads part 05, 15 Nov
 * 2026: the old chip row and pill tabs drew here and moved when the page came):
 * the side switch, the work tabs, the stage chips with Filter, then the list's
 * card with its sort row and faithful rows. On a phone the tabs follow the tool
 * row and each lead is its own card, where the page draws them. On a computer
 * wide enough for the table, the views and the lead type share a row and the
 * list waits as the table (leads-skeleton.module.css).
 */

import {
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from "react";

import { AcquisitionShell } from "../acquisition-shell";
import { PageSkeleton } from "../shell/page-skeleton";
import { lastAsked } from "../shell/screen-transition";
import { PageHeader, Skeleton } from "../ui/kit";
import wait from "./leads-skeleton.module.css";
import styles from "./leads.module.css";
import { useTasksRoom } from "./tasks-room";

/** A list row's outline (Leads part 05): the row's own 40 avatar, its name and
 *  two lines, and its two 44 circles 56 apart. On a phone it is a ghost of
 *  the real lead card instead (owner, 15 Dec 2026: "the skeleton is cheap,
 *  lines and all"): the card's shape, avatar, name, Call and WhatsApp
 *  circles, the source line and the stage band, with one soft light sweeping
 *  across the card and the cards arriving one after another. */
export function LoadingRows({ count = 5 }: { count?: number }) {
  return (
    <>
      {Array.from({ length: count }, (_, key) => (
        <div
          key={key}
          className={styles.listLoadingRow}
          aria-hidden="true"
          style={{ "--ghost-i": key } as CSSProperties}
        >
          <Skeleton width={40} height={40} radius="circle" />
          <div className={styles.listLoadingText}>
            <Skeleton width={140} height={14} />
            <Skeleton width={120} height={11} />
            <Skeleton width={80} height={11} />
          </div>
          <span className={styles.listLoadingActions}>
            <Skeleton width={44} height={44} radius="circle" />
            <Skeleton width={44} height={44} radius="circle" />
          </span>
          <span className={styles.ghostCard}>
            <i data-ghost="face" />
            <i data-ghost="name" />
            <i data-ghost="call" />
            <i data-ghost="chat" />
            <i data-ghost="source" />
            <i data-ghost="time" />
            <i data-ghost="owner" />
            <i data-ghost="band" />
          </span>
        </div>
      ))}
    </>
  );
}

/** The table's columns after the tick and the name, as it draws them. */
const COLUMNS = ["phone", "stage", "owner", "source", "next", "last"] as const;

const COLUMN_WAIT: Record<(typeof COLUMNS)[number], ReactNode> = {
  phone: <i style={{ width: 50 }} />,
  stage: (
    <>
      <i className={wait.mark} />
      <i style={{ width: 92 }} />
    </>
  ),
  owner: (
    <>
      <i className={wait.owner} />
      <i style={{ width: 52 }} />
    </>
  ),
  source: <i style={{ width: 58 }} />,
  next: (
    <span className={wait.lines}>
      <i style={{ width: 42 }} />
      <i style={{ width: 50 }} />
    </span>
  ),
  last: (
    <span className={wait.lines}>
      <i style={{ width: 82 }} />
      <i style={{ width: 38 }} />
    </span>
  ),
};

/** Names are not all as long as each other, nor are their bars. */
const NAMES = [136, 118, 94, 72, 108, 98, 88, 112, 78, 102];

/** The leads table on its way; a phone's cards where it is a phone. */
export function TableWait() {
  return (
    <>
      <div className={wait.phone}>
        <LoadingRows />
      </div>
      <TableRows />
    </>
  );
}

/** The table's head and rows at their own heights and columns
 *  (leads-table.tsx), enough of them for a tall window. */
function TableRows({ count = 16 }: { count?: number }) {
  return (
    <div className={wait.table} aria-hidden="true">
      <div className={wait.row}>
        <span className={wait.cell}>
          <i className={wait.tick} />
        </span>
        <span className={wait.cell}>
          <i style={{ width: 38 }} />
        </span>
        {COLUMNS.map((column) => (
          <span key={column} className={wait.cell} data-col={column}>
            <i style={{ width: 40 }} />
          </span>
        ))}
      </div>
      {Array.from({ length: count }, (_, row) => (
        <div
          key={row}
          className={wait.row}
          style={{ "--i": row + 1 } as CSSProperties}
        >
          <span className={wait.cell}>
            <i className={wait.tick} />
          </span>
          <span className={wait.cell}>
            <i className={wait.face} />
            <span className={wait.lines}>
              <i style={{ width: NAMES[row % NAMES.length] }} />
              <i style={{ width: 64 + ((row * 7) % 5) * 8 }} />
            </span>
          </span>
          {COLUMNS.map((column) => (
            <span key={column} className={wait.cell} data-col={column}>
              {COLUMN_WAIT[column]}
            </span>
          ))}
        </div>
      ))}
    </div>
  );
}

const LEADS_PATH = "/leads";

/** The views inside Leads, as the bar names them; every other tab is a list. */
export const INSIDE_LEADS = {
  tasks: "Tasks",
  board: "Board",
  work: "My work",
  // The owner's one page of numbers (owner Analytics, 2 Nov 2026).
  numbers: "Analytics",
  team: "Team",
  sources: "Lead sources",
  stages: "Lead stages",
} as const;

type InsideLeads = keyof typeof INSIDE_LEADS;

const isInside = (tab: string | null): tab is InsideLeads =>
  tab !== null && Object.hasOwn(INSIDE_LEADS, tab);

/** No two tasks are as long as each other, nor are their bars. */
const TASKS = [62, 48, 56, 40, 52];

/** Tasks' lists on their way, as many and as tall as they stood last. */
export function TasksWait() {
  const room = useTasksRoom();
  return (
    <div
      className={wait.groups}
      data-count={room.length}
      data-wait=""
      aria-hidden="true"
    >
      {room.map(({ rows, height }, list) => (
        <div key={list} className={wait.group}>
          <span className={wait.groupName}>
            <Skeleton width={92} height={14} />
          </span>
          <div className={wait.taskList} style={{ height }}>
            {Array.from({ length: rows }, (_, row) => (
              <span key={row} className={wait.task}>
                <Skeleton width={26} height={26} radius="circle" />
                <span>
                  <Skeleton
                    width={`${TASKS[(row + list) % TASKS.length]}%`}
                    height={14}
                  />
                  <Skeleton
                    width={`${TASKS[(row + list) % TASKS.length] - 20}%`}
                    height={12}
                  />
                </span>
              </span>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

/** The Board's stages on their way: a head each and its cards, down to the
 *  window's foot. A phone shows one stage. */
export function BoardWait() {
  return (
    <div className={wait.columns} aria-hidden="true">
      {[84, 96, 112, 78, 92].map((width) => (
        <div key={width} className={wait.column}>
          <span>
            <Skeleton width={width} height={14} />
            <Skeleton width={34} height={20} radius="pill" />
          </span>
          {[0, 1, 2, 3, 4].map((card) => (
            <i key={card} />
          ))}
        </div>
      ))}
    </div>
  );
}

/** The view's own controls, then its body, where it has them. */
const INSIDE_OUTLINE: Partial<Record<InsideLeads, ReactNode>> = {
  tasks: (
    <div className={wait.tasks}>
      <span className={wait.addTask} aria-hidden="true">
        <Skeleton width={32} height={32} radius="circle" />
        <Skeleton width={68} height={13} />
      </span>
      <TasksWait />
    </div>
  ),
  board: (
    <div className={wait.board} aria-hidden="true">
      <span className={wait.stages}>
        <Skeleton width={127} height={40} radius="pill" />
        <Skeleton width={134} height={40} radius="pill" />
      </span>
      <Skeleton width={76} height={32} radius="pill" />
      <BoardWait />
    </div>
  ),
  work: (
    <div className={wait.work} aria-hidden="true">
      <Skeleton width={245} height={38} radius="pill" />
      <LoadingWork />
    </div>
  ),
};

/** A view inside Leads until its code is here: what its outline drew. */
export function insideWait(tab: InsideLeads) {
  return function InsideWait() {
    return INSIDE_OUTLINE[tab] ?? <PageSkeleton variant="list" />;
  };
}

/** What you did today, a line each. */
function LoadingWork() {
  return (
    <div className={wait.taskList}>
      {TASKS.map((width) => (
        <span key={width} className={wait.task}>
          <Skeleton width={26} height={26} radius="circle" />
          <span>
            <Skeleton width={`${width}%`} height={14} />
            <Skeleton width={`${width - 20}%`} height={12} />
          </span>
        </span>
      ))}
    </div>
  );
}

const subscribeNothing = () => () => {};

/** The tab an address asks for: this one's where it is Leads' already (a cold
 *  start, Back), else the pressed link's. */
function askedTab(): string | null {
  const search = /^\/leads\/?$/.test(window.location.pathname)
    ? window.location.search
    : (lastAsked().split("#")[0].split("?")[1] ?? "");
  return new URLSearchParams(search).get("tab");
}

/** Leads' outline for the view the address asks for: Tasks opens as Tasks,
 *  never first as a list of leads. */
export function LeadsWaiting() {
  const tab = useSyncExternalStore(subscribeNothing, askedTab, () => null);
  return <LeadsSkeleton tab={tab} />;
}

export function LeadsSkeleton({ tab = null }: { tab?: string | null }) {
  if (isInside(tab))
    return (
      <AcquisitionShell
        authenticated={false}
        loading
        active="leads"
        pageName={INSIDE_LEADS[tab]}
        pageUp={LEADS_PATH}
      >
        <div
          className={styles.root}
          data-tab="desk"
          aria-busy="true"
          aria-label={`Loading ${INSIDE_LEADS[tab]}`}
        >
          <PageHeader
            title={INSIDE_LEADS[tab]}
            titleInBar
            back={{ href: LEADS_PATH, label: "Leads" }}
          />
          {INSIDE_OUTLINE[tab] ?? <PageSkeleton variant="list" />}
        </div>
      </AcquisitionShell>
    );
  return (
    <AcquisitionShell authenticated={false} loading active="leads">
      <div
        className={`${styles.root} ${wait.root}`}
        data-tab="desk"
        // The phone's one look (ui/one), by its name alone: this outline is in
        // every page's code, so it brings no style of its own.
        data-one=""
        // The top bar as the page has it, from the first frame (lightbox-shell).
        data-leads-chats-here=""
        aria-busy="true"
        aria-label="Loading leads"
      >
        <div
          className={`${styles.skeletonHead} ${wait.head}`}
          aria-hidden="true"
        >
          {/* The tool row: the switch, Filter, and Sort and view. */}
          <div className={`${styles.skeletonTools} ${wait.tools}`}>
            <Skeleton height={48} radius="pill" />
            <Skeleton width={44} height={44} radius="circle" />
            <Skeleton width={44} height={44} radius="circle" />
          </div>
          <div className={`${styles.skeletonTabs} ${wait.tabs}`}>
            <Skeleton width={72} height={14} />
            <Skeleton width={100} height={14} />
            <Skeleton width={92} height={14} />
          </div>
          <div className={`${styles.skeletonChips} ${wait.chips}`}>
            <Skeleton width={125} height={32} radius="pill" />
            <Skeleton width={92} height={32} radius="pill" />
            <Skeleton width={117} height={32} radius="pill" />
            <span className={wait.end}>
              <Skeleton width={129} height={40} radius="pill" />
              <Skeleton width={78} height={40} radius="pill" />
              <Skeleton width={36} height={40} radius="circle" />
            </span>
          </div>
        </div>
        <div className={`${styles.listPanel} ${styles.skeletonCard}`}>
          <div
            className={`${styles.skeletonSort} ${wait.sort}`}
            aria-hidden="true"
          >
            <Skeleton width={150} height={14} />
          </div>
          <div className={wait.list}>
            <LoadingRows />
          </div>
          <TableRows />
        </div>
      </div>
    </AcquisitionShell>
  );
}
