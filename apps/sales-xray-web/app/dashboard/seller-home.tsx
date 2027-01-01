"use client";

/**
 * A seller's Home, as Dipak's picture (owner order, 2 Nov 2026,
 * docs/handoffs/dipak-home-20261102; his own design, 4 Nov 2026): the work to
 * do. Each block below stands alone, in the picture's order:
 *  0. Pending action: a call still waiting for its answer, only while one is.
 *  1. Inbound Leads | Cold Leads, only for someone with both; on Cold, one row
 *     when fresh inbound leads wait.
 *  2. Today's overview: Interested and Demo done by the company's own names,
 *     the leads nearest a sale first; then New leads (Inbound) or Unworked leads (Cold), Open
 *     leads, Follow-ups (the side's own) and Tasks (shared, never a call),
 *     each a coloured icon, its number, a label and one caption (the owner's
 *     pick, 10 Nov 2026: H5 Smart lists); Tasks shows a box per task due
 *     today, ticked when done (H3). Each tile opens the exact list it counts.
 *  3. Next action: one customer, and Call now or Start Cold Calling.
 *  4. Today's list: today's tasks and the follow-ups due today in time order,
 *     five at most; a late one's time in red with the word Late (H1), its kind
 *     under its words and a line between rows (H4).
 *  5. Done today: Attempted, Connected, Talk time and Follow-ups done, each
 *     beside a ring (H2) and opening the calls or follow-ups it counts.
 * Recent calls and Upcoming follow-ups left Me with that pick: Calls has the
 * calls, and today's follow-ups are in Today's list. The pieces are in
 * smart-home.tsx. The desk carries both sides, so the selector switches with
 * no second read.
 */

import {
  ArrowRight,
  CalendarCheck,
  CalendarClock,
  CalendarDays,
  ChartColumn,
  Check,
  ChevronRight,
  Clock,
  Layers,
  ListChecks,
  Phone,
  PhoneCall,
  PhoneOutgoing,
  Plus,
  RotateCw,
  Sparkles,
  SquareCheck,
  ThumbsUp,
  UserPlus,
  UserRound,
  X,
} from "lucide-react";
import Link from "next/link";
import {
  Fragment,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type HTMLAttributes,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

import { displayName } from "../display-name";
import { ActionSheet } from "../leads/action-sheet";
import { arrivedAt, cameInAt } from "../leads/arrival";
import { AddTaskSheet } from "../leads/add-task-sheet";
import { useTasksChanged } from "../leads/tasks-changed";
import { forWhom, fromWhom } from "../leads/task-words";
import { useRowGestures } from "../leads/gestures";
import { trackControlGesture } from "../telemetry-controls";
import {
  CallRows,
  outcomeLine,
  rowFromActivity,
  useGo,
  useWeekActivity,
  weekCalls,
  type WeekActivity,
} from "../calls/call-rows";
import { CallRowsSkeleton } from "../calls/call-rows-skeleton";
import { putAway, readGone } from "../leads/finish-row";
import { CallBand } from "../leads/call-band";
import { CallsClosedNote } from "../leads/calls-closed-note";
import { indiaToday } from "./home-day";
import { HomeLeadHost, useHomeLead } from "./home-lead";
import { LeadMeta } from "./lead-meta";
import { ChosenDaySheet, DayInScopeRow, PastDayButton } from "./my-past-day";
import {
  handOverAnswer,
  handOverCall,
  handOverRound,
} from "../leads/lead-handoff";
import {
  ago,
  deskRequest,
  nextCallTime,
  readTasks,
  snoozeTask,
  taskAction,
  type TaskSnoozeChoice,
  type ListedTask,
  type Unanswered,
  type CallsClosed,
} from "../leads/leads-client";
import { callLogStatus, inPhoneApp } from "../leads/native-phone";
import { notify } from "../notice-center";
import { CallLens } from "../ui/call-lens/call-lens";
import { initials } from "../ui/kit";
import { SlideText } from "../report-library/call-parts";
import { SideSelector, type Side } from "../ui/side-selector";
import { SIDE_WORD, type FloorSide } from "./home-side";
import { ChooseFaceLine } from "../people/choose-face-once";
import { HomeRail, usePlateCount } from "./home-rail";
import { FaceStep } from "./setup-step";
import { SlotLayout } from "../ui/slots/slot-layout";
import { SELLER_HOME } from "./home-slots/plans";
import { MyTargetsCard } from "./day-cards";
import { moveNextCall } from "./home-later";
import {
  homeFailed,
  keepHome,
  retryHome,
  sharedRead,
  useHomeKept,
  useHomeReading,
} from "./home-load";
import { LaterSheet, SwipeRow, type Later } from "./home-swipe";
import { noteHomeShort, noteHomeTasks } from "./home-shape";
import { breakLength } from "./home-today";
import { Count } from "./metric-pager";
import type { HomeDesk, HomeSide } from "./my-day-client";
import {
  QUEUE_OVERDUE_HREF,
  openQueueOverdue,
  retryQueue,
  useQueueOverdue,
} from "./queue-overdue";
import { StageGlyph } from "../leads/journey/stage-glyph";
import { stageTone } from "../leads/journey/stage-look";
import styles from "./seller-home.module.css";
import {
  CallMark,
  DoneToday,
  SmartCounter,
  TaskMarks,
  TaskMarksWait,
  TickMark,
  TodayList,
  TodayRow,
  type CounterTone,
  type DoneFigure,
} from "./smart-home";
import { talkOrDash } from "./talk-time";
import { phoneHome, useWideHome } from "./wide-home";
import { one } from "../ui/one/one";

/** Which lead types this seller works: GET /sides (Leads session, 31 Oct). */
type SidesAccess = { inbound: boolean; cold: boolean };
const SIDES_KEY = "sides:mine";
const INBOUND_ALONE: SidesAccess = { inbound: true, cold: false };

/** Both types, until an owner access setting exists (handoff: owner decides). */
export function useSidesAccess(enabled = true): SidesAccess | null {
  // What it was last time, at once; the read only refreshes it.
  const last = useHomeKept<SidesAccess>(SIDES_KEY);
  const [access, setAccess] = useState<SidesAccess | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    deskRequest<{
      inbound?: { leads?: number };
      cold?: { imported?: number };
    }>("/sides?scope=mine", { signal: controller.signal }).then(
      (sides) => {
        const next = {
          inbound: (sides?.inbound?.leads ?? 0) > 0,
          cold: (sides?.cold?.imported ?? 0) > 0,
        };
        keepHome<SidesAccess>(SIDES_KEY, next);
        setAccess(next);
      },
      () => {
        if (!controller.signal.aborted) setFailed(true);
      },
    );
    return () => controller.abort();
  }, [enabled]);
  // Not known: Inbound alone, the default, with no selector.
  return access ?? last ?? (failed ? INBOUND_ALONE : null);
}

/** What a follow-up is for. The app's own "Call back Asha Rao" under Asha Rao
 *  is "Call back": the row has just said the name. */
export const followWhy = (note: string, name: string) =>
  note.toLowerCase() === `call back ${name.toLowerCase()}` ? "Call back" : note;

/** A Leads list address, on the side picked, or both (Leads opens on Inbound,
 *  To Call). */
export function leadsHref(
  side: FloorSide,
  query: Record<string, string>,
): string {
  const params = new URLSearchParams(query);
  // Said always: without one, Leads opens on the person's usual side.
  params.set("side", side);
  const text = params.toString();
  return text ? `/leads?${text}` : "/leads";
}

const CLOCK = new Intl.DateTimeFormat("en-US", {
  hour: "numeric",
  minute: "2-digit",
  timeZone: "Asia/Kolkata",
});
const DAY = new Intl.DateTimeFormat("en-IN", {
  weekday: "short",
  day: "numeric",
  month: "short",
  timeZone: "Asia/Kolkata",
});
const IST_DATE = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" });

/** A time with its day when it isn't today (QA, 31 Oct 2026: "10:00 AM",
 *  but which day?): "Tomorrow, 10:00 AM", "Mon, 3 Nov, 10:00 AM". */
const whenDay = (at: string | null) => {
  if (!at) return "";
  const date = new Date(at);
  const day = IST_DATE.format(date);
  const today = IST_DATE.format(new Date());
  const tomorrow = IST_DATE.format(new Date(Date.now() + 86_400_000));
  const said = CLOCK.format(date);
  // One way to write a time on a phone: "10:00 am", as the rows do.
  const time = phoneHome() ? said.toLowerCase() : said;
  if (day === today) return time;
  if (day === tomorrow) return `Tomorrow, ${time}`;
  return `${DAY.format(date)}, ${time}`;
};

/** As whenDay, with today said: "Today, 5:00 PM" (05_Home_Lower). */
const dayWhen = (at: string | null) => {
  const said = whenDay(at);
  return at && IST_DATE.format(new Date(at)) === IST_DATE.format(new Date())
    ? `Today, ${said}`
    : said;
};

/**
 * When, as a stack on a row's right (owner, live bench, 11 Dec 2026: one row
 * kit for tasks and follow-ups, the right side used): the day in a word over
 * the time, and under them the row's kind or stage.
 */
function WhenStack({
  at,
  late = false,
  tone,
  children,
}: {
  at: string | null;
  late?: boolean;
  /** violet for a task, orange for a follow-up; red when late. */
  tone: "violet" | "orange";
  children?: ReactNode;
}) {
  const said = late ? `Late, ${whenDay(at)}` : dayWhen(at);
  const cut = said.lastIndexOf(", ");
  const day = cut === -1 ? said : said.slice(0, cut);
  const time = cut === -1 ? "" : said.slice(cut + 2);
  return (
    <span className={styles.rowSide} aria-hidden="true">
      {at ? (
        <span
          className={styles.whenStack}
          data-tone={tone}
          data-late-time={late || undefined}
        >
          <b>{day}</b>
          {time ? <small>{time}</small> : null}
        </span>
      ) : null}
      {children}
    </span>
  );
}

/** The Follow-ups list a follow-up sits in: Due Today until midnight, then
 *  Upcoming (bug report #92: Home's next follow-ups run from now, so one later
 *  today opened Upcoming, which starts tomorrow, and the list was empty). */
export const followUpsDay = (at: string | null): "today" | "upcoming" =>
  at && IST_DATE.format(new Date(at)) <= IST_DATE.format(new Date())
    ? "today"
    : "upcoming";

/** A task's type tag: its lead's side, or General for a task of your own. */
type TaskTag = Side | "general";
const TAG_WORDS: Record<TaskTag, string> = {
  inbound: "Inbound",
  cold: "Cold",
  general: "General",
};
const tagOf = (task: ListedTask): TaskTag | null =>
  !task.lead_id
    ? "general"
    : ((task as ListedTask & { lead_side?: Side | null }).lead_side ?? null);

/** Today's tasks with done and undo: the box ticks at once and goes back if
 *  the server says no, so the screen never shows work that didn't happen. */
