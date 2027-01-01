"use client";

import { controlChoiceValue } from "../ui/kit";
import { CalendarClock, ListChecks, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useDesktopUi } from "../shell/calm/desktop-ui";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { displayName } from "../display-name";
import { handOverCall, handOverLead } from "../leads/lead-handoff";
import {
  readWorkQueue,
  when,
  type LeadRow,
  type WorkQueue as Queue,
} from "../leads/leads-client";
import { LeadSignals } from "../leads/lead-signals";
import { AppCard, AppCardSkeleton, AppLogo } from "../leads/app-card";
import { dismissNotice, notify } from "../notice-center";
import { indiaToday } from "./home-day";
import { homeFailed, keepHome, useHomeKept } from "./home-load";
import { onRetryQueue, tellQueueOverdue } from "./queue-overdue";
import { Fold, look, one, PlateRow } from "../ui/one/one";
import styles from "./work-queue.module.css";
import { useWideHome } from "./wide-home";

const TABS = [
  ["priority", "Priority"],
  ["fresh", "Uncontacted"],
  ["due", "Due today"],
  ["overdue", "Overdue"],
  ["upcoming", "Upcoming"],
  ["visits", "Site visits"],
  ["hot", "Hot"],
] as const;
type Tab = (typeof TABS)[number][0];
const EMPTY: Record<Tab, string> = {
  priority:
    "Nothing urgent right now. Calls, follow-ups and visits will line up here.",
  fresh: "All caught up. No leads waiting for a first call.",
  due: "No tasks due today.",
  overdue: "No overdue follow-ups.",
  upcoming: "No upcoming tasks.",
  visits: "No site visits today or tomorrow.",
  hot: "No hot leads yet. Returning buyers waiting for a call appear here.",
};

/** On a phone the queue is one row, late work counted on it, and opens in its
 *  place: Today's list and Next action above say what is next. */
function PhoneQueue({
  late = 0,
  open = false,
  onOpen,
  children,
}: {
  late?: number;
  open?: boolean;
  onOpen?: (open: boolean) => void;
  children?: ReactNode;
}) {
  return (
    <section
      {...one(`${look.plate} ${styles.phone}`)}
      aria-label="Work queue"
      aria-busy={onOpen ? undefined : true}
      inert={!onOpen}
    >
      <h2>
        <PlateRow
          data-sx-feature="home_work_queue_open"
          icon={<ListChecks size={20} strokeWidth={1.75} />}
          tone={late ? "late" : undefined}
          name="Work queue"
          value={late ? <span data-late="">{`${late} late`}</span> : null}
          open={open}
          controls="queue-fold"
          onClick={() => onOpen?.(!open)}
        />
      </h2>
      <Fold id="queue-fold" open={open}>
        {children}
      </Fold>
    </section>
  );
}

/** A line as its bare words, so a name is found only whole ("Om" is not in
 *  "Come back"), in any script. */
const inWords = (line: string) =>
  ` ${line
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim()} `;

function QueueLead({ lead, note }: { lead: LeadRow; note?: string }) {
  return (
    <li className={styles.row}>
      <Link
        data-sx-feature="home_queue_lead_open"
        href="/leads"
        onClick={() => handOverLead(lead.lead_id)}
        className={styles.main}
      >
        <strong>{displayName(lead.name)}</strong>
        <small>{note ?? lead.source_label}</small>
        <LeadSignals lead={lead} />
      </Link>
      <Link
        data-sx-feature="home_work_queue_call"
        href="/leads"
        onClick={() => handOverCall(lead)}
        className={styles.action}
        aria-label={`Call ${displayName(lead.name)}`}
      >
        Call
      </Link>
    </li>
  );
}