export function useTaskList(withLate = false) {
  const today = useTodayTasks(withLate);
  const { tasks, setTasks, late, setLate } = today;
  const done = (task: ListedTask) => {
    const next = task.status === "done" ? "undo" : "done";
    const before = tasks ?? [];
    const beforeLate = late;
    const flip = (list: ListedTask[]) =>
      list.map(
        (item): ListedTask =>
          item.task_id === task.task_id
            ? { ...item, status: next === "done" ? "done" : "open" }
            : item,
      );
    const put = (list: ListedTask[], saved: ListedTask) =>
      list.map((item) => (item.task_id === saved.task_id ? saved : item));
    setTasks(flip(before));
    setLate(flip(beforeLate));
    taskAction(task, next).then(
      (saved) => {
        setTasks(put(before, saved));
        setLate(put(beforeLate, saved));
      },
      () => {
        setTasks(before);
        setLate(beforeLate);
      },
    );
  };
  return {
    tasks,
    late,
    overdue: today.overdue,
    failed: today.failed,
    reload: today.reload,
    done,
  };
}

const TODAY_KEY = "tasks:today";
const LATE_KEY = "tasks:late";
const NONE_LATE: ListedTask[] = [];
type Today = { tasks: ListedTask[]; overdue: number };

/** The Tasks page's Today, and how many are overdue: one truth with Tasks
 *  (persona QA, 31 Oct 2026: Home and Tasks counted different tasks). With
 *  `withLate`, the overdue ones themselves too, for a seller's Today's list:
 *  Tasks moves a task to Overdue a while after its time, and Home never showed
 *  it again (owner's pick, 10 Nov 2026: late in red, never hidden). */
export function useTodayTasks(withLate = false): {
  tasks: ListedTask[] | null;
  late: ListedTask[];
  overdue: number | null;
  failed: boolean;
  setTasks: (next: ListedTask[]) => void;
  setLate: (next: ListedTask[]) => void;
  reload: () => void;
} {
  // What Today showed last in this workspace, so a return to Home (QA robot
  // 27a7dd88) and a new start of the app draw the tasks at once, and the read
  // only refreshes them.
  const last = useHomeKept<Today>(TODAY_KEY);
  const lastLate = useHomeKept<ListedTask[]>(LATE_KEY);
  const [tasks, setShown] = useState<ListedTask[] | null>(null);
  const [overdue, setOverdue] = useState<number | null>(null);
  const [late, setLateShown] = useState<ListedTask[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // Home left open past midnight in India reads the new day's tasks.
  const day = indiaToday();
  useEffect(() => {
    const controller = new AbortController();
    // The attempt is part of the key: a task just added is always read anew.
    const list = (view: "today" | "overdue") =>
      sharedRead(
        `tasks:${view}:${attempt}`,
        (signal) => readTasks(view, signal),
        controller.signal,
      );
    list("today").then(
      (list) => {
        if (controller.signal.aborted) return;
        const overdue = list.counts.overdue ?? 0;
        keepHome<Today>(TODAY_KEY, { tasks: list.tasks, overdue }, day);
        setShown(list.tasks);
        setOverdue(overdue);
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        homeFailed(TODAY_KEY, error);
        homeFailed(LATE_KEY, error);
        setFailed(true);
      },
    );
    // The late ones are extra: when they don't load, Today's still shows.
    if (withLate)
      list("overdue").then(
        (list) => {
          if (controller.signal.aborted) return;
          keepHome<ListedTask[]>(LATE_KEY, list.tasks, day);
          setLateShown(list.tasks);
        },
        () => undefined,
      );
    return () => controller.abort();
  }, [attempt, withLate, day]);
  const reload = useCallback(() => {
    setFailed(false);
    setAttempt((value) => value + 1);
  }, []);
  // A task added anywhere (the header's +, a lead) shows at once (218, 219).
  useTasksChanged(reload);
  // A task ticked here is kept as ticked.
  const lastOverdue = last?.overdue ?? 0;
  const setTasks = useCallback(
    (next: ListedTask[]) => {
      setShown(next);
      keepHome<Today>(TODAY_KEY, { tasks: next, overdue: lastOverdue });
    },
    [lastOverdue],
  );
  const setLate = useCallback(
    (next: ListedTask[]) => {
      setLateShown(next);
      if (withLate) keepHome<ListedTask[]>(LATE_KEY, next);
    },
    [withLate],
  );
  return {
    tasks: tasks ?? last?.tasks ?? null,
    late: late ?? (withLate ? lastLate : null) ?? NONE_LATE,
    overdue: overdue ?? last?.overdue ?? null,
    failed,
    setTasks,
    setLate,
    reload,
  };
}

function Head({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className={styles.head}>
      <h2 id={id}>{title}</h2>
      {children ? <div className={styles.headEnd}>{children}</div> : null}
    </div>
  );
}

function SeeAll({ href }: { href: string }) {
  return (
    <Link
      data-sx-feature="home_seller_see_all"
      className={styles.seeAll}
      href={href}
    >
      See all
      <ArrowRight size={16} aria-hidden="true" />
    </Link>
  );
}

const never = () => () => undefined;

/** 0. Pending action (Dipak's design, 4 Nov 2026): the newest call still
 *  waiting for its answer, on its own card, only while one waits. A call put
 *  away on Leads ("Didn't call") stays away here too. */
export function PendingAction({
  calls,
  onFinish,
  now = new Date(),
}: {
  calls: readonly Unanswered[] | null | undefined;
  /** Opens the lead on "How did the call go?". */
  onFinish: (leadId: string, calledAt: string) => void;
  now?: Date;
}) {
  const hydrated = useSyncExternalStore(
    never,
    () => true,
    () => false,
  );
  const [closed, setClosed] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  if (!hydrated) return null;
  const gone = closed ? [...readGone(), closed] : readGone();
  const waiting = (calls ?? []).filter((call) => !gone.includes(call.event_id));
  const call = waiting[0];
  if (!call) return null;
  return (
    <section
      className={styles.pending}
      aria-labelledby="pending-title"
      data-leaving={leaving || undefined}
    >
      <div className={styles.pendingHead}>
        <h2 id="pending-title">Pending action</h2>
        <span className={styles.chip} data-tone="warn">
          {`${waiting.length} ${waiting.length === 1 ? "reminder" : "reminders"}`}
        </span>
        <button
          data-sx-feature="home_seller_close_this_reminder"
          type="button"
          className={styles.pendingClose}
          aria-label="Close this reminder"
          onClick={() => {
            setLeaving(true);
            window.setTimeout(() => {
              putAway(call.event_id);
              setClosed(call.event_id);
              setLeaving(false);
            }, 260);
          }}
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>
      {/* Two rows that mirror each other (the owner on a Redmi 13, 13 Nov
          2026: "1 reminder" and one name took three rows): the title and its
          count, then who and when beside what a tap does. */}
      <button
        data-sx-feature="home_seller_finish"
        type="button"
        className={styles.pendingGo}
        aria-label={`Complete call activity: ${displayName(call.name)}`}
        onClick={() => onFinish(call.lead_id, call.called_at)}
      >
        <span className={styles.pendingLine}>
          <b>{displayName(call.name)}</b>
          <span>{`Last dialled ${ago(call.called_at, now)}`}</span>
        </span>
        <span className={styles.pendingDo}>
          Complete
          <ChevronRight size={18} aria-hidden="true" />
        </span>
      </button>
    </section>
  );
}

/** Dipak's figures read as two digits: 02, 00; 12 and 229 as they are. */
export const twoDigits = (value: number) => String(value).padStart(2, "0");

/** 1. The lead type, only for someone with both (handoff items 05-07). */
export function SideBlock({
  side,
  access,
  own,
  inbound,
  onSide,
  short = false,
}: {
  /** "Inbound" and "Cold" alone, on a computer's small pair. */
  short?: boolean;
  side: Side;
  access: SidesAccess;
  own: HomeSide | null;
  inbound: HomeSide | null;
  onSide: (side: Side) => void;
}) {
  if (!access.inbound || !access.cold) return null;
  const waiting = side === "cold" ? (inbound?.counts.new ?? 0) : 0;
  return (
    <>
      <div className={styles.sideWrap}>
        <SideSelector
          data-sx-feature="home_seller_side"
          value={side}
          onChange={onSide}
          short={short}
          tone="home"
        />
        {waiting > 0 && own ? (
          // owner 15 Nov: no extra row under the pills (it jumped on every
          // switch); the waiting inbound leads are a count on the Inbound pill.
          <Link
            data-sx-feature="home_seller_side_badge"
            className={styles.sideBadge}
            href={leadsHref("inbound", { view: "to_call", step: "new" })}
            aria-label={`${waiting} new inbound ${waiting === 1 ? "lead" : "leads"} waiting`}
          >
            {waiting > 99 ? "99+" : waiting}
          </Link>
        ) : null}
      </div>
    </>
  );
}

/** The selector's place while this device has never seen which sides the
 *  seller works: its own track at its own size, without its words, so Today
 *  draws at once and the selector arrives where it waited. */
function SideWait({ side }: { side: Side }) {
  return (
    <div className={styles.sideWait} aria-hidden="true" inert>
      <SideSelector
        data-sx-feature="home_seller_lead_side"
        value={side}
        onChange={() => {}}
        tone="home"
      />
    </div>
  );
}

/** Today before anything is read (Home's outline, home-outline.tsx): the same
 *  blocks in the same places as SellerBlocks draws them while the desk and the
 *  seller's sides are on the way, with no reads of its own. The selector's
 *  place is held unless this device knows the seller works one side. */
export function SellerOutline({ access }: { access: SidesAccess | null }) {
  const side: Side =
    access && !access.inbound && access.cold ? "cold" : "inbound";
  const both = !access || (access.inbound && access.cold);
  const wide = useWideHome();
  if (!wide)
    return (
      <div className={`${styles.me} ${styles.oneByOne}`}>
        {both ? (
          <div className={styles.sideRow} data-day="">
            <SideWait side={side} />
          </div>
        ) : null}
        <NextCall side={side} own={null} state="loading" />
        <PlatesWait side={side} />
      </div>
    );
  return (
    <SlotLayout
      plan={SELLER_HOME}
      className={styles.me}
      blocks={{
        finish: null,
        side: both ? (
          <div className={styles.sideRow} data-day="">
            <SideWait side={side} />
          </div>
        ) : null,
        cards: (
          <TodayCards side={side} own={null} tasks={null} dayBeside={both} />
        ),
        next: <NextCall side={side} own={null} state="loading" />,
        list: <ListWait />,
        done: <TodayPerformance side={side} own={null} />,
      }}
    />
  );
}

/** A phone's plates before they are read, each at its own height. */
const PlatesWait = ({ side }: { side: Side }) => (
  <HomeRail
    id="seller"
    label="Today"
    plates={[
      { ...PLATE.list, body: <ListWait /> },
      {
        ...PLATE.leads,
        body: <TodayCards side={side} own={null} tasks={null} dayBeside some />,
      },
      { ...PLATE.done, body: <TodayPerformance side={side} own={null} /> },
    ]}
  />
);

/** 2. The tiles, the leads nearest a sale first, each opening the exact list it counts (items 08-12), as
 *  H5 draws them (owner's pick, 10 Nov 2026). */
export function TodayCards({
  side,
  own,
  tasks,
  taskMarks = null,
  lateTasks = null,
  failed = false,
  tasksFailed = failed,
  me = null,
  dayBeside = false,
  some = false,
}: {
  side: Side;
  own: HomeSide | null;
  /** On a phone's plate: only those with something in them, and no tasks,
   *  which are the list beside it. */
  some?: boolean;
  tasks: number | null;
  /** Tasks past their time, on Tasks' Overdue: "Due today, 1 late". */
  lateTasks?: number | null;
  /** Today's tasks, done and still open: a box each on the Tasks tile (H3). */
  taskMarks?: { done: number; open: number } | null;
  /** The leads didn't load: every card keeps its place and says "–", never
   *  a 0 it doesn't know (honest numbers, 3 Nov 2026). */
  failed?: boolean;
  /** The tasks are read by themselves: their tile says so by itself. */
  tasksFailed?: boolean;
  /** The signed-in person, whose past days the Past days sheet shows. */
  me?: string | null;
  /** On a phone the past days stand beside the lead types, above. */
  dayBeside?: boolean;
}) {
  const cold = side === "cold";
  const counts = own?.counts;
  const dayInRow = useContext(DayInScopeRow);
  const wide = useWideHome();
  // A box per task, where the day has any; the next opening holds their place.
  const boxes = taskMarks ? taskMarks.done + taskMarks.open > 0 : null;
  useEffect(() => {
    if (boxes !== null) noteHomeTasks(boxes);
  }, [boxes]);
  // So the next opening's outline has as many tiles as the page.
  const short = own ? !own.interested_key && !own.held_key : null;
  useEffect(() => {
    if (short !== null) noteHomeShort(short);
  }, [short]);
  const cards: {
    key: string;
    label: string;
    note: ReactNode;
    value: number | null | undefined;
    href: string;
    icon: ReactNode;
    tone: CounterTone;
  }[] = [
    // While the day is read their places wait without words: the names are
    // the company's own.
    {
      key: "interested",
      label: own?.interested_label ?? "\u00a0",
      note: own ? "Keen to buy" : "\u00a0",
      value: counts?.interested,
      href: leadsHref(side, {
        view: "all",
        step: own?.interested_key ?? "interested",
      }),
      icon: <ThumbsUp />,
      tone: "teal",
    },
    {
      key: "held",
      label: own?.held_label ?? "\u00a0",
      note: own ? "Ask for the sale" : "\u00a0",
      value: counts?.meetings_held,
      href: leadsHref(side, { view: "all", step: own?.held_key ?? "all" }),
      icon: <CalendarCheck />,
      tone: "indigo",
    },
    {
      key: "new",
      label: cold ? "Unworked leads" : "New leads",
      note: cold ? "Never attempted" : "First call pending",
      value: counts?.new,
      href: leadsHref(side, { view: "to_call", step: own?.new_key ?? "new" }),
      icon: cold ? <PhoneOutgoing /> : <UserPlus />,
      tone: "teal",
    },
    {
      key: "open",
      // The Open Leads stage, in words of its own: the open-lead limit counts
      // every open Inbound lead (ph1-33, 1 Nov 2026: 0 here beside 908 there).
      label: "Open leads",
      note: "Needs discussion",
      value: counts?.open_leads,
      href: leadsHref(side, {
        view: "all",
        step: own?.open_key ?? "open_leads",
      }),
      icon: <Layers />,
      tone: "indigo",
    },
    {
      key: "follow_ups",
      // A phone shows only the label: Leads' Follow-ups counts every day, this
      // one today's (25 Dec 2026: 5 here, 23 there, under one word).
      label: wide ? "Follow-ups" : "Due today",
      note: wide ? "Due today" : "Follow-ups",
      value: counts?.follow_ups_today,
      href: leadsHref(side, { view: "follow_ups", when: "today" }),
      icon: <CalendarDays />,
      tone: "amber",
    },
    {
      key: "tasks",
      label: "Tasks",
      note: lateTasks ? (
        <>
          Due today,{" "}
          <span className={styles.lateNote}>{`${lateTasks} late`}</span>
        </>
      ) : (
        "Due today"
      ),
      value: tasks,
      href: "/leads?tab=tasks",
      icon: <SquareCheck />,
      tone: "slate",
    },
  ];
  return (
    <section className={styles.block} aria-labelledby="today-title">
      <div
        className={styles.overview}
        data-pill={dayInRow ? undefined : ""}
        data-bare={dayInRow || dayBeside ? "" : undefined}
      >
        <h2 id="today-title">Today&apos;s overview</h2>
        {own ? (
          dayInRow ? (
            <ChosenDaySheet side={side} me={me} />
          ) : dayBeside ? null : (
            <PastDayButton side={side} me={me} />
          )
        ) : null}
        <p>{cold ? "Your cold lead activity" : "Your inbound lead activity"}</p>
      </div>
      <ul className={styles.cards} key={side} data-side={side}>
        {cards
          // A card whose stage the organisation doesn't have is left
          // out, never a raw "open_leads" (phone personas, 31 Oct 2026).
          .filter(
            (card) =>
              !(
                (own || failed) &&
                card.key === "interested" &&
                !own?.interested_key
              ) &&
              !((own || failed) && card.key === "held" && !own?.held_key) &&
              !(own && card.key === "new" && own.new_key === null) &&
              !(own && card.key === "open" && own.open_key === null) &&
              !(some && (card.key === "tasks" || (own && !card.value))),
          )
          .map((card) => (
            <li
              key={card.key}
              data-maybe={
                !own && (card.key === "interested" || card.key === "held")
                  ? ""
                  : undefined
              }
            >
              <SmartCounter
                id={card.key}
                icon={card.icon}
                tone={card.tone}
                label={card.label}
                note={card.note}
                // The number as H5 writes it, "4", not Dipak's "04".
                value={
                  card.value == null ? (
                    card.value
                  ) : (
                    <Count value={String(card.value)} />
                  )
                }
                unknown={
                  (card.key === "tasks" ? tasksFailed : failed) &&
                  card.value == null
                }
                zero={card.value === 0}
                flag={
                  card.key === "tasks" && lateTasks ? `${lateTasks} late` : null
                }
                href={card.href}
                marks={
                  card.key !== "tasks" ||
                  (tasksFailed && !taskMarks) ? null : !taskMarks ? (
                    <TaskMarksWait />
                  ) : boxes ? (
                    <TaskMarks done={taskMarks.done} open={taskMarks.open} />
                  ) : null
                }
              />
            </li>
          ))}
      </ul>
    </section>
  );
}

/** "Missed call 30 min ago · 2 calls · call back", as their row on Leads says it. */
export function missedLine(
  at: string,
  calls: number,
  now: Date = new Date(),
): string {
  return `Missed call ${ago(at, now)}${calls > 1 ? ` · ${calls} calls` : ""} · call back`;
}

/** The desk and the Work queue below it, both asked again. */
function retryLeads() {
  retryHome();
  retryQueue();
}

/** 3. One customer to call next, with one clear action (items 13-15). Its
 *  Call is the Call lens (L0 brief); a hold on the card offers Call, Open
 *  lead and Later, as a hold on a Leads row does. While Home reads, and when
 *  the read fails, the card keeps its place and its size. */
export function NextCall({
  side,
  own,
  closed = null,
  state = "ready",
  other = null,
  onSide,
}: {
  side: Side;
  own: HomeSide | null;
  /** A new seller who may not call yet (permission/). */
  closed?: CallsClosed | null;
  /** "error": the leads, or some of them, didn't load, so nobody next here
   *  doesn't mean that nobody waits. */
  state?: "ready" | "loading" | "error";
  /** The seller's other lead type, when they work both: with nobody left here
   *  but someone there, the card leads on to it instead of saying all is done. */
  other?: HomeSide | null;
  onSide?: (side: Side) => void;
}) {
  const cold = side === "cold";
  const lead = state === "ready" ? (own?.next_lead ?? null) : null;
  const next = cold ? "inbound" : "cold";
  const waiting = other?.next_lead && onSide ? other : null;
  const left = waiting?.to_call_today?.left ?? 0;
  const reading = useHomeReading("desk");
  const [held, setHeld] = useState(false);
  const [later, setLater] = useState(false);
  const go = useGo();
  const here = useHomeLead();
  const { bind } = useRowGestures({
    onHold: lead
      ? () => {
          trackControlGesture("home_next_call_hold", { kind: "long_press" });
          setHeld(true);
        }
      : undefined,
  });
  // One who rang and wasn't reached comes first, and says so, as on Leads
  // (Leads 2, 1 Nov 2026: a missed call not yet returned is To Call's first row).
  const missed = lead?.missed_at
    ? missedLine(lead.missed_at, lead.missed_calls ?? 0)
    : null;
  const name = lead ? displayName(lead.name) : "";
  const callTo = leadsHref(side, { view: "to_call" });
  // Home's Call band says what the card's Call does, to whom (the owner's
  // pick, 13 Nov 2026: "Call band above tab bar"; seller Flow 1, F1: the
  // card's Call now sat under the fold at his size).
  const first = name.split(" ")[0];
  const bandWords = missed
    ? `Call back ${first}`
    : cold
      ? "Start Cold Calling"
      : `Call ${first}`;
  // Start cold calling opens a round at this card and dials nothing until
  // Call (ph2-33: backing out of the dialler left a phantom call); a
  // call-back or an Inbound lead dials at once.
  const call = () =>
    lead &&
    (cold && !missed ? handOverRound(lead.lead_id) : handOverCall(lead));
  const move = async (time: Later) => {
    setLater(false);
    if (!lead) return;
    const at = nextCallTime(time);
    const words = whenDay(at.toISOString());
    if ((await moveNextCall(lead, at, words)) === "saved") retryHome();
  };
  // owner 15 Nov: one Call on screen at a time. While the card's own Call is in
  // sight the band waits; scrolled past, it pops in as a round call button.
  // Seen counts everything below the top bar, however far down: a card still
  // under the fold has not been passed, and one drawn while hidden is told
  // again once it shows (24 Dec 2026: the button stood there from the start).
  const [cardCallSeen, setCardCallSeen] = useState(true);
  useEffect(() => {
    if (!lead) return;
    const card = document.getElementById("next-title")?.closest("section");
    const target = card?.querySelector('[class*="capsule"]') ?? card;
    if (!target || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      ([entry]) =>
        setCardCallSeen(
          entry.isIntersecting || !entry.boundingClientRect.height,
        ),
      { rootMargin: "-96px 0px 100000px 0px" },
    );
    io.observe(target);
    return () => io.disconnect();
  }, [lead, side]);
  return (
    <>
      <section
        key={side}
        data-side={side}
        className={styles.next}
        data-lead={lead ? "" : state === "loading" ? "wait" : undefined}
        data-lost={state === "error" ? "" : undefined}
        aria-labelledby="next-title"
        aria-busy={state === "loading" || undefined}
        {...(bind as unknown as HTMLAttributes<HTMLElement>)}
      >
        {/* A head with its own icon, the lead's initials beside the name, and
            an empty state that says you're caught up (owner, live bench,
            11 Dec 2026: "Next action is so blunt and boring"). */}
        <div className={styles.nextHead}>
          <span className={styles.nextBadge} aria-hidden="true">
            <PhoneCall size={18} strokeWidth={2.2} />
          </span>
          <h2 id="next-title">Next action</h2>
          {lead ? (
            <span className={styles.chip} data-tone="good">
              Ready to call
            </span>
          ) : null}
          {lead ? (
            <time className={styles.nextCame} dateTime={arrivedAt(lead)}>
              Came in {cameInAt(lead)}
            </time>
          ) : null}
        </div>
        {closed ? (
          <CallsClosedNote closed={closed} />
        ) : state === "loading" ? (
          <Fragment key="wait">
            <span className={styles.nextFace} data-wait="" aria-hidden="true" />
            <span className={styles.nextName} data-wait="" aria-hidden="true" />
            <span className={styles.nextWhy} data-wait="" aria-hidden="true" />
            <span className={styles.slot} data-wait="" aria-hidden="true" />
          </Fragment>
        ) : state === "error" ? (
          <>
            <p className={styles.nextName}>Leads didn&apos;t load</p>
            <p className={styles.nextWhy}>
              {own
                ? "Someone may still be waiting for your call."
                : "Your numbers show again once they do."}
            </p>
            <button
              data-sx-feature="home_next_call_retry"
              type="button"
              className={styles.tonal}
              disabled={reading}
              onClick={retryLeads}
            >
              <RotateCw size={18} aria-hidden="true" />
              {reading ? "Trying…" : "Try again"}
            </button>
            {/* The other lead type did load: its next lead stays a tap away. */}
            {waiting && onSide ? (
              <button
                data-sx-feature="home_seller_next_side"
                type="button"
                className={styles.tonal}
                onClick={() => onSide(next)}
              >
                Go to {SIDE_WORD[next]}
                <ArrowRight size={18} strokeWidth={2.4} aria-hidden="true" />
              </button>
            ) : null}
          </>
        ) : lead ? (
          <>
            <span className={styles.nextFace} aria-hidden="true">
              {initials(name)}
            </span>
            <Link
              data-sx-feature="home_seller_next_name"
              className={styles.nextName}
              href={`/leads?lead=${lead.lead_id}`}
              onClick={(event) => {
                if (!here) return;
                event.preventDefault();
                here.lead(lead.lead_id);
              }}
            >
              {name}
            </Link>
            {/* owner 15 Nov: where from and what happened, as icon chips */}
            <LeadMeta
              className={styles.nextMeta}
              source={lead.source_label}
              // A Cold lead nobody has called is Unworked (QA, 31 Oct 2026).
              why={
                missed ??
                (cold && lead.why === "New lead" ? "Unworked" : lead.why)
              }
            />
            <CallLens
              href={callTo}
              onClick={(event) => {
                // owner 15 Nov: a one-off call opens the lead here, on Home;
                // a cold round still runs through the Leads list.
                if (here && !(cold && !missed)) {
                  event.preventDefault();
                  here.lead(lead.lead_id, "call", lead);
                  return;
                }
                call();
              }}
            >
              {missed ? "Call back" : cold ? "Start Cold Calling" : "Call now"}
            </CallLens>
          </>
        ) : (
          <div className={styles.nextClear}>
            <span className={styles.nextArt} aria-hidden="true">
              <i />
              <i />
              <Sparkles size={26} strokeWidth={2} />
            </span>
            {waiting && onSide ? (
              <>
                <p className={styles.nextName}>{SIDE_WORD[side]} is done</p>
                <p className={styles.nextWhy}>
                  {left > 0
                    ? `${left} ${SIDE_WORD[next]} ${left === 1 ? "lead" : "leads"} left to call today.`
                    : `${displayName(waiting.next_lead?.name ?? "")} is next in ${SIDE_WORD[next]}.`}
                </p>
                <button
                  data-sx-feature="home_seller_next_side"
                  type="button"
                  className={styles.tonal}
                  onClick={() => onSide(next)}
                >
                  Go to {SIDE_WORD[next]}
                  <ArrowRight size={18} strokeWidth={2.4} aria-hidden="true" />
                </button>
              </>
            ) : (
              <>
                <p className={styles.nextName}>All caught up</p>
                <p className={styles.nextWhy}>
                  {cold
                    ? "No cold leads to call right now. New ones show here as they come."
                    : "No new leads right now. New ones show here as they come."}
                </p>
                <Link
                  data-sx-feature="home_seller_open_leads"
                  className={styles.tonal}
                  href={leadsHref(side, {})}
                >
                  Open Leads
                  <ArrowRight size={18} strokeWidth={2.4} aria-hidden="true" />
                </Link>
              </>
            )}
          </div>
        )}
      </section>
      {lead ? (
        <>
          {/* Leads' own Call band, above the tab bar on a phone, always in
              sight; nothing else on Home moves. On the page's body: Home's
              blocks are containers (container queries), which would hold a
              fixed band inside them. */}
          {typeof document === "undefined"
            ? null
            : createPortal(
                <CallBand
                  side={side}
                  disabled={false}
                  label={bandWords}
                  className={
                    one(
                      `${styles.homeBand} ${cardCallSeen ? styles.bandAway : ""}`,
                    ).className
                  }
                  onStart={() => {
                    if (here && !(cold && !missed)) {
                      here.lead(lead.lead_id, "call", lead);
                      return;
                    }
                    call();
                    go(callTo);
                  }}
                />,
                document.body,
              )}
          <ActionSheet
            open={held}
            title={name}
            sub="Next action"
            onClose={() => setHeld(false)}
          >
            <div className={styles.laterTimes}>
              <button
                data-sx-feature="home_seller_held"
                type="button"
                className={styles.laterTime}
                onClick={() => {
                  setHeld(false);
                  call();
                  go(callTo);
                }}
              >
                {missed
                  ? "Call back"
                  : cold
                    ? "Start Cold Calling"
                    : "Call now"}
              </button>
              <button
                data-sx-feature="home_seller_open_lead"
                type="button"
                className={styles.laterTime}
                onClick={() => {
                  setHeld(false);
                  go(`/leads?lead=${lead.lead_id}`);
                }}
              >
                Open lead
              </button>
              <button
                data-sx-feature="home_seller_later"
                type="button"
                className={styles.laterTime}
                onClick={() => {
                  setHeld(false);
                  setLater(true);
                }}
              >
                Later
              </button>
            </div>
          </ActionSheet>
          <LaterSheet
            open={later}
            title={name}
            onClose={() => setLater(false)}
            onPick={(time) => void move(time)}
          />
        </>
      ) : null}
    </>
  );
}

/** 4. Up to three of today's tasks, + Add and See all (items 18-24). */
export function TodayTasks({
  tasks,
  failed,
  onDone,
  onRetry,
  onAdded,
  title = "Today's tasks",
  side = "inbound",
  onMoved,
  canAdd = true,
  me = null,
}: {
  tasks: ListedTask[] | null;
  /** The viewer: a task that isn't theirs says whose it is ("for Priya"). */
  me?: string | null;
  /** + Add beside See all: the owner's Team Home keeps it; a seller's Home
   *  adds from the + above (Dipak's design, 4 Nov 2026). */
  canAdd?: boolean;
  /** The side whose next call an empty block offers. */
  side?: Side;
  /** A task moved to another time: read the list again. */
  onMoved?: () => void;
  failed: boolean;
  onDone: (task: ListedTask) => void;
  onRetry: () => void;
  onAdded: () => void;
  /** "My tasks" on the owner's Team Home. */
  title?: string;
}) {
  const [adding, setAdding] = useState(false);
  const [later, setLater] = useState<ListedTask | null>(null);
  const move = async (task: ListedTask, time: Later) => {
    setLater(null);
    try {
      const saved = await snoozeTask(task, SNOOZE[time]);
      notify({
        id: "home-later",
        tone: "success",
        title: `Moved to ${whenDay(saved.starts_at)}`,
        timeout: 3000,
      });
      onMoved?.();
    } catch {
      notify({
        id: "home-later",
        tone: "error",
        title: "Not moved",
        message: "Try again.",
      });
    }
  };
  const open = tasks?.filter((task) => task.status !== "done").length ?? 0;
  const lateCount = tasks?.filter(late).length ?? 0;
  return (
    <section
      className={`${styles.block} ${styles.homeCard}`}
      data-look="list"
      aria-labelledby="tasks-title"
    >
      {/* Its own icon, the title, and under it in plain words what it holds
          (owner, live bench, 11 Dec 2026: "Today & overdue" said nothing,
          and the headings didn't say where what is). */}
      <div className={styles.listHead}>
        <span
          className={styles.listBadge}
          data-tone="violet"
          aria-hidden="true"
        >
          <ListChecks size={18} strokeWidth={2.2} />
        </span>
        <span className={styles.listTitle}>
          <h2 id="tasks-title">{title}</h2>
          <small>
            {tasks === null
              ? "Due today and late"
              : open
                ? `${open} due today`
                : "Nothing due today"}
          </small>
        </span>
        {/* The right of the head says how it stands (owner, 11 Dec 2026:
            "empty space in the right side"), as Needs you now does. */}
        {lateCount ? (
          <span className={styles.headPill} data-tone="late">
            {lateCount} late
          </span>
        ) : open ? (
          <span className={styles.headPill} data-tone="violet">
            {open} to do
          </span>
        ) : null}
      </div>
      {failed ? (
        <p className={styles.quiet} role="alert">
          Tasks didn&apos;t load.{" "}
          <button
            data-sx-feature="home_tasks_retry"
            type="button"
            className={styles.retry}
            onClick={onRetry}
          >
            Try again
          </button>
        </p>
      ) : tasks === null ? (
        <ul
          className={styles.listWait}
          role="status"
          aria-label="Loading tasks…"
        >
          <li />
          <li />
        </ul>
      ) : tasks.length ? (
        <ul className={`${styles.rows} ${styles.cardRows}`}>
          {[...tasks]
            // Late first, in red: Tasks' own overdue (competitor teardown #1).
            .sort((a, b) => Number(late(b)) - Number(late(a)))
            .slice(0, 3)
            .map((task) => (
              <SwipeRow
                key={task.task_id}
                className={`${styles.taskRow} ${styles.cardRow}`}
                done="Done"
                late={late(task)}
                onDone={task.status === "done" ? undefined : () => onDone(task)}
                onLater={
                  task.status === "done" ? undefined : () => setLater(task)
                }
              >
                {/* A 44 px target around the box (QA, 31 Oct 2026). */}
                <label className={styles.check}>
                  <input
                    data-sx-feature="home_seller_done"
                    type="checkbox"
                    aria-label={`Done: ${task.title}`}
                    checked={task.status === "done"}
                    onChange={() => onDone(task)}
                  />
                  <span className={styles.box} aria-hidden="true">
                    <Check size={14} strokeWidth={3} />
                  </span>
                </label>
                {/* The task opens its lead (or Tasks); only the box ticks
                    it done, so a tap on the words never does. */}
                <Link
                  data-sx-feature="home_task_lead_open"
                  className={`${styles.rowText} ${styles.cardText}`}
                  href={
                    task.lead_id
                      ? `/leads?lead=${task.lead_id}`
                      : "/leads?tab=tasks"
                  }
                >
                  <strong>{task.title}</strong>
                  {/* For a reader: when, in words. */}
                  {task.starts_at ? (
                    <span className={styles.quietTitle}>
                      {late(task)
                        ? `Late · ${whenDay(task.starts_at)}`
                        : dayWhen(task.starts_at)}
                    </span>
                  ) : null}
                  {task.lead_name || forWhom(task, me) ? (
                    <span className={styles.listWho}>
                      {task.lead_name ? (
                        <span>
                          <UserRound
                            size={12}
                            strokeWidth={2.4}
                            aria-hidden="true"
                          />
                          <SlideText>{displayName(task.lead_name)}</SlideText>
                        </span>
                      ) : null}
                      {/* Whose task it is, as its own chip: their
                          initials and first name (owner, 11 Dec 2026). */}
                      {forWhom(task, me) ? (
                        <span
                          className={styles.sellerChip}
                          title={`Task for ${task.owner_name ?? ""}`}
                        >
                          <i aria-hidden="true">
                            {initials(task.owner_name ?? "")}
                          </i>
                          {forWhom(task, me).replace(/^for /, "")}
                        </span>
                      ) : null}
                    </span>
                  ) : null}
                  {/* Under the lead, not beside it: both names stay whole. */}
                  {fromWhom(task, me) ? (
                    <span className={styles.listWho}>
                      <span>{fromWhom(task, me)}</span>
                    </span>
                  ) : null}
                </Link>
                <WhenStack at={task.starts_at} late={late(task)} tone="violet">
                  {tagOf(task) ? (
                    <span className={styles.listKind} data-tag={tagOf(task)}>
                      {TAG_WORDS[tagOf(task) as TaskTag]}
                    </span>
                  ) : null}
                </WhenStack>
              </SwipeRow>
            ))}
        </ul>
      ) : (
        <AllClear side={side} line="Nothing due today. Add a task, or call." />
      )}
      <div className={styles.cardFoot}>
        {canAdd ? (
          <button
            data-sx-feature="home_seller_add_task"
            type="button"
            className={styles.cardAction}
            onClick={() => setAdding(true)}
          >
            <Plus size={16} strokeWidth={2.5} aria-hidden="true" />
            Add task
          </button>
        ) : null}
        <Link
          data-sx-feature="home_seller_see_all_tasks"
          className={styles.cardAction}
          href="/leads?tab=tasks"
        >
          See all tasks
          <ChevronRight size={16} aria-hidden="true" />
        </Link>
      </div>
      <LaterSheet
        open={later !== null}
        title={later?.title ?? ""}
        onClose={() => setLater(null)}
        onPick={(time) => {
          if (later) void move(later, time);
        }}
      />
      <AddTaskSheet
        open={adding}
        onClose={() => setAdding(false)}
        onAdded={() => {
          setAdding(false);
          onAdded();
        }}
      />
    </section>
  );
}

/** A task's snooze for each of the after-call's times. */
const SNOOZE: Record<Later, TaskSnoozeChoice> = {
  hour: "1h",
  evening: "evening",
  morning: "tomorrow",
  week: "week",
};

/** Past its time and not done: Tasks' own overdue. */
const late = (task: ListedTask) =>
  task.status !== "done" && task.overdue === true;

/** An empty block: one line, and the next thing to do, never a dead end
 *  (competitor teardown #1, 1 Nov 2026). Only Today's tasks offers the next
 *  call (ux-audit N9, 8 Nov 2026: an empty Upcoming follow-ups said "Call your
 *  next lead" a second time, just under it). */
function AllClear({
  side,
  call = true,
  line,
}: {
  side: FloorSide;
  call?: boolean;
  /** One quiet line under All clear: what will show here. */
  line?: string;
}) {
  return (
    <p className={styles.allClear} data-clear-tile="">
      <span className={styles.clearArt} aria-hidden="true">
        <i />
        <Check size={20} strokeWidth={2.8} />
      </span>
      <span className={styles.clearWords}>
        <b>All clear</b>
        {line ? <small>{line}</small> : null}
      </span>
      {call ? (
        <Link
          data-sx-feature="home_seller_next"
          className={styles.nextAction}
          href={leadsHref(side, { view: "to_call" })}
        >
          {side === "cold" ? "Start Cold Calling" : "Call your next lead"}
          <ChevronRight size={16} aria-hidden="true" />
        </Link>
      ) : null}
    </p>
  );
}

/** Today's list has no row of its own, but follow-ups wait: the desk sends only
 *  the next two, never the ones whose time has passed. What waits and its list
 *  then, those of earlier days first; never "All clear". */
function StillDue({
  side,
  due,
  overdue,
}: {
  side: Side;
  /** Due today, as on the Follow-ups tile. */
  due: number;
  /** Some were planned before today. No number: the Work queue below counts
   *  every call planned, this list each lead once. */
  overdue: boolean;
}) {
  return (
    <p className={styles.allClear} data-clear-tile="">
      <span className={styles.clearArt} aria-hidden="true">
        <i />
        <CalendarClock size={20} strokeWidth={2.4} />
      </span>
      <span className={styles.clearWords}>
        <b data-late={overdue || undefined}>
          {overdue ? "Overdue follow-ups" : `${due} due today`}
        </b>
      </span>
      <Link
        data-sx-feature="home_seller_next"
        className={styles.nextAction}
        href={leadsHref(side, {
          view: "follow_ups",
          when: overdue ? "overdue" : "today",
        })}
        aria-label={
          overdue
            ? "Open overdue follow-ups"
            : `Open ${due} ${due === 1 ? "follow-up" : "follow-ups"} due today`
        }
      >
        Open
        <ChevronRight size={16} aria-hidden="true" />
      </Link>
    </p>
  );
}

/** Nothing of its own, but the Work queue on this page has overdue ones, of
 *  leads the desk's queue doesn't hold: its number, and Open goes to them. */
function QueueLate({ count }: { count: number }) {
  return (
    <p className={styles.allClear} data-clear-tile="">
      <span className={styles.clearArt} aria-hidden="true">
        <i />
        <CalendarClock size={20} strokeWidth={2.4} />
      </span>
      <span className={styles.clearWords}>
        <b data-late>{count} overdue</b>
      </span>
      <Link
        data-sx-feature="home_seller_next"
        className={styles.nextAction}
        href={QUEUE_OVERDUE_HREF}
        onClick={openQueueOverdue}
        aria-label={`Open ${count} overdue in Work queue`}
      >
        Open
        <ChevronRight size={16} aria-hidden="true" />
      </Link>
    </p>
  );
}

type Upcoming = HomeSide["upcoming"][number] & {
  /** Its lead type, where both are listed together. */
  side?: Side;
};

/** A follow-up's stage in its Leads colour (journey/stage-look.ts), so a
 *  stage looks the same on Home as in Leads (owner, live bench, 11 Dec 2026).
 *  Home has no stage list, so a meeting stage is known by its stock name. */
function followLook(lead: Upcoming) {
  const label = (lead.stage_label ?? "").toLowerCase();
  const milestone = /meeting (done|held)/.test(label)
    ? "appointment_done"
    : /meeting/.test(label)
      ? "appointment_booked"
      : undefined;
  return { kind: lead.stage, milestone };
}

function followTone(lead: Upcoming): string {
  return stageTone(followLook(lead));
}

/** One follow-up: swipe right calls it (its after-call says what happened),
 *  left moves it. */
function FollowRow({
  lead,
  side,
  onLater,
}: {
  lead: Upcoming;
  side: FloorSide;
  onLater: (lead: Upcoming) => void;
}) {
  const call = useRef<HTMLAnchorElement>(null);
  return (
    <SwipeRow
      className={`${styles.followRow} ${styles.cardRow}`}
      done="Call"
      onDone={() => call.current?.click()}
      onLater={() => onLater(lead)}
    >
      {/* Their initials, the name, when you promised and what for, and a
          round call button (owner, live bench, 11 Dec 2026: the time floated
          apart from the name). */}
      <span
        className={styles.followFace}
        style={{ "--stage": followTone(lead) } as CSSProperties}
        aria-hidden="true"
      >
        {initials(displayName(lead.name))}
      </span>
      <Link
        data-sx-feature="home_followup_lead_open"
        className={`${styles.rowText} ${styles.cardText}`}
        href={`/leads?lead=${lead.lead_id}`}
      >
        <strong>
          <SlideText>{displayName(lead.name)}</SlideText>
        </strong>
        {lead.stage_label ? (
          <span
            className={styles.followStage}
            style={{ "--stage": followTone(lead) } as CSSProperties}
          >
            <StageGlyph {...followLook(lead)} size={18} />
            <span>{lead.stage_label}</span>
          </span>
        ) : null}
        <span className={styles.quietTitle}>
          {dayWhen(lead.next_action_at)}
        </span>
        {lead.next_action_note ? (
          <span className={styles.followWhy}>
            {followWhy(lead.next_action_note, displayName(lead.name))}
          </span>
        ) : null}
      </Link>
      <WhenStack at={lead.next_action_at} tone="orange" />
      {/* The call: a round button; a right swipe calls through it too. */}
      <Link
        data-sx-feature="home_seller_hand_over_lead"
        ref={call}
        className={`${styles.phone} ${styles.followCall}`}
        href={leadsHref(side, {
          view: "follow_ups",
          when: followUpsDay(lead.next_action_at),
        })}
        aria-label={`Call ${displayName(lead.name)}`}
        onClick={() => handOverCall(lead)}
      >
        <Phone size={18} aria-hidden="true" />
      </Link>
    </SwipeRow>
  );
}

/** 5. The next two follow-ups, See all for the rest (items 26-28). */
export function UpcomingFollowUps({
  side,
  own,
  team = false,
  foot = null,
}: {
  side: FloorSide;
  own: { upcoming: Upcoming[] } | null;
  /** On a phone, the plate's last row: your tasks, when there is none. */
  foot?: ReactNode;
  /** On the Team Home, beside the team's overdue count: say these are yours. */
  team?: boolean;
}) {
  const [later, setLater] = useState<Upcoming | null>(null);
  // Moved here: off this list at once, while Home reads again.
  const [moved, setMoved] = useState<string[]>([]);
  const rows = (own?.upcoming ?? []).filter(
    (lead) => !moved.includes(lead.lead_id),
  );
  // A phone's way to them all stands beside the title.
  const wide = useWideHome();
  const all = (
    <Link
      data-sx-feature="home_seller_see_all_follow_ups"
      className={wide ? styles.cardAction : styles.seeAll}
      href={leadsHref(side, { view: "follow_ups" })}
      aria-label={wide ? undefined : "See all follow-ups"}
    >
      {wide ? "See all follow-ups" : "See all"}
      <ChevronRight size={16} aria-hidden="true" />
    </Link>
  );
  const move = async (lead: Upcoming, time: Later) => {
    setLater(null);
    const at = nextCallTime(time);
    const done = await moveNextCall(lead, at, whenDay(at.toISOString()));
    if (done) setMoved((ids) => [...ids, lead.lead_id]);
    if (done === "saved") retryHome();
  };
  return (
    <section
      className={`${styles.block} ${styles.homeCard}`}
      data-look="list"
      aria-labelledby="follow-ups-title"
    >
      <div className={styles.listHead}>
        <span className={styles.listBadge} data-tone="amber" aria-hidden="true">
          <CalendarClock size={18} strokeWidth={2.2} />
        </span>
        <span className={styles.listTitle}>
          <h2 id="follow-ups-title">
            {team ? "My follow-ups" : "Upcoming follow-ups"}
          </h2>
          {rows.length ? null : (
            <small>Calls you promised your leads show here</small>
          )}
        </span>
        {rows.length ? (
          <span className={styles.headPill} data-tone="amber">
            {rows.length} next
          </span>
        ) : null}
        {wide ? null : all}
      </div>
      {rows.length ? (
        <ul className={`${styles.rows} ${styles.cardRows}`}>
          {rows.slice(0, 2).map((lead) => (
            <FollowRow
              key={lead.lead_id}
              lead={lead}
              side={lead.side ?? side}
              onLater={setLater}
            />
          ))}
        </ul>
      ) : (
        <AllClear
          side={side}
          call={false}
          line={
            // Upcoming only: late ones are in Needs you now, so never "none
            // promised" beside "22 overdue" (live app, 18 Dec 2026).
            team
              ? "None of yours coming up."
              : "None coming up. Set one after a call."
          }
        />
      )}
      {/* Every follow-up: the next two can be later today and tomorrow,
          which are two of its lists (bug report #92). */}
      {wide ? <div className={styles.cardFoot}>{all}</div> : foot}
      <LaterSheet
        open={later !== null}
        title={later ? displayName(later.name) : ""}
        onClose={() => setLater(null)}
        onPick={(time) => {
          if (later) void move(later, time);
        }}
      />
    </section>
  );
}

/** 4. Today's list (owner's pick, 10 Nov 2026: H5 Smart lists, with H1's red
 *  late time and H4's kinds and lines): today's tasks and the follow-ups due
 *  today in one list by time, five at most. The box ticks a task done; a
 *  follow-up's phone calls it. Swipe right does it, left or a hold moves it.
 *  The desk sends the next two follow-ups, so two of today's at most; the
 *  Follow-ups tile opens them all. */
const LIST_MAX = 5;

type ListItem =
  | { kind: "task"; at: string | null; task: ListedTask }
  | { kind: "follow_up"; at: string | null; lead: Upcoming };

const timeOf = (at: string | null) =>
  at ? Date.parse(at) : Number.POSITIVE_INFINITY;

/** Whether a follow-up planned before today is still open on this side, as in
 *  the Overdue list. The desk's queue starts with the longest due. */
export function hasOverdue(queue: HomeDesk["queue"], side: Side): boolean {
  const today = IST_DATE.format(new Date());
  return onSide(queue, side).some(
    (lead) =>
      lead.next_action_at !== null &&
      IST_DATE.format(new Date(lead.next_action_at)) < today,
  );
}

export function TodaysList({
  side,
  own,
  title = "Today's list",
  me = null,
  overdue = false,
  unread = false,
  tasks,
  failed,
  onDone,
  onRetry,
  onMoved,
}: {
  side: Side;
  /** Both lead types' together where one list has them (home-mine.tsx). */
  own: (Pick<HomeSide, "upcoming"> & Partial<HomeSide>) | null;
  title?: string;
  /** Whose Home it is: a task somebody gave them says so. */
  me?: string | null;
  /** Follow-ups of earlier days are still open on this side (hasOverdue). */
  overdue?: boolean;
  /** The leads didn't load: no "All clear" from what was there before. */
  unread?: boolean;
  tasks: ListedTask[] | null;
  failed: boolean;
  onDone: (task: ListedTask) => void;
  onRetry: () => void;
  /** A task moved to another time: read the list again. */
  onMoved: () => void;
}) {
  const go = useGo();
  // The clock once, as the list opens: a follow-up past it is late.
  const [now] = useState(() => Date.now());
  const [laterTask, setLaterTask] = useState<ListedTask | null>(null);
  const [laterLead, setLaterLead] = useState<Upcoming | null>(null);
  // A follow-up moved here leaves at once, while Home reads again.
  const [moved, setMoved] = useState<string[]>([]);
  const dueRows = (own?.upcoming ?? []).filter(
    (lead) =>
      lead.next_action_at !== null &&
      followUpsDay(lead.next_action_at) === "today",
  );
  const follow = dueRows.filter((lead) => !moved.includes(lead.lead_id));
  const items: ListItem[] = [
    ...(tasks ?? []).map(
      (task): ListItem => ({ kind: "task", at: task.starts_at, task }),
    ),
    ...follow.map(
      (lead): ListItem => ({
        kind: "follow_up",
        at: lead.next_action_at,
        lead,
      }),
    ),
  ]
    .sort((a, b) => timeOf(a.at) - timeOf(b.at))
    .slice(0, LIST_MAX);
  const moveTask = async (task: ListedTask, time: Later) => {
    setLaterTask(null);
    try {
      const saved = await snoozeTask(task, SNOOZE[time]);
      notify({
        id: "home-later",
        tone: "success",
        title: `Moved to ${whenDay(saved.starts_at)}`,
        timeout: 3000,
      });
      onMoved();
    } catch {
      notify({
        id: "home-later",
        tone: "error",
        title: "Not moved",
        message: "Try again.",
      });
    }
  };
  const moveLead = async (lead: Upcoming, time: Later) => {
    setLaterLead(null);
    const at = nextCallTime(time);
    const done = await moveNextCall(lead, at, whenDay(at.toISOString()));
    if (done) setMoved((ids) => [...ids, lead.lead_id]);
    if (done === "saved") retryHome();
  };
  const rows = items.map((item) => {
    if (item.kind === "task") {
      const task = item.task;
      const done = task.status === "done";
      return (
        <SwipeRow
          key={task.task_id}
          className={styles.listRow}
          done="Done"
          late={late(task)}
          onDone={done ? undefined : () => onDone(task)}
          onLater={done ? undefined : () => setLaterTask(task)}
        >
          <TodayRow
            kind="task"
            at={task.starts_at}
            late={late(task)}
            done={done}
            mark={
              <TickMark
                label={`Done: ${task.title}`}
                checked={done}
                onChange={() => onDone(task)}
              />
            }
            // A task on a lead opens it from its words; the lead's name
            // shows under them only when the words don't already say it.
            title={
              task.lead_id ? (
                <Link
                  data-sx-feature="home_seller_title"
                  href={`/leads?lead=${task.lead_id}`}
                >
                  {task.title}
                </Link>
              ) : (
                task.title
              )
            }
            extra={
              task.lead_name &&
              !task.title
                .toLowerCase()
                .includes(displayName(task.lead_name).toLowerCase())
                ? displayName(task.lead_name)
                : fromWhom(task, me) || null
            }
          />
        </SwipeRow>
      );
    }
    const lead = item.lead;
    const name = displayName(lead.name);
    const behind = timeOf(lead.next_action_at) < now;
    const href = leadsHref(lead.side ?? side, {
      view: "follow_ups",
      when: followUpsDay(lead.next_action_at),
    });
    return (
      <SwipeRow
        key={lead.lead_id}
        className={styles.listRow}
        done="Call"
        late={behind}
        onDone={() => {
          handOverCall(lead);
          go(href);
        }}
        onLater={() => setLaterLead(lead)}
      >
        <TodayRow
          kind="follow_up"
          at={lead.next_action_at}
          late={behind}
          mark={
            <CallMark
              href={href}
              label={`Call ${name}`}
              onClick={() => handOverCall(lead)}
            />
          }
          title={
            <Link
              data-sx-feature="home_seller_leads_open"
              href={`/leads?lead=${lead.lead_id}`}
            >{`Call back ${name}`}</Link>
          }
          extra={lead.next_action_note || null}
          echo={
            followWhy(lead.next_action_note ?? "", lead.name) === "Call back"
          }
        />
      </SwipeRow>
    );
  });
  // See all opens the Tasks list that holds what this shows: Overdue when a
  // late task is here (Redmi QA, 10 Nov 2026: two late tasks here, and See all
  // opened Today, "Nothing due today").
  const seeAll = (tasks ?? []).some(late)
    ? "/leads?tab=tasks&tasks=overdue"
    : "/leads?tab=tasks";
  // Tasks on the way: one quiet line, never the follow-ups alone with the
  // tasks arriving between them.
  const waiting = tasks === null && !failed;
  const queueLate = useQueueOverdue();
  const reading = useHomeReading("desk");
  const wide = useWideHome();
  // A phone's Work queue is folded, far down: what is late there is said here,
  // beside See all (without rows the empty line below says it).
  const lateHere =
    !wide && !waiting && rows.length > 0 && typeof queueLate === "number"
      ? queueLate
      : 0;
  // The Follow-ups tile's own number, less the ones moved here that the desk
  // still has under today.
  const due =
    (own?.counts?.follow_ups_today ?? 0) - (dueRows.length - follow.length);
  return (
    <TodayList
      id="list-title"
      title={title}
      end={
        lateHere > 0 ? (
          <span className={styles.headEnd}>
            <Link
              data-sx-feature="home_today_late_open"
              className={styles.lateLink}
              href={QUEUE_OVERDUE_HREF}
              onClick={openQueueOverdue}
              aria-label={`Open ${lateHere} late in Work queue`}
            >
              <CalendarClock size={16} strokeWidth={2} aria-hidden="true" />
              {lateHere} late
            </Link>
            <SeeAll href={seeAll} />
          </span>
        ) : (
          <SeeAll href={seeAll} />
        )
      }
      rows={waiting ? [] : rows}
      empty={
        failed ? null : waiting ? (
          <RowsWait />
        ) : overdue ? (
          <StillDue side={side} due={due} overdue />
        ) : typeof queueLate === "number" && queueLate > 0 ? (
          <QueueLate count={queueLate} />
        ) : due > 0 ? (
          <StillDue side={side} due={due} overdue={false} />
        ) : queueLate === "wait" ? (
          // The Work queue below is on its way: no "All clear" before it.
          <RowsWait />
        ) : unread || queueLate === "failed" ? (
          <p className={styles.listQuiet} role="alert">
            Follow-ups didn&apos;t load.{" "}
            <button
              data-sx-feature="home_today_retry"
              type="button"
              className={styles.retry}
              disabled={reading}
              onClick={retryLeads}
            >
              {reading ? "Trying…" : "Try again"}
            </button>
          </p>
        ) : (
          // A next call is offered only when a lead is waiting for one.
          <AllClear side={side} call={Boolean(own?.next_lead)} />
        )
      }
      after={
        <>
          {failed ? (
            <p className={styles.listQuiet} role="alert">
              Tasks didn&apos;t load.{" "}
              <button
                data-sx-feature="home_today_retry"
                type="button"
                className={styles.retry}
                onClick={onRetry}
              >
                Try again
              </button>
            </p>
          ) : null}
          <LaterSheet
            open={laterTask !== null}
            title={laterTask?.title ?? ""}
            onClose={() => setLaterTask(null)}
            onPick={(time) => {
              if (laterTask) void moveTask(laterTask, time);
            }}
          />
          <LaterSheet
            open={laterLead !== null}
            title={laterLead ? displayName(laterLead.name) : ""}
            onClose={() => setLaterLead(null)}
            onPick={(time) => {
              if (laterLead) void moveLead(laterLead, time);
            }}
          />
        </>
      }
    />
  );
}

/** The list's rows on the way: a follow-up's button, words and chips, twice. */
function RowsWait() {
  return (
    <ul className={styles.rowsWait} role="status" aria-label="Loading tasks…">
      {[0, 1].map((row) => (
        <li key={row} aria-hidden="true">
          <i />
          <i />
          <i />
          <i />
          <i />
        </li>
      ))}
    </ul>
  );
}

/** Today's list on a phone's plate: a day with nothing left has none, so its
 *  name and its room are gone too (home-rail.tsx). */
function TodayPlate({
  told,
  ...props
}: Parameters<typeof TodaysList>[0] & {
  /** The next action over it says already that the leads didn't load. */
  told: boolean;
}) {
  const { tasks, own, failed, overdue, unread } = props;
  const queueLate = useQueueOverdue();
  const open = (tasks ?? []).filter((task) => task.status !== "done").length;
  const follow = (own?.upcoming ?? []).filter(
    (lead) =>
      lead.next_action_at !== null &&
      followUpsDay(lead.next_action_at) === "today",
  ).length;
  const due = Math.max(follow, own?.counts?.follow_ups_today ?? 0);
  usePlateCount(open + due);
  const nothing =
    !failed &&
    !overdue &&
    !due &&
    tasks?.length === 0 &&
    // On its way or not loaded is no "nothing left".
    (told || (!unread && (queueLate === null || queueLate === 0)));
  return nothing ? null : <TodaysList {...props} title="Your day" />;
}

const PLATE = {
  list: { key: "list", name: "Today", icon: ListChecks },
  leads: { key: "leads", name: "Leads", icon: Layers, bare: true },
  done: { key: "done", name: "Done", icon: ChartColumn },
};

/** Today's list before the desk is read. */
const ListWait = () => (
  <TodayList
    id="list-title"
    title="Today's list"
    rows={[]}
    empty={<RowsWait />}
  />
);

/** The calls on one side's leads, or all of them without a side (Swamini,
 *  4 Nov 2026, #170: Inbound's Recent calls listed Cold calls); a lead with
 *  no side is Inbound, as on the server. */
export function onSide<T extends { side?: Side | null }>(
  items: T[],
  side: Side | null,
): T[] {
  return side
    ? items.filter((item) => (item.side ?? "inbound") === side)
    : items;
}

/** 6. The last three calls, each with its outcome and time (Dipak's
 *  picture): Calls has the rest. */
const WEEK_KEY = "week:mine";

export function RecentCalls({ side = null }: { side?: Side | null }) {
  const [read, retry] = useWeekActivity();
  // While the week is read again on a return to Home, the week it showed last,
  // at its size, not a three-row outline that shrinks to one line (QA robot
  // 27a7dd88, 9 Nov 2026: 164 px at 390 after Back, with the page's end in view).
  useEffect(() => {
    if (read.status === "ready") keepHome<WeekActivity>(WEEK_KEY, read);
  }, [read]);
  const shown = useHomeKept<WeekActivity>(WEEK_KEY);
  const week = read.status === "loading" && shown ? shown : read;
  const [now] = useState(() => new Date());
  if (week.status === "off") return null;
  const rows =
    week.status === "ready"
      ? onSide(weekCalls(week.items), side)
          .slice(0, 3)
          .map((item) => ({
            ...rowFromActivity(item),
            line: outcomeLine(item.event),
            // Outcome and time only, never the capture line: Calls has it
            // with its fix (production report 146).
            talked: false,
          }))
      : [];
  return (
    <section className={styles.block} aria-labelledby="recent-title">
      <Head id="recent-title" title="Recent calls">
        <SeeAll href="/analysis/calls" />
      </Head>
      {week.status === "loading" ? (
        <CallRowsSkeleton label="Recent calls" />
      ) : week.status === "error" ? (
        <p className={styles.quiet} role="alert">
          Calls didn&apos;t load.{" "}
          <button
            data-sx-feature="home_recent_calls_retry"
            type="button"
            className={styles.retry}
            onClick={retry}
          >
            Try again
          </button>
        </p>
      ) : rows.length ? (
        <CallRows rows={rows} now={now} label="Recent calls" days={false} />
      ) : (
        <p className={styles.quiet}>No calls yet this week.</p>
      )}
    </section>
  );
}

/** 7. Today's numbers on this side, two by two (Dipak's picture). */
/** Whether this phone app reads its call history: false in an app version
 *  that can't yet; null in a browser, or until the phone answers. */
function useCallHistory(): boolean | null {
  const [readable, setReadable] = useState<boolean | null>(null);
  useEffect(() => {
    if (!inPhoneApp()) return;
    let alive = true;
    void callLogStatus().then((status) => {
      if (alive) setReadable(status !== null);
    });
    return () => {
      alive = false;
    };
  }, []);
  return readable;
}

export function TodayPerformance({
  side,
  own,
  failed = false,
  other = null,
}: {
  side: Side;
  own: HomeSide | null;
  /** The numbers didn't load: a dash each, as on the tiles above. */
  failed?: boolean;
  /** The other side's numbers: when this side has no call today and that one
   *  has, a line says so (#170: Inbound's Attempted 0 beside Cold calls). */
  other?: HomeSide | null;
}) {
  const numbers = own?.numbers;
  const readable = useCallHistory();
  const calls = `/analysis/calls?day=today&side=${side}`;
  // A call whose outcome the phone never told us is neither connected nor
  // not, and talk time says what measured it (owner and Dipak, 2 Nov 2026);
  // every number opens the calls it counts.
  const unknown = numbers?.unknown ?? 0;
  const talked = numbers?.talk_seconds ?? 0;
  const recorded = numbers?.talk_recorded_seconds;
  // A ring's arc is a real share or nothing (honest numbers): Connected, or
  // Outcome known, of the calls attempted. A total has only its track.
  const figures: DoneFigure[] = [
    {
      key: "attempted",
      label: "Attempted",
      value: numbers?.calls,
      href: calls,
      icon: <PhoneOutgoing />,
    },
    unknown && numbers
      ? {
          key: "known",
          label: "Outcome known",
          value: numbers.calls - unknown,
          of: numbers.calls,
          href: `${calls}&outcome=known`,
          icon: <PhoneCall />,
          share: numbers.calls
            ? (numbers.calls - unknown) / numbers.calls
            : null,
        }
      : {
          key: "connected",
          label: "Connected",
          value: numbers?.connected,
          of: numbers?.calls,
          href: `${calls}&outcome=connected`,
          icon: <PhoneCall />,
          share: numbers?.calls ? numbers.connected / numbers.calls : null,
        },
    {
      key: "talk",
      icon: <Clock />,
      label:
        !talked || recorded === undefined
          ? "Talk time"
          : recorded === talked
            ? "Talk · recordings"
            : recorded
              ? "Talk time"
              : "Talk · call history",
      value: numbers
        ? talkOrDash(
            numbers.talk_seconds,
            numbers.talk_estimated_seconds,
            (seconds) => breakLength(Math.round(seconds / 60)),
          )
        : null,
      href: `${calls}&outcome=connected`,
    },
    {
      key: "follow_ups",
      // Under "Done today", "Follow-ups" says it, and leaves room for the
      // chevron that says it opens (the Orchestrator for the owner, 13 Nov
      // 2026; seller Flow 1, F4).
      label: "Follow-ups",
      value: numbers?.follow_ups_done,
      href: leadsHref(side, { view: "follow_ups", when: "today" }),
      icon: <CalendarCheck />,
    },
  ];
  return (
    <DoneToday
      id="performance-title"
      end={
        <Link
          data-sx-feature="home_seller_see_details"
          className={styles.seeAll}
          href="/growth"
        >
          See details
          <ChevronRight size={16} aria-hidden="true" />
        </Link>
      }
      note={`${side === "cold" ? "Cold calls only" : "Inbound calls only"} · Today`}
      figures={
        failed && !numbers
          ? figures.map((figure) => ({ ...figure, value: "–" }))
          : figures
      }
    >
      {numbers && !numbers.calls && other?.numbers?.calls ? (
        <p className={styles.listQuiet}>
          {`${other.numbers.calls} tried on ${side === "cold" ? "Inbound" : "Cold"} today`}
        </p>
      ) : null}
      {unknown && readable === false ? (
        <p className={styles.listQuiet}>
          Call history isn&apos;t available in this app version yet
        </p>
      ) : null}
    </DoneToday>
  );
}

/** One seller's day, in H5's order (owner's pick, 10 Nov 2026). */
export function SellerBlocks({
  desk,
  side,
  onSide,
  access: given,
  state = "ready",
  stale = false,
}: {
  /** Null while Home reads, or when the read failed. */
  desk: HomeDesk | null;
  side: Side;
  onSide: (side: Side) => void;
  /** Which sides this seller works, when the page read them beside the desk;
   *  null while they are on the way, and the selector's place is held. */
  access?: SidesAccess | null;
  /** Loading and error draw the top four blocks in their final places and
   *  sizes, so nothing moves when the desk arrives (FRAMEWORK L6). */
  state?: "ready" | "loading" | "error";
  /** The desk is what it showed last: its new read failed. */
  stale?: boolean;
}) {
  const fetched = useSidesAccess(given === undefined);
  const access = given === undefined ? fetched : given;
  const { tasks, late, overdue, failed, reload, done } = useTaskList(true);
  // Only the type this seller works when they don't have both.
  const shown: Side =
    access && !access.inbound && access.cold
      ? "cold"
      : access && access.inbound && !access.cold
        ? "inbound"
        : side;
  const own = desk?.sides?.[shown] ?? null;
  const go = useGo();
  const ready = desk !== null && state === "ready";
  // Nobody next, but a part of the leads didn't load: that is no "all caught
  // up" (26 Dec 2026: a seller with a bad network stopped calling).
  const queue = useQueueOverdue();
  const unread = ready && (stale || own === null);
  const nextUnknown =
    ready && !own?.next_lead && (unread || queue === "failed");
  // Nor before the Work queue has answered.
  const nextWaits = ready && !own?.next_lead && !unread && queue === "wait";
  const nextState = nextUnknown
    ? "error"
    : nextWaits
      ? "loading"
      : ready
        ? "ready"
        : state;
  // On a phone a seller's past days are the round calendar beside Inbound and
  // Cold, where Leads has its filters; with one lead type, or on a computer,
  // they stay beside Today's overview.
  const wide = useWideHome();
  const dayInRow = useContext(DayInScopeRow);
  const both = access ? access.inbound && access.cold : given === null;
  const dayBeside = both && !wide && !dayInRow;
  // The other lead type slides in from its side; Home's first drawing takes
  // its outline's place and stands still.
  const [turned, setTurned] = useState(false);
  const turnTo = (next: Side) => {
    setTurned(true);
    onSide(next);
  };
  const listed =
    tasks === null
      ? null
      : [
          ...late.filter(
            (task) => !tasks.some((item) => item.task_id === task.task_id),
          ),
          ...tasks,
        ];
  const pending = desk ? (
    <PendingAction
      calls={desk.unanswered}
      onFinish={(leadId, calledAt) => {
        handOverAnswer(leadId, calledAt);
        go("/leads");
      }}
    />
  ) : null;
  const other = desk?.sides?.[shown === "cold" ? "inbound" : "cold"] ?? null;
  // A phone: whom to call next, large, then one thing at a time.
  if (!wide)
    return (
      <HomeLeadHost me={desk?.me ?? null} onChanged={retryHome}>
        <div
          className={[styles.me, styles.oneByOne, turned ? styles.turned : ""]
            .filter(Boolean)
            .join(" ")}
        >
          {pending}
          {both ? (
            <div
              className={styles.sideRow}
              data-day={dayBeside ? "" : undefined}
            >
              {access ? (
                <SideBlock
                  side={shown}
                  access={access}
                  own={own}
                  inbound={desk?.sides?.inbound ?? null}
                  onSide={turnTo}
                />
              ) : (
                <SideWait side={shown} />
              )}
              {dayBeside && own ? (
                <PastDayButton side={shown} me={desk?.me?.person_id ?? null} />
              ) : null}
            </div>
          ) : null}
          <NextCall
            side={shown}
            own={own}
            state={nextState}
            other={access?.inbound && access.cold ? other : null}
            onSide={turnTo}
          />
          {ready ? (
            <HomeRail
              id="seller"
              label="Today"
              plates={[
                {
                  ...PLATE.list,
                  body: (
                    <TodayPlate
                      told={nextState === "error"}
                      side={shown}
                      own={own}
                      me={desk.me?.person_id ?? null}
                      overdue={hasOverdue(desk.queue, shown)}
                      unread={unread}
                      tasks={listed}
                      failed={failed}
                      onDone={done}
                      onRetry={reload}
                      onMoved={reload}
                    />
                  ),
                },
                {
                  ...PLATE.leads,
                  body: (
                    <TodayCards
                      side={shown}
                      own={own}
                      tasks={null}
                      failed={own === null}
                      dayBeside
                      some
                    />
                  ),
                },
                {
                  ...PLATE.done,
                  body: (
                    <div className={styles.donePlate}>
                      <TodayPerformance
                        side={shown}
                        own={own}
                        failed={own === null}
                        other={other}
                      />
                      {dayBeside || dayInRow || !own ? null : (
                        <span className={styles.donePast}>
                          <PastDayButton
                            side={shown}
                            me={desk.me?.person_id ?? null}
                          />
                        </span>
                      )}
                      <MyTargetsCard />
                    </div>
                  ),
                },
                {
                  key: "face",
                  name: "Set up",
                  icon: Sparkles,
                  body: <FaceStep />,
                },
              ]}
            />
          ) : state === "error" ? null : (
            <PlatesWait side={shown} />
          )}
        </div>
      </HomeLeadHost>
    );
  return (
    <HomeLeadHost me={desk?.me ?? null} onChanged={retryHome}>
      <>
        <SlotLayout
          plan={SELLER_HOME}
          className={turned ? `${styles.me} ${styles.turned}` : styles.me}
          blocks={{
            // A call still waiting for its answer comes first, as on Leads
            // (teardown 3: an answer is never lost); Finish opens it at its
            // question there.
            finish: pending,
            side: access ? (
              both ? (
                <div
                  className={styles.sideRow}
                  data-day={dayBeside ? "" : undefined}
                >
                  <SideBlock
                    side={shown}
                    access={access}
                    own={own}
                    inbound={desk?.sides?.inbound ?? null}
                    onSide={turnTo}
                  />
                  {dayBeside && own ? (
                    <PastDayButton
                      side={shown}
                      me={desk?.me?.person_id ?? null}
                    />
                  ) : null}
                </div>
              ) : null
            ) : given === null ? (
              <div
                className={styles.sideRow}
                data-day={dayBeside ? "" : undefined}
              >
                <SideWait side={shown} />
              </div>
            ) : null,
            cards: (
              <TodayCards
                side={shown}
                own={own}
                me={desk?.me?.person_id ?? null}
                dayBeside={dayBeside}
                failed={state === "error" || (ready && own === null)}
                tasksFailed={state === "error" || failed}
                tasks={
                  ready && tasks
                    ? tasks.filter((task) => task.status !== "done").length
                    : null
                }
                taskMarks={
                  ready && tasks
                    ? {
                        done: tasks.filter((task) => task.status === "done")
                          .length,
                        open: tasks.filter((task) => task.status !== "done")
                          .length,
                      }
                    : null
                }
                lateTasks={ready ? overdue : null}
              />
            ),
            next: (
              <NextCall
                side={shown}
                own={own}
                closed={desk?.me?.calls_closed}
                state={nextState}
                other={
                  access?.inbound && access.cold
                    ? (desk?.sides?.[shown === "cold" ? "inbound" : "cold"] ??
                      null)
                    : null
                }
                onSide={turnTo}
              />
            ),
            list: ready ? (
              <TodaysList
                side={shown}
                own={own}
                me={desk.me?.person_id ?? null}
                overdue={hasOverdue(desk.queue, shown)}
                unread={unread}
                tasks={listed}
                failed={failed}
                onDone={done}
                onRetry={reload}
                onMoved={reload}
              />
            ) : state === "error" ? null : (
              <ListWait />
            ),
            done: ready ? (
              <div className={styles.doneAndFace}>
                <TodayPerformance
                  side={shown}
                  own={own}
                  failed={own === null}
                  other={
                    desk?.sides?.[shown === "cold" ? "inbound" : "cold"] ?? null
                  }
                />
                <MyTargetsCard />
                <ChooseFaceLine />
              </div>
            ) : state === "error" ? null : (
              <TodayPerformance side={shown} own={null} />
            ),
          }}
        />
      </>
    </HomeLeadHost>
  );
}

/** The viewer's next follow-ups on the lead type shown; both types' together,
 *  soonest first, each knowing its own. */
export function nextFollowUps(
  sides: HomeDesk["sides"],
  side: FloorSide,
): Upcoming[] {
  const of = (one: Side): Upcoming[] =>
    (sides?.[one]?.upcoming ?? []).map((lead) => ({ ...lead, side: one }));
  if (side !== "all") return of(side);
  return [...of("inbound"), ...of("cold")].sort(
    (a, b) => timeOf(a.next_action_at) - timeOf(b.next_action_at),
  );
}

/** The owner's own work on the Team Home: three of today's tasks and the next
 *  two follow-ups on the lead type shown (Dipak: owners have their tasks too).
 *  What is empty is one quiet line under what isn't (22 Dec 2026: two tall "All
 *  clear" cards pushed the team's work down the phone). */
export function MyTasks({
  desk,
  side,
  team = false,
  named = null,
}: {
  desk: HomeDesk;
  side: FloorSide;
  /** On the Team Home, not the owner's own Me. */
  team?: boolean;
  /** The lead the page's Next up already names: not said here again. */
  named?: string | null;
}) {
  // Late ones too, first and in red (owner, live bench, 11 Dec 2026: a task
  // past its time never showed on Home).
  const { tasks, late, failed, reload, done } = useTaskList(true);
  const shown =
    tasks === null
      ? null
      : [
          ...late.filter(
            (one) => !tasks.some((t) => t.task_id === one.task_id),
          ),
          ...tasks,
        ];
  const planned = nextFollowUps(desk.sides, side);
  const upcoming = planned.filter((lead) => lead.lead_id !== named);
  // Held here, not by the quiet line: tasks that land while one is being
  // written take the line away, never the sheet.
  const [adding, setAdding] = useState(false);
  // Still being read: the quiet line's own height, so most days nothing moves.
  const waiting = shown === null && !failed;
  const noTasks = waiting || (shown !== null && !shown.length);
  const none = noTasks ? (
    <NothingMine
      words={
        waiting
          ? null
          : planned.length
            ? "No tasks today"
            : "No tasks or follow-ups today"
      }
      onAdd={() => setAdding(true)}
    />
  ) : null;
  // A phone says both on one plate.
  const joined = !useWideHome() && upcoming.length > 0;
  return (
    <>
      {noTasks ? null : (
        <TodayTasks
          title="My tasks"
          tasks={shown}
          failed={failed}
          onDone={done}
          onRetry={reload}
          onAdded={reload}
          side={side === "cold" ? "cold" : "inbound"}
          onMoved={reload}
          me={desk.me?.person_id ?? null}
        />
      )}
      {upcoming.length ? (
        <UpcomingFollowUps
          side={side}
          own={{ upcoming }}
          team={team}
          foot={joined ? none : null}
        />
      ) : null}
      {joined ? null : none}
      <AddTaskSheet
        open={adding}
        onClose={() => setAdding(false)}
        onAdded={() => {
          setAdding(false);
          reload();
        }}
      />
    </>
  );
}

/** Your own work when there is none: one line, and Add task. */
function NothingMine({
  words,
  onAdd,
}: {
  /** Null while it is being read. */
  words: string | null;
  onAdd: () => void;
}) {
  return (
    <section className={styles.nothingMine} aria-label="My tasks" data-quiet="">
      <Link data-sx-feature="home_seller_see_all_tasks" href="/leads?tab=tasks">
        <ListChecks size={18} strokeWidth={2.2} aria-hidden="true" />
        <span aria-busy={words === null || undefined}>
          {words ?? "My tasks"}
        </span>
      </Link>
      <button
        data-sx-feature="home_seller_add_task"
        type="button"
        onClick={onAdd}
      >
        <Plus size={16} strokeWidth={2.5} aria-hidden="true" />
        Add task
      </button>
    </section>
  );
}