export function WorkQueue() {
  const calm = useDesktopUi();
  // The queue it showed last today, until the read below refreshes it.
  const kept = calm ? "queue:fresh" : "queue";
  const last = useHomeKept<Queue>(kept);
  const [fresh, setQueue] = useState<Queue | null>(null);
  const queue = fresh ?? last;
  const requestedTab = useSyncExternalStore(
    (change) => {
      window.addEventListener("popstate", change);
      window.addEventListener("sx:queue-tab", change);
      return () => {
        window.removeEventListener("popstate", change);
        window.removeEventListener("sx:queue-tab", change);
      };
    },
    () => {
      const value = new URLSearchParams(window.location.search).get("queue");
      return TABS.find(([key]) => key === value)?.[0] ?? "priority";
    },
    () => "priority" as Tab,
  );
  // An address that names a tab came for the queue: it stands open.
  const named = useSyncExternalStore(
    (change) => {
      window.addEventListener("popstate", change);
      return () => window.removeEventListener("popstate", change);
    },
    () => new URLSearchParams(window.location.search).has("queue"),
    () => false,
  );
  const [opened, setOpened] = useState<boolean | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(true);
  const [failed, setFailed] = useState(false);
  // Phone Home shows no Site visits tab (see wide-home.ts).
  const wide = useWideHome();
  const sequence = useRef(0);
  const tabStrip = useRef<HTMLDivElement>(null);
  // Today's list above reads the same number, before the page is painted. An
  // older answer's nought is no answer once the new read has failed.
  const late = queue?.counts.overdue ?? 0;
  const overdue =
    failed && !late ? "failed" : queue ? late : busy ? "wait" : null;
  useLayoutEffect(() => tellQueueOverdue(overdue), [overdue]);
  useLayoutEffect(() => () => tellQueueOverdue(null), []);
  const told = useRef(false);
  const shown = useRef(false);
  useEffect(() => {
    shown.current = queue !== null && queue !== undefined;
  }, [queue]);
  useEffect(
    () =>
      onRetryQueue(() => {
        setBusy(true);
        setAttempt((n) => n + 1);
      }),
    [],
  );
  useEffect(() => {
    const controller = new AbortController();
    let fetched = 0;
    const refresh = async () => {
      const request = ++sequence.current;
      const day = indiaToday();
      try {
        const next = await (calm
          ? readWorkQueue(controller.signal, true)
          : readWorkQueue(controller.signal));
        if (
          controller.signal.aborted ||
          request !== sequence.current ||
          !next?.counts
        )
          return;
        keepHome(kept, next, day);
        setQueue(next);
        setFailed(false);
        if (told.current) dismissNotice("work-queue-load");
        told.current = false;
        fetched = Date.now();
      } catch (error) {
        if (controller.signal.aborted || request !== sequence.current) return;
        homeFailed(kept, error);
        setFailed(true);
        // With nothing to show its own card says it. Over what is kept it is
        // said once, not on every try.
        if (!shown.current || told.current) return;
        told.current = true;
        notify({
          id: "work-queue-load",
          tone: "info",
          title: "Work queue is from earlier",
          message: "It didn't load just now. Your work is safe.",
          action: { label: "Try again", run: () => setAttempt((n) => n + 1) },
        });
      } finally {
        if (!controller.signal.aborted && request === sequence.current)
          setBusy(false);
      }
    };
    const focus = () => {
      if (!document.hidden && Date.now() - fetched > 60_000) void refresh();
    };
    const ticker = window.setInterval(() => {
      if (!document.hidden && Date.now() - fetched > 30_000) void refresh();
    }, 30_000);
    window.addEventListener("focus", focus);
    document.addEventListener("visibilitychange", focus);
    void refresh();
    return () => {
      controller.abort();
      window.clearInterval(ticker);
      window.removeEventListener("focus", focus);
      document.removeEventListener("visibilitychange", focus);
    };
  }, [attempt, calm, kept]);
  useEffect(() => {
    const strip = tabStrip.current;
    const selected = strip?.querySelector<HTMLElement>(
      '[aria-selected="true"]',
    );
    if (!selected || !strip) return;
    const chip = selected.getBoundingClientRect();
    const viewport = strip.getBoundingClientRect();
    // Scroll only the strip, including a restored selection after data loads.
    // scrollIntoView would also move the surrounding Home page.
    if (chip.left < viewport.left)
      strip.scrollLeft += chip.left - viewport.left;
    else if (chip.right > viewport.right)
      strip.scrollLeft += chip.right - viewport.right;
  }, [requestedTab, queue]);
  const logo = <AppLogo icon={ListChecks} />;
  const refresh = () => {
    setBusy(true);
    setAttempt((n) => n + 1);
  };
  if (!queue)
    return !failed && !wide ? (
      <PhoneQueue />
    ) : failed && !wide ? (
      <section
        {...one(`${look.plate} ${styles.phoneFailed}`)}
        aria-label="Work queue"
      >
        <p>Your work queue didn&apos;t load. Your leads are safe.</p>
        <button
          data-sx-feature="home_work_queue_refresh"
          type="button"
          onClick={refresh}
          disabled={busy}
        >
          {busy ? "Trying…" : "Try again"}
        </button>
      </section>
    ) : failed ? (
      // The failed queue keeps its card, on a phone as on a computer, not a
      // bare grey button (owner, desktop bench and live bench, 12 Dec 2026).
      <AppCard
        title="Work queue"
        logo={logo}
        summary="Your work queue didn't load. Your leads are safe."
        action={
          <button
            data-sx-feature="home_work_queue_refresh"
            type="button"
            className={styles.refresh}
            onClick={refresh}
            disabled={busy}
          >
            <RefreshCw size={16} aria-hidden="true" />
            {busy ? "Trying…" : "Try again"}
          </button>
        }
      />
    ) : (
      <AppCardSkeleton title="Work queue" logo={logo} lines={4} />
    );
  // What Priority holds: nothing there, and a phone opens on a list that has
  // something and leaves Priority out.
  const urgent =
    queue.fresh.length +
    queue.stale.length +
    queue.overdue.length +
    queue.due.length +
    queue.visits.length;
  const tabs = TABS.filter(
    ([key]) =>
      (key !== "visits" || wide) &&
      (wide
        ? (key !== "visits" && key !== "hot") || (queue.counts[key] ?? 0) > 0
        : key === "priority"
          ? urgent > 0
          : (queue.counts[key] ?? 0) > 0),
  );
  // A saved URL or a refresh can empty a previously selected optional tab.
  // Keep one visible tab selected and its panel labelled by a real button.
  const tab = tabs.some(([key]) => key === requestedTab)
    ? requestedTab
    : (tabs[0]?.[0] ?? "priority");
  const leads =
    tab === "fresh"
      ? queue.fresh
      : tab === "hot"
        ? queue.hot
        : tab === "priority"
          ? [...queue.fresh, ...queue.stale].slice(0, 10)
          : [];
  const tasks =
    tab === "priority"
      ? [...queue.overdue, ...queue.due].slice(0, 10)
      : tab === "due" || tab === "overdue" || tab === "upcoming"
        ? queue[tab]
        : [];
  const visits = tab === "visits" || tab === "priority" ? queue.visits : [];
  const stale = tab === "fresh" ? queue.stale : [];
  const empty =
    !leads.length && !tasks.length && !visits.length && !stale.length;
  // Nothing in any list: on a phone the parts above have said so already.
  if (!wide && empty && !tabs.length) return null;
  const selected = (next: Tab) => {
    setOpened(true);
    const url = new URL(window.location.href);
    url.searchParams.set("queue", next);
    window.history.replaceState(
      window.history.state,
      "",
      url.pathname + url.search + url.hash,
    );
    window.dispatchEvent(new Event("sx:queue-tab"));
  };
  const lists = (
    <>
      <div
        ref={tabStrip}
        role="tablist"
        aria-label="Work queue"
        className={styles.tabs}
      >
        {tabs.map(([key, label], index) => (
          <button
            data-sx-feature="home_queue_tab_select"
            data-sx-value={controlChoiceValue(
              [
                "priority",
                "fresh",
                "due",
                "overdue",
                "upcoming",
                "visits",
                "hot",
              ],
              key,
            )}
            data-sx-kind="change"
            key={key}
            type="button"
            role="tab"
            id={`queue-tab-${key}`}
            aria-selected={key === tab}
            aria-controls="queue-panel"
            tabIndex={key === tab ? 0 : -1}
            onClick={() => selected(key)}
            onKeyDown={(event) => {
              const at =
                event.key === "Home"
                  ? 0
                  : event.key === "End"
                    ? tabs.length - 1
                    : event.key === "ArrowRight"
                      ? (index + 1) % tabs.length
                      : event.key === "ArrowLeft"
                        ? (index + tabs.length - 1) % tabs.length
                        : null;
              if (at === null) return;
              event.preventDefault();
              selected(tabs[at][0]);
              document.getElementById(`queue-tab-${tabs[at][0]}`)?.focus();
            }}
          >
            {label}
            {key !== "priority" ? ` (${queue.counts[key] ?? 0})` : ""}
          </button>
        ))}
      </div>
      <div
        role="tabpanel"
        id="queue-panel"
        aria-labelledby={`queue-tab-${tab}`}
      >
        {empty ? (
          <p>
            {EMPTY[tab]}{" "}
            <Link data-sx-feature="home_work_queue_open_leads" href="/leads">
              Open leads
            </Link>
          </p>
        ) : null}
        <ul className={styles.rows}>
          {/* Promised work stays visible before the uncontacted backlog. */}
          {tasks.map((task) => {
            const who = task.lead_name ? displayName(task.lead_name) : "";
            // On a phone a row says a name once ("Call back Asha Rao" has it
            // already), and work past its time says so in red.
            const named = !wide && inWords(task.title).includes(inWords(who));
            const late =
              !wide &&
              queue.overdue.some((item) => item.task_id === task.task_id);
            return (
              <li key={task.task_id} className={styles.row}>
                <Link
                  data-sx-feature="home_queue_task_open"
                  href="/leads"
                  onClick={() => task.lead_id && handOverLead(task.lead_id)}
                  className={styles.main}
                >
                  <strong>{task.title}</strong>
                  <small data-late={late || undefined}>
                    {late ? (
                      <>
                        <CalendarClock
                          size={14}
                          strokeWidth={2}
                          aria-hidden="true"
                        />
                        {"Late · "}
                      </>
                    ) : null}
                    {when(task.starts_at)}
                    {who && !named ? ` · ${who}` : ""}
                  </small>
                </Link>
              </li>
            );
          })}
          {leads.map((lead) => (
            <QueueLead key={lead.lead_id} lead={lead} />
          ))}
          {visits.map((visit) => (
            <QueueLead
              key={visit.lead.lead_id}
              lead={visit.lead}
              note={`${when(visit.starts_at)}${visit.location ? ` · ${visit.location}` : ""}`}
            />
          ))}
        </ul>
        {stale.length ? (
          <>
            <h4>
              Earlier leads still waiting for a first call ({queue.counts.stale}
              )
            </h4>
            <ul className={styles.rows}>
              {stale.map((lead) => (
                <QueueLead
                  key={lead.lead_id}
                  lead={lead}
                  note={`No contact since ${new Date(lead.created_at).toLocaleDateString()}`}
                />
              ))}
            </ul>
          </>
        ) : null}
        {tab !== "priority" &&
        (queue.counts[tab] ?? 0) >
          leads.length + tasks.length + visits.length + stale.length ? (
          <p>
            Showing the first{" "}
            {leads.length + tasks.length + visits.length + stale.length} of{" "}
            {queue.counts[tab]}. Work through these, then refresh for the rest.
          </p>
        ) : null}
      </div>
    </>
  );
  if (!wide)
    return (
      <PhoneQueue
        late={queue.counts.overdue ?? 0}
        open={opened ?? named}
        onOpen={setOpened}
      >
        <div className={styles.phoneLists}>{lists}</div>
      </PhoneQueue>
    );
  return (
    <AppCard
      title="Work queue"
      logo={logo}
      action={
        // It reads itself again every half minute and on coming back.
        <button
          data-sx-feature="home_work_queue_refresh"
          type="button"
          className={styles.refresh}
          onClick={refresh}
          disabled={busy}
        >
          <RefreshCw size={16} aria-hidden="true" />
          {busy ? "Refreshing…" : "Refresh"}
        </button>
      }
    >
      {lists}
    </AppCard>
  );
}
