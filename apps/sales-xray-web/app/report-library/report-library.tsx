"use client";

/**
 * Calls (/analysis/calls): the seller's recorded calls and, for an owner, the
 * team's. sx-redesign board pick 08-calls, "summary first" (owner, 21 Nov
 * 2026), on Dipak's Reports V4 (docs/handoffs/dipak-folder-20261113/
 * REPORTS-V4-SPEC.md, 13 Nov 2026).
 *
 * - One hero card says the one thing that matters: how many calls need your
 *   review (no report yet, and nothing working on it), with one green button
 *   that shows them. With none, it counts the reports ready and the button is
 *   Analyse a call.
 * - A switch: All, Needs review (N), Reports ready. Search and Filters (lead
 *   type and a From–To calendar) work on every view; the filters show as
 *   chips, and nothing matching says so and clears everything in one tap.
 * - The calls, newest first, under Today, Yesterday and earlier days: the
 *   lead, how long and when, how the call ended in one word, and the report's
 *   state. Save keeps a report in Saved Reports.
 * - Under the list: Analyse a call (when the hero button is Review), Your
 *   phone calls in a workspace, and Find my old calls in the phone app.
 * - Analyse a call (?view=analyse): the upload box and Choose audio file; the file goes on to New analysis, the existing flow.
 * - Your calls (?view=calls, or a number from Home or Team): the phone's own
 *   calls, as before.
 *
 * A row opens the call's existing report (Report, Prospect, Coaching). The
 * view, search and filters live in the address, so Back from a report finds
 * the list as it was left.
 */

import {
  Ban,
  CalendarClock,
  CircleHelp,
  Lightbulb,
  PhoneForwarded,
  TrendingUp,
  AudioWaveform,
  Bookmark,
  Disc3,
  Gem,
  Globe,
  Headphones,
  MessageCircle,
  Mic,
  Monitor,
  Music,
  PhoneCall,
  Radio,
  Smartphone,
  type LucideIcon,
  ChevronLeft,
  ChevronRight,
  CircleDashed,
  Ellipsis,
  FileAudio,
  FileText,
  Phone,
  Plus,
  Link2,
  Search,
  Share2,
  SlidersHorizontal,
  X,
} from "lucide-react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { useRouter, useSearchParams } from "next/navigation";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from "react";

import { AcquisitionError } from "../acquisition-client";
import { AcquisitionShell } from "../acquisition-shell";
import { CALLS_PATH, NEW_ANALYSIS_PATH, callPath } from "../analysis-routes";
import { callDate } from "../call-status";
import { OldCallsCard } from "../calls/old-calls/old-calls-card";
import { callsFilter, PhoneCalls } from "../calls/phone-calls";
import { useReadingPoll } from "../calls/ready-poll";
import {
  OPEN_FILL,
  readyChip,
  readyInWords,
  soonestReading,
} from "../calls/ready-state";
import {
  lastNoted,
  noteCalls,
  openedStrip,
  pickStrip,
  readyUntil,
  stripName,
  stripShare,
} from "../calls/ready-strip";
import { CALLS_PAGE_NAME } from "../calls-page-name";
import { RecordingLine } from "../capture-setup/recording-check";
import { RecordingHealthCard } from "../capture-guard/recording-health-card";
import { useDisplayDates } from "../display-clock";
import type { DisplayDates } from "../display-dates";
import { notify } from "../notice-center";
import { SignedOutWelcome } from "../shell/signed-out-welcome";
import { useTabAgain } from "../shell/tab-again";
import { OVERLAY_DEPTH_KEY } from "../ui/back-close";
import { Meter } from "../ui/kit";
import { SectionBoundary } from "../ui/section-boundary";
import { useWorkspaceAccess } from "../workspace-access";
import { Sheet } from "../ui/sheet";
import { FilterSheet } from "./filter-sheet";
import {
  NO_FILTERS,
  SAVED_LABEL,
  activeFilterCount,
  completeRange,
  countLine,
  isDay,
  isLeadTypeFilter,
  leadTypeLabel,
  newestFirst,
  rangeWords,
  visibleReports,
  type ReportQuery,
  type ReportRow,
} from "./report-filter";
import {
  markSaved,
  readReports,
  saveReport,
  shelveReports,
  shelvedReports,
  watchShelves,
} from "./report-rows";
import styles from "./report-library.module.css";
import sideStyles from "../ui/side-selector.module.css";
import {
  RECORDING_ACCEPT,
  RECORDING_FORMATS,
  RECORDING_KINDS,
  handOverRecording,
} from "./upload-handoff";

/** Rows shown at first, and added by each Show more. */
export const PAGE_ROWS = 20;
const RETURN_KEY = "sx.reports.return";

/** The switch: every call, the ones waiting on you, the ones with a report. */
export type Tab = "all" | "review" | "ready" | "reports";
export const TABS: readonly (readonly [Tab, string])[] = [
  ["all", "All"],
  ["review", "Needs review"],
  ["ready", "Reports ready"],
];

/** The filters a list address carries (tab=all&q=…&type=…&from=…&to=…). */
export function filtersFromAddress(params: URLSearchParams): ReportQuery {
  const type = params.get("type");
  const from = params.get("from");
  const to = params.get("to");
  const range = completeRange(isDay(from) ? from : null, isDay(to) ? to : null);
  return {
    query: params.get("q") ?? "",
    leadType: isLeadTypeFilter(type) ? type : null,
    from: range?.from ?? null,
    to: range?.to ?? null,
  };
}

export function tabFromAddress(params: URLSearchParams): Tab {
  const tab = params.get("tab");
  return tab === "review" || tab === "ready" || tab === "reports" ? tab : "all";
}

/** The list's address for this view and these filters, other keys kept. */
export function listAddress(
  current: URLSearchParams,
  tab: Tab,
  filters: ReportQuery,
): string {
  const next = new URLSearchParams(current);
  for (const key of ["tab", "q", "type", "from", "to"]) next.delete(key);
  if (tab !== "all") next.set("tab", tab);
  if (filters.query) next.set("q", filters.query);
  if (filters.leadType) next.set("type", filters.leadType);
  const range = completeRange(filters.from, filters.to);
  if (range) {
    next.set("from", range.from);
    next.set("to", range.to);
  }
  const search = next.toString();
  return `${CALLS_PATH}${search ? `?${search}` : ""}`;
}

/** The rows a view holds, before search and filters. */
export function rowsForTab(rows: readonly ReportRow[], tab: Tab): ReportRow[] {
  if (tab === "review") return rows.filter((row) => row.needsReview);
  if (tab === "ready" || tab === "reports")
    return rows.filter((row) => row.ready);
  return [...rows];
}

/** The list a report was opened from, for its way back (session only). */
export function rememberReturn(address: string) {
  try {
    sessionStorage.setItem(RETURN_KEY, address);
  } catch {
    /* no storage: Back still returns through history */
  }
}

function useIdentity() {
  const access = useWorkspaceAccess();
  const context =
    access?.authenticated === true && access.status === "ready"
      ? access.context
      : null;
  const workspace = access?.workspaces?.find(
    (item) => item.tenant_id === context?.tenantId,
  );
  return {
    access,
    context,
    identity: context
      ? JSON.stringify([context.personId, context.sessionId, context.tenantId])
      : null,
    organisation: workspace?.kind === "organisation",
  };
}

export function ReportLibrary({
  read = readReports,
}: { read?: typeof readReports } = {}) {
  const { access, context, identity, organisation } = useIdentity();
  if (!context || !identity) {
    const loading =
      !access || access.authenticated === null || access.status === "loading";
    return (
      <AcquisitionShell
        authenticated={access?.authenticated === true}
        loading={loading}
        active="calls"
        mobileFit={false}
      >
        {loading ? (
          <ReportsSkeleton />
        ) : (
          <SignedOutWelcome
            title="Sign in to see your reports"
            text="Your analysed calls and their reports, in one place."
          />
        )}
      </AcquisitionShell>
    );
  }
  return (
    <AcquisitionShell authenticated active="calls" mobileFit={false}>
      <LibraryBody
        key={identity}
        identity={identity}
        viewerId={context.personId}
        organisation={organisation}
        read={read}
      />
    </AcquisitionShell>
  );
}

/** Why the list didn't load, said where the list is (owner, 12 Dec 2026:
 *  no pop-up for it; the page says what failed and what to do). */
type Problem = "offline" | "server" | "signed-out";

type Load = {
  rows: ReportRow[];
  status: "loading" | "ready" | "error";
  complete: boolean;
  problem: Problem | null;
};

function problemOf(error: unknown): Problem {
  if (error instanceof AcquisitionError && error.status === 401)
    return "signed-out";
  if (error instanceof AcquisitionError) return "server";
  // fetch() throws a TypeError only when nothing came back at all.
  return error instanceof TypeError || navigator.onLine === false
    ? "offline"
    : "server";
}

/** One plain sentence: what went wrong and what happens next. */
const PROBLEM_WORDS: Record<Problem, string> = {
  offline: "You're offline. They show again when you're back online.",
  server: "Sales X-Ray couldn't fetch them just now. Try again in a minute.",
  "signed-out": "You're signed out. Sign in again to see your calls.",
};

function signInHref() {
  return `/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`;
}

/** Try again, or Sign in when the session ended. */
function ProblemAction({
  problem,
  retry,
  className,
}: {
  problem: Problem | null;
  retry: () => void;
  className: string;
}) {
  return problem === "signed-out" ? (
    <a className={className} href={signInHref()}>
      Sign in
    </a>
  ) : (
    <button type="button" className={className} onClick={retry}>
      Try again
    </button>
  );
}

/** Every report of this identity: the shelf at once, then a fresh read. */
function useReports(
  identity: string,
  viewerId: string,
  read: typeof readReports,
): [Load, () => void] {
  const dates = useDisplayDates();
  const shelf = useSyncExternalStore(
    watchShelves,
    () => shelvedReports(identity),
    () => null,
  );
  const [status, setStatus] = useState<Load["status"]>(
    shelf ? "ready" : "loading",
  );
  const [problem, setProblem] = useState<Problem | null>(null);
  const [round, setRound] = useState(0);
  const timeZone = dates.timeZone;
  const retry = useCallback(() => {
    setStatus(shelvedReports(identity) ? "ready" : "loading");
    setProblem(null);
    setRound((value) => value + 1);
  }, [identity]);
  useEffect(() => {
    const controller = new AbortController();
    read({ timeZone }, viewerId, controller.signal, (rows, complete) => {
      if (controller.signal.aborted) return;
      noteCalls(rows.map(stripCallOf), Date.now());
      // A partial read never hides rows the shelf already shows.
      const known = shelvedReports(identity);
      if (complete || !known || rows.length >= known.rows.length)
        shelveReports(identity, { rows, complete });
      setStatus("ready");
      setProblem(null);
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      // No pop-up (owner, 12 Dec 2026): the list itself says it.
      setStatus("error");
      setProblem(problemOf(error));
    });
    return () => controller.abort();
  }, [identity, viewerId, timeZone, round, read]);
  // Back online: read again by itself.
  useEffect(() => {
    if (problem !== "offline") return;
    const again = () => setRound((value) => value + 1);
    window.addEventListener("online", again);
    return () => window.removeEventListener("online", again);
  }, [problem]);
  const rows = shelf?.rows ?? [];
  // While a report is being made the list reads again: at its estimate, then
  // backing off to 2 min, and not while the page is hidden (after-call spec,
  // 11 Dec 2026). A row without the report's state reads as being made while
  // it is analysing.
  const reading = soonestReading(
    rows.map((row) =>
      row.report
        ? row.report
        : row.active
          ? { id: row.id, state: "reading" as const, etaSeconds: null }
          : null,
    ),
  );
  const readAgain = useCallback(() => setRound((value) => value + 1), []);
  useReadingPoll(reading, readAgain, shelf);
  useEffect(() => {
    const again = () => {
      if (document.visibilityState === "visible")
        setRound((value) => value + 1);
    };
    document.addEventListener("visibilitychange", again);
    return () => document.removeEventListener("visibilitychange", again);
  }, []);
  return [
    {
      rows,
      status: status === "error" ? "error" : shelf ? "ready" : status,
      complete: shelf?.complete ?? false,
      problem: status === "error" ? problem : null,
    },
    retry,
  ];
}

function LibraryBody({
  identity,
  viewerId,
  organisation,
  read,
}: {
  identity: string;
  viewerId: string;
  organisation: boolean;
  read: typeof readReports;
}) {
  const params = useSearchParams();
  const router = useRouter();
  const dates = useDisplayDates();
  const view = params.get("view");
  const phoneFilter = callsFilter(params);
  const listShown = view !== "analyse" && view !== "calls" && !phoneFilter;
  const [tab, setTab] = useState<Tab>(() => tabFromAddress(params));
  const [filters, setFilters] = useState<ReportQuery>(() =>
    filtersFromAddress(params),
  );
  const [sheetOpen, setSheetOpen] = useState(false);
  const [load, retry] = useReports(identity, viewerId, read);
  const top = useRef<HTMLDivElement>(null);
  // The Calls tab tapped while Calls is open: every call, at the top.
  useTabAgain("reports", () => {
    setSheetOpen(false);
    setTab("all");
    window.scrollTo?.({ top: 0 });
  });

  // The address follows the view and the filters without a new history
  // entry, so Back from a report returns to this list as it was left. Never
  // on an open sheet's own entry (back-close.ts): once Back or the sheet's
  // closing takes it off, the page's entry gets the address.
  const syncAddress = useCallback(() => {
    if (!listShown) return;
    const state: unknown = window.history.state;
    const depth =
      state && typeof state === "object"
        ? (state as Record<string, unknown>)[OVERLAY_DEPTH_KEY]
        : undefined;
    if (typeof depth === "number" && depth > 0) return;
    const address = listAddress(
      new URLSearchParams(window.location.search),
      tab,
      filters,
    );
    if (address !== `${window.location.pathname}${window.location.search}`)
      window.history.replaceState(window.history.state, "", address);
  }, [tab, filters, listShown]);
  useEffect(() => {
    syncAddress();
    const again = () => window.setTimeout(syncAddress, 0);
    window.addEventListener("popstate", again);
    return () => window.removeEventListener("popstate", again);
  }, [syncAddress]);

  const openAnalyse = () => {
    router.push(`${CALLS_PATH}?view=analyse`);
  };
  const showTab = (next: Tab) => {
    setTab(next);
  };

  if (view === "analyse")
    return (
      <AnalyseScreen
        onBack={() =>
          window.history.length > 1 ? router.back() : router.replace(CALLS_PATH)
        }
      />
    );
  if (view === "calls" || phoneFilter)
    return (
      <YourCalls
        query={view === "calls" ? (params.get("q") ?? "") : ""}
        filter={phoneFilter}
        identity={identity}
      />
    );

  const save = async (row: ReportRow) => {
    const next = !row.saved;
    markSaved(row.id, next);
    try {
      const saved = await saveReport(row.id, next);
      if (saved !== next) markSaved(row.id, saved);
    } catch {
      markSaved(row.id, row.saved);
      notify({
        id: `report-save-${row.id}`,
        tone: "error",
        title: next ? "The report wasn't saved" : "The report is still saved",
        message: "Check your connection and try again.",
      });
    }
  };
  const open = () =>
    rememberReturn(`${window.location.pathname}${window.location.search}`);

  const needs = load.rows.filter((row) => row.needsReview).length;
  const ready = load.rows.filter((row) => row.ready).length;
  const tabRows = rowsForTab(newestFirst(load.rows), tab);
  const shown = visibleReports(tabRows, filters);
  const count = activeFilterCount(filters);
  const range = completeRange(filters.from, filters.to);
  const narrowed = count > 0 || Boolean(filters.query.trim());
  const clearAll = () => setFilters(() => NO_FILTERS);
  // Exactly one green button: the hero's. Review when calls wait, else Analyse.

  return (
    <div className={styles.page} ref={top} data-reports-v4="" data-tab={tab}>
      {/* The bar names the page; this is its heading for screen readers. */}
      <h1 className={styles.srOnly}>{CALLS_PAGE_NAME}</h1>
      <RecordingHealthCard />
      <RecordingLine />
      {load.status === "loading" ? null : (
        <ReadyStrip rows={load.rows} dates={dates} onOpen={open} />
      )}
      <CallsHero
        load={load}
        needs={needs}
        ready={ready}
        onReview={() => showTab(tab === "review" ? "all" : "review")}
      />
      {/* No All / Needs review / Reports ready switch (owner, 15 Dec 2026:
          "needs review should never be the main feature"): All is the list;
          the hero's small link narrows it to calls that need a look, shown
          here as one chip that clears it. */}
      {tab === "review" || tab === "ready" ? (
        <div className={styles.viewChip}>
          <button
            type="button"
            onClick={() => showTab("all")}
            data-view-chip={tab}
            aria-label={`Showing ${tab === "review" ? "calls that need a look" : "reports ready"}. Show all calls`}
          >
            {tab === "review" ? "Need a look" : "Reports ready"}
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      ) : null}
      <div className={styles.panel} id={`reports-panel-${tab}`}>
        <ListSwitch
          value={tab === "reports" ? "reports" : "calls"}
          calls={load.rows.length}
          reports={ready}
          onChange={(next) => showTab(next === "reports" ? "reports" : "all")}
        />
        <div className={styles.tools}>
          <label className={styles.search}>
            <Search size={18} aria-hidden="true" />
            <input
              type="search"
              placeholder="Search by lead name"
              aria-label="Search calls"
              value={filters.query}
              enterKeyHint="search"
              onChange={(event) => {
                const query = event.target.value;
                setFilters((current) => ({ ...current, query }));
              }}
            />
          </label>
          <button
            type="button"
            className={styles.filters}
            data-active={count ? "" : undefined}
            aria-label={
              count
                ? `Filters, ${count} active ${count === 1 ? "filter" : "filters"}`
                : "Filters"
            }
            onClick={() => setSheetOpen(true)}
          >
            {/* The count takes the icon's place, so the button keeps its
                width and the search box stays whole at large text. */}
            {count ? (
              <span className={styles.filterCount} aria-hidden="true">
                {count}
              </span>
            ) : (
              <SlidersHorizontal size={18} aria-hidden="true" />
            )}
            <span className={styles.filtersWord}>Filters</span>
          </button>
        </div>
        {count ? (
          <div className={styles.chips} aria-label="Applied filters">
            {filters.leadType ? (
              <span className={styles.chip}>
                {leadTypeLabel(filters.leadType)}
                <button
                  type="button"
                  aria-label="Remove lead type filter"
                  onClick={() =>
                    setFilters((current) => ({ ...current, leadType: null }))
                  }
                >
                  <X size={16} aria-hidden="true" />
                </button>
              </span>
            ) : null}
            {range ? (
              <span className={styles.chip}>
                {rangeWords(range.from, range.to)}
                <button
                  type="button"
                  aria-label="Remove date filter"
                  onClick={() =>
                    setFilters((current) => ({
                      ...current,
                      from: null,
                      to: null,
                    }))
                  }
                >
                  <X size={16} aria-hidden="true" />
                </button>
              </span>
            ) : null}
          </div>
        ) : null}
        {narrowed && load.status === "ready" ? (
          <p className={styles.resultRow} aria-live="polite">
            <span data-report-count="">
              {countLine(shown.length, tabRows.length, filters)}
            </span>
          </p>
        ) : null}
        {tab === "reports" && shown.length > 0 ? (
          <ReportsList
            key={`${filters.query}:${filters.leadType}:${filters.from}:${filters.to}`}
            rows={shown}
            dates={dates}
            onOpen={open}
          />
        ) : (
          <CallList
            key={`${tab}:${filters.query}:${filters.leadType}:${filters.from}:${filters.to}`}
            load={load}
            rows={shown}
            dates={dates}
            retry={retry}
            empty={
              load.rows.length === 0 ? (
                <div className={styles.firstTime} data-first-time="">
                  <p>No calls yet. Analyse a call and its report shows here.</p>
                </div>
              ) : narrowed ? (
                <div className={styles.empty} data-no-match="">
                  <span className={styles.emptyIcon} aria-hidden="true">
                    <Search size={20} />
                  </span>
                  <h3>No matching calls</h3>
                  <p>
                    Try a different name, lead type or date. Your calls have not
                    been removed.
                  </p>
                  <button
                    type="button"
                    className={styles.secondary}
                    onClick={clearAll}
                  >
                    Clear filters &amp; search
                  </button>
                </div>
              ) : (
                <div className={styles.firstTime} data-first-time="">
                  <p>
                    {tab === "review"
                      ? "Nothing to review. Every call has its report or is on its way."
                      : "No reports ready yet. They show here when they are done."}
                  </p>
                </div>
              )
            }
            onOpen={open}
            onSave={save}
          />
        )}
        {load.status === "error" && load.rows.length > 0 ? (
          <p className={styles.stale} role="status">
            <span>
              Some calls couldn&apos;t load.{" "}
              {load.problem === "offline"
                ? "You're offline; these are from your last visit."
                : load.problem === "signed-out"
                  ? "You're signed out."
                  : "Try again in a minute."}
            </span>
            <ProblemAction
              problem={load.problem}
              retry={retry}
              className={styles.staleAction}
            />
          </p>
        ) : null}
        {load.status === "ready" && !load.complete ? (
          <p className={styles.more} role="status">
            Loading older calls…
          </p>
        ) : null}
        <MoreLinks
          analyse={false}
          organisation={organisation}
          onAnalyse={openAnalyse}
        />
      </div>
      <FilterSheet
        open={sheetOpen}
        applied={filters}
        rows={load.rows}
        today={dates.today}
        onClose={() => setSheetOpen(false)}
        onApply={(next) => {
          setFilters((current) => ({ ...current, ...next }));
          setSheetOpen(false);
        }}
      />
    </div>
  );
}

/** The one hero: calls waiting on you, else the reports ready. */
function CallsHero({
  load,
  needs,
  ready,
  onReview,
}: {
  load: Load;
  needs: number;
  ready: number;
  onReview: () => void;
}) {
  // Analyse a call happens right here: the button opens the file picker and
  // the chosen recording goes straight to New analysis, no screen between
  // (owner, live bench, 15 Dec 2026: "people have to tap twice for nothing").
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  if (load.status === "loading") return <GhostHero />;
  const total = load.rows.length;
  const review = needs > 0;
  // One number and one button (owner, 15 Dec 2026: "too much text", "generic
  // line design and dots"): the count with its few words under it, calls
  // still being analysed as one live tag, and the next step on the right.
  // A call that needs a look is rare and never the headline (owner, 15 Dec
  // 2026): the card always leads with the reports ready; a waiting call is a
  // small link under them.
  const count = ready;
  // "209 reports": no "ready" (owner, live bench, 15 Dec 2026).
  const words = total ? (ready === 1 ? "report" : "reports") : null;
  const week = lastSevenDays(load.rows);
  const weekTotal = week.reduce((sum, day) => sum + day.count, 0);
  return (
    <section
      className={styles.hero}
      aria-labelledby="calls-hero-title"
      data-calls-hero={review ? "review" : "ready"}
      data-look="count"
    >
      <div className={styles.heroHead}>
        <h2 id="calls-hero-title" className={styles.heroTitle}>
          {words ? (
            <>
              <b className={styles.heroCount}>{count}</b>{" "}
              <span className={styles.heroWords}>{words}</span>
            </>
          ) : (
            <span className={styles.heroWords}>No reports yet</span>
          )}
        </h2>
        {review ? (
          <button
            type="button"
            className={styles.heroNeeds}
            onClick={onReview}
            data-needs-link=""
          >
            {needs} {needs === 1 ? "needs" : "need"} a look
            <ChevronRight size={14} aria-hidden="true" />
          </button>
        ) : null}
      </div>
      {/* This week's count as one glass chip, no bars (owner, 15 Dec 2026:
          "the bars graphic is low effort"). */}
      {total ? (
        <span className={styles.heroWeekChip}>
          <TrendingUp size={14} aria-hidden="true" />
          <b>+{weekTotal}</b> this week
        </span>
      ) : null}
      <button
        type="button"
        className={`${styles.primary} ${styles.heroButton} ${styles.heroCta}`}
        onClick={() => input.current?.click()}
        data-sx-feature="calls_analyse_choose"
      >
        <Plus size={18} aria-hidden="true" />
        Analyse a call
      </button>
      <input
        ref={input}
        type="file"
        accept={RECORDING_ACCEPT}
        hidden
        data-recording-input=""
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (!file) return;
          handOverRecording(file);
          router.push(NEW_ANALYSIS_PATH);
        }}
      />
      <div className={styles.heroRing}>
        <FormatRing compact />
      </div>
    </section>
  );
}

/** Calls on each of the last seven days, oldest first, today last: the
 * Calls card's small bars (owner, 15 Dec 2026: "better graphics"). */
function lastSevenDays(
  rows: readonly ReportRow[],
): { key: string; count: number }[] {
  const days: { key: string; count: number }[] = [];
  const now = new Date();
  for (let back = 6; back >= 0; back -= 1) {
    const date = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() - back,
    );
    const key = [
      date.getFullYear(),
      String(date.getMonth() + 1).padStart(2, "0"),
      String(date.getDate()).padStart(2, "0"),
    ].join("-");
    days.push({ key, count: 0 });
  }
  const at = new Map(days.map((day) => [day.key, day]));
  for (const row of rows) {
    const day = at.get(row.day);
    if (day) day.count += 1;
  }
  return days;
}

/** "Today", "Yesterday", "13 Nov": the day groups, newest first. */
export function dayGroups(
  rows: readonly ReportRow[],
  dates: DisplayDates,
): { label: string; rows: ReportRow[] }[] {
  const groups: { label: string; rows: ReportRow[] }[] = [];
  for (const row of rows) {
    const label = callDate(row.createdAt, undefined, dates);
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.rows.push(row);
    else groups.push({ label, rows: [row] });
  }
  return groups;
}

function CallList({
  load,
  rows,
  dates,
  retry,
  empty,
  onOpen,
  onSave,
}: {
  load: Load;
  rows: readonly ReportRow[];
  dates: DisplayDates;
  retry: () => void;
  empty: ReactNode;
  onOpen: () => void;
  onSave: (row: ReportRow) => void;
}) {
  const [limit, setLimit] = useState(PAGE_ROWS);
  if (load.status === "loading") return <GhostRows />;
  if (load.status === "error" && load.rows.length === 0)
    return (
      <div className={styles.empty} role="alert">
        <h3>Your calls didn&apos;t load</h3>
        <p>{PROBLEM_WORDS[load.problem ?? "server"]}</p>
        <ProblemAction
          problem={load.problem}
          retry={retry}
          className={styles.secondary}
        />
      </div>
    );
  if (rows.length === 0) return <>{empty}</>;
  // A day's bars and "N calls · M min" count all of that day's calls, not
  // only the ones on the current page: the shown groups are a prefix of the
  // full list's groups, so the same index is the same day.
  const days = dayGroups(rows, dates);
  const groups = dayGroups(rows.slice(0, limit), dates);
  return (
    <div className={styles.groups}>
      {groups.map((group, index) => (
        <section
          key={`${group.label}-${index}`}
          className={styles.group}
          aria-labelledby={`calls-day-${index}`}
        >
          <div className={styles.dayHeadRow}>
            <h2 id={`calls-day-${index}`} className={styles.dayHead}>
              {group.label}
            </h2>
            <DayStrip rows={days[index]?.rows ?? group.rows} />
          </div>
          <ol className={`${styles.rowsCard} ${styles.list}`}>
            {group.rows.map((row) => (
              <li key={row.id}>
                <CallRow
                  row={row}
                  dates={dates}
                  onOpen={onOpen}
                  onSave={onSave}
                />
              </li>
            ))}
          </ol>
        </section>
      ))}
      {rows.length > limit ? (
        <button
          type="button"
          className={styles.secondary}
          onClick={() => setLimit((value) => value + PAGE_ROWS)}
        >
          {moreWords(rows.length - limit)}
        </button>
      ) : load.complete ? (
        <CallsEnd rows={rows} />
      ) : null}
    </div>
  );
}

/**
 * Calls | Reports on a phone (owner, live bench, 16 Dec 2026): Calls is the
 * day-by-day log of every call; Reports lists only the calls with a report,
 * grouped by what happens next. The same switch as Leads' Inbound | Cold.
 */
function ListSwitch({
  value,
  calls,
  reports,
  onChange,
}: {
  value: "calls" | "reports";
  calls: number;
  reports: number;
  onChange: (next: "calls" | "reports") => void;
}) {
  const options = [
    { key: "calls", label: "Calls", count: calls, Icon: Phone },
    { key: "reports", label: "Reports", count: reports, Icon: FileText },
  ] as const;
  return (
    <div className={`${sideStyles.wrap} ${styles.listSwitch}`}>
      <div
        role="radiogroup"
        aria-label="Show"
        className={sideStyles.selector}
        data-tone="home"
        data-value={value === "calls" ? "inbound" : "cold"}
        data-sx-feature="calls_list_switch"
      >
        {options.map(({ key, label, count, Icon }) => {
          const chosen = key === value;
          return (
            <button
              key={key}
              type="button"
              role="radio"
              aria-checked={chosen}
              tabIndex={chosen ? 0 : -1}
              data-side="inbound"
              data-sx-value={key}
              className={sideStyles.option}
              onClick={() => {
                if (!chosen) onChange(key);
              }}
              onKeyDown={(event) => {
                if (
                  !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(
                    event.key,
                  )
                )
                  return;
                event.preventDefault();
                onChange(value === "calls" ? "reports" : "calls");
              }}
            >
              <span className={sideStyles.icon} aria-hidden="true">
                <Icon size={16} strokeWidth={2.5} />
              </span>
              {label}
              <span className={styles.switchCount}>{count}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** What happens after a call, as its Report says: the Reports groups. */
/**
 * What happens after a call, as far as the Report may say it: the Reports
 * groups. Won and Lost are never here: only a person records them, and the
 * list carries no recorded outcome per call, so an AI "closed" or "no sale"
 * lands in Other reports (as callOutcome in report-story-model.ts; Codex
 * review on #837, 17 Dec 2026). "future_date" is a decision put off, not a
 * meeting, so it is Decision later.
 */
export type NextStep = "follow_up" | "later" | "not_fit" | "unclear" | "other";

const NEXT_STEPS: readonly {
  key: NextStep;
  label: string;
  tone: string;
  Icon: LucideIcon;
}[] = [
  {
    key: "follow_up",
    label: "Follow up",
    tone: "action",
    Icon: PhoneForwarded,
  },
  { key: "later", label: "Decision later", tone: "calls", Icon: CalendarClock },
  { key: "not_fit", label: "Not a fit", tone: "muted", Icon: Ban },
  {
    key: "unclear",
    label: "No clear next step",
    tone: "muted",
    Icon: CircleHelp,
  },
  { key: "other", label: "Other reports", tone: "muted", Icon: FileText },
];

/** The analysis' own outcome kinds, with callOutcome's meaning of each. */
const OUTCOME_STEP: Record<string, NextStep> = {
  follow_up: "follow_up",
  future_date: "later",
  disqualified: "not_fit",
  unclear: "unclear",
};

/**
 * A report's group: the analysis' outcome when the list sends one it may
 * use, else the verdict the Report leads its assessment with ("Follow-up
 * Set: …"); anything else, Won and Lost included, is Other reports.
 */
export function nextStepOf(
  row: Pick<ReportRow, "outcome" | "summary">,
): NextStep {
  const known = row.outcome ? OUTCOME_STEP[row.outcome] : undefined;
  if (known) return known;
  return verdictStep(row.summary) ?? "other";
}

/** The verdict word the Report leads its assessment with, if any. */
function verdictHead(summary: string | null): string | null {
  const at = (summary ?? "").indexOf(":");
  if (at <= 0) return null;
  return (summary ?? "").slice(0, at).trim().toLowerCase();
}

/** A verdict's group; a meeting booked is a follow-up, Won/Lost none. */
function verdictStep(summary: string | null): NextStep | null {
  const head = verdictHead(summary);
  if (!head) return null;
  if (/^(follow[- ]?up|meeting)/.test(head)) return "follow_up";
  if (/^(deferred|decision (later|pending))/.test(head)) return "later";
  if (/^(disqualified|not a fit)/.test(head)) return "not_fit";
  if (/^no clear next step/.test(head)) return "unclear";
  return null;
}

/** Any verdict word, Won and Lost included: the card never shows it. */
const VERDICT =
  /^(follow[- ]?up|meeting|deferred|decision (later|pending)|disqualified|not a fit|no clear next step|won|closed|sale made|deal closed|lost|no sale)/;

/**
 * The assessment without its leading verdict ("Lost: buyer declines…" reads
 * "Buyer declines…"); any other text before a colon is kept, as written.
 */
export function verdictLine(summary: string | null): string | null {
  if (!summary) return null;
  const head = verdictHead(summary);
  if (!head || !VERDICT.test(head)) return summary;
  const rest = summary.slice(summary.indexOf(":") + 1).trim();
  return rest ? rest[0].toLocaleUpperCase() + rest.slice(1) : null;
}

const GROUP_FIRST = 3;

/**
 * Reports, grouped by what happens next: Follow up first (what needs the
 * seller), then Meetings booked, Won, Lost, Not a fit. Each report: the lead,
 * when, what the buyer decided, the one thing to do better next time, and
 * how many points went well or were missed. Three per group, then Show all.
 */
function ReportsList({
  rows,
  dates,
  onOpen,
}: {
  rows: readonly ReportRow[];
  dates: DisplayDates;
  onOpen: () => void;
}) {
  const [open, setOpen] = useState<ReadonlySet<NextStep>>(() => new Set());
  const groups = NEXT_STEPS.map((step) => ({
    ...step,
    rows: rows.filter((row) => nextStepOf(row) === step.key),
  })).filter((group) => group.rows.length > 0);
  return (
    <div className={styles.groups} data-reports-list="">
      {groups.map((group) => {
        const all = open.has(group.key);
        const shown = all ? group.rows : group.rows.slice(0, GROUP_FIRST);
        const Icon = group.Icon;
        return (
          <section
            key={group.key}
            className={styles.group}
            aria-labelledby={`reports-step-${group.key}`}
            data-step={group.key}
          >
            <div className={styles.stepHead} data-tone={group.tone}>
              <span className={styles.stepIcon} aria-hidden="true">
                <Icon size={16} strokeWidth={2.4} />
              </span>
              <h2 id={`reports-step-${group.key}`}>{group.label}</h2>
              <span className={styles.stepCount}>{group.rows.length}</span>
            </div>
            <ol className={`${styles.rowsCard} ${styles.list}`}>
              {shown.map((row) => (
                <li key={row.id}>
                  <ReportCard row={row} dates={dates} onOpen={onOpen} />
                </li>
              ))}
            </ol>
            {group.rows.length > GROUP_FIRST && !all ? (
              <button
                type="button"
                className={styles.stepMore}
                onClick={() =>
                  setOpen((current) => new Set(current).add(group.key))
                }
              >
                Show all {group.rows.length}
              </button>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}

function ReportCard({
  row,
  dates,
  onOpen,
}: {
  row: ReportRow;
  dates: DisplayDates;
  onOpen: () => void;
}) {
  const name = row.prospect ?? row.topic;
  const letters = initials(row.prospect);
  const verdict = verdictLine(row.summary);
  const strong = row.strengths ?? null;
  const missed = row.missed ?? null;
  return (
    <Link
      href={callPath(row.id)}
      className={styles.reportCard}
      onClick={onOpen}
      data-report-item={row.id}
    >
      <span
        className={styles.avatar}
        data-tone={letters ? avatarTone(name) : "muted"}
        aria-hidden="true"
      >
        {letters ?? <Phone size={16} />}
      </span>
      <span className={styles.reportMain}>
        <span className={styles.reportTop}>
          <b className={styles.reportName}>
            <SlideText>{name}</SlideText>
          </b>
          <span className={styles.reportWhen}>
            {callDate(row.createdAt, undefined, dates)}
          </span>
        </span>
        {verdict ? (
          <span className={styles.reportVerdict}>{verdict}</span>
        ) : null}
        {row.nextFocus || strong !== null || missed !== null ? (
          <span className={styles.reportFoot}>
            {row.nextFocus ? (
              <span className={styles.reportFocus}>
                <Lightbulb size={14} aria-hidden="true" />
                <span>
                  <span className={styles.srOnly}>Next time: </span>
                  {row.nextFocus}
                </span>
              </span>
            ) : null}
            {strong !== null || missed !== null ? (
              <span className={styles.reportPoints}>
                <span
                  className={styles.pointsBar}
                  aria-hidden="true"
                  style={
                    {
                      "--good": strong ?? 0,
                      "--miss": missed ?? 0,
                    } as CSSProperties
                  }
                />
                {strong ?? 0} good · {missed ?? 0} missed
              </span>
            ) : null}
          </span>
        ) : null}
      </span>
    </Link>
  );
}

/** "Show 20 more calls", "Show 1 more call": how many the button adds. */
export function moreWords(left: number): string {
  const next = Math.min(PAGE_ROWS, left);
  return `Show ${next} more ${next === 1 ? "call" : "calls"}`;
}

/**
 * The end of the calls (owner, live bench, 16 Dec 2026: a warm end, as on
 * Leads): a handset with its last sound waves, "That's every call" and how
 * many calls and how long in all. Only once every call has loaded and is on
 * screen; never on an empty list.
 */
function CallsEnd({ rows }: { rows: readonly ReportRow[] }) {
  const total = rows.reduce((sum, row) => sum + row.durationSeconds, 0);
  return (
    <div className={styles.callsEnd} data-calls-end="">
      <svg
        className={styles.endPhone}
        viewBox="0 0 64 64"
        width="56"
        height="56"
        aria-hidden="true"
      >
        <path
          className={styles.endHandset}
          d="M22 12c2 0 4 6 4 9s-4 4-4 6c2 6 6 10 12 12 2 0 3-4 6-4s9 2 9 4l-1 7c-1 3-4 4-7 3-13-3-22-12-25-25-1-3 0-6 3-7l3-1Z"
        />
        <path className={styles.endWave} d="M40 12a12 12 0 0 1 12 12" />
        <path className={styles.endWave} d="M40 4a20 20 0 0 1 20 20" />
      </svg>
      <p className={styles.endTitle}>That&apos;s every call</p>
      <p className={styles.endLine}>
        {rows.length} {rows.length === 1 ? "call" : "calls"} ·{" "}
        {talkWords(total)} in all
      </p>
    </div>
  );
}

/** "22 min", "1 h 15 min": a day's talk time. */
export function talkWords(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return durationWords(seconds);
  const rest = minutes % 60;
  return rest
    ? `${Math.floor(minutes / 60)} h ${rest} min`
    : `${Math.floor(minutes / 60)} h`;
}

/**
 * The right of a day's heading on a phone (owner, live bench, 16 Dec 2026:
 * the "Yesterday" line gets a graphic and a little motion): that day's calls
 * as small bars, oldest to newest, each as tall as the call was long, the
 * longest in full Calls blue; then how many calls and how long in all. The
 * bars rise once, the first time the day scrolls into view.
 */
function DayStrip({ rows }: { rows: readonly ReportRow[] }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const strip = ref.current;
    if (!strip || typeof IntersectionObserver === "undefined") {
      if (strip) strip.dataset.seen = "";
      return;
    }
    const watch = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        strip.dataset.seen = "";
        watch.disconnect();
      },
      { threshold: 0.6 },
    );
    watch.observe(strip);
    return () => watch.disconnect();
  }, []);
  const total = rows.reduce((sum, row) => sum + row.durationSeconds, 0);
  const shown = rows.slice(0, 8).reverse();
  const longest = Math.max(1, ...shown.map((row) => row.durationSeconds));
  const top = shown.findIndex((row) => row.durationSeconds === longest);
  return (
    <span ref={ref} className={styles.dayStrip}>
      {shown.length > 1 ? (
        <span className={styles.dayBars} aria-hidden="true">
          {shown.map((row, index) => (
            <i
              key={row.id}
              data-top={index === top || undefined}
              style={
                {
                  "--bar": Math.max(
                    0.22,
                    Math.sqrt(row.durationSeconds / longest),
                  ).toFixed(2),
                  "--i": index,
                } as CSSProperties
              }
            />
          ))}
        </span>
      ) : null}
      <span className={styles.dayWords}>
        {rows.length} {rows.length === 1 ? "call" : "calls"} ·{" "}
        {talkWords(total)}
      </span>
    </span>
  );
}

/**
 * How the Report says the call ended, in one word (sx-redesign 21 Nov 2026).
 * Never Won or Lost: only a person records those, and this is the analysis'
 * own kind, so an AI "closed" or "no sale" shows no chip (AGENTS.md; Codex
 * review on #837, 17 Dec 2026). "future_date" is a decision put off, not a
 * meeting booked.
 */
export const OUTCOME_WORD: Record<string, { word: string; tone: string }> = {
  follow_up: { word: "Follow-up", tone: "action" },
  future_date: { word: "Decision later", tone: "calls" },
  disqualified: { word: "Not a fit", tone: "muted" },
};

/**
 * The report's state, short: Open report, Ready in ~2 min, Short call (from
 * the list's report state, after-call spec 11 Dec 2026); else, as before,
 * Report ready, Analysing, Needs review, … `label`: the words a screen reader
 * hears when the chip's own are shorter.
 */
export function statusWord(row: ReportRow): {
  word: string;
  tone: string;
  label?: string;
} {
  const chip = readyChip(row.report);
  if (chip)
    return {
      word: chip.word,
      tone: chip.tone === "open" ? "open" : "muted",
      ...(chip.label !== chip.word ? { label: chip.label } : {}),
    };
  if (row.ready) return { word: "Report ready", tone: "good" };
  if (row.active) return { word: "Analysing", tone: "calls" };
  if (row.needsReview) return { word: "Needs review", tone: "action" };
  return { word: row.status.split(" · ")[0], tone: "muted" };
}

/** "4 min 12 s", "56 s": the call's own length. */
export function lengthWords(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  if (whole < 60) return `${Math.max(1, whole)} s`;
  const minutes = Math.floor(whole / 60);
  const rest = whole % 60;
  return rest ? `${minutes} min ${rest} s` : `${minutes} min`;
}

/** "10:40 am" in the reader's zone. */
export function clockWords(
  row: Pick<ReportRow, "createdAt">,
  dates: Pick<DisplayDates, "locale" | "timeZone">,
): string {
  const at = new Date(row.createdAt);
  if (Number.isNaN(at.getTime())) return "";
  return new Intl.DateTimeFormat(dates.locale, {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
    timeZone: dates.timeZone,
  })
    .format(at)
    .replace(
      /\s?([ap])\.?\s?m\.?$/i,
      (_, half: string) => ` ${half.toLowerCase()}m`,
    );
}

/** Text that keeps one line on a phone: when it is longer than its room it
 * slides to its end and back on a loop (owner, 15 Dec 2026), so a long name
 * never breaks onto a second line. Where it wraps (wider screens, reduced
 * motion) nothing overflows and it stays still. */
function SlideText({ children }: { children: ReactNode }) {
  const outer = useRef<HTMLSpanElement>(null);
  const inner = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const box = outer.current;
    const text = inner.current;
    if (!box || !text || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const over = Math.ceil(text.scrollWidth - box.clientWidth);
      if (over > 2) {
        box.dataset.sliding = "";
        box.style.setProperty("--slide-by", `${-over - 4}px`);
        box.style.setProperty(
          "--slide-time",
          `${Math.min(9, 3 + over / 18).toFixed(1)}s`,
        );
      } else {
        delete box.dataset.sliding;
      }
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(box);
    return () => watch.disconnect();
  }, [children]);
  return (
    <span ref={outer} className={styles.slide}>
      <span ref={inner}>{children}</span>
    </span>
  );
}

/** "Priya" for Priya Deshmukh: the first word of a name. */
export function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] || name;
}

/** "AS" for Ashwini Salunkhe; null when no lead names the call. */
export function initials(name: string | null): string | null {
  const words = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  const letters =
    words.length > 1 ? [words[0], words[words.length - 1]] : words;
  return letters
    .map((word) => Array.from(word)[0] ?? "")
    .join("")
    .toLocaleUpperCase();
}

const AVATAR_TONES = ["good", "info", "action", "calls", "problem"] as const;

function avatarTone(name: string): string {
  let sum = 0;
  for (const char of name) sum = (sum + (char.codePointAt(0) ?? 0)) % 9973;
  return AVATAR_TONES[sum % AVATAR_TONES.length];
}

function CallRow({
  row,
  dates,
  onOpen,
  onSave,
}: {
  row: ReportRow;
  dates: DisplayDates;
  onOpen: () => void;
  onSave: (row: ReportRow) => void;
}) {
  const name = row.prospect ?? row.topic;
  const letters = initials(row.prospect);
  const outcome = row.outcome ? OUTCOME_WORD[row.outcome] : undefined;
  const status = statusWord(row);
  const reading = row.report?.state === "reading";
  const heading = row.prospect ? `${row.prospect} · ${row.topic}` : row.topic;
  const [menu, setMenu] = useState(false);
  const [copied, setCopied] = useState(false);
  const href = callPath(row.id);
  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(
        new URL(href, window.location.origin).toString(),
      );
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  const share =
    typeof navigator !== "undefined" && typeof navigator.share === "function"
      ? () => {
          void navigator
            .share({
              title: heading,
              url: new URL(href, window.location.origin).toString(),
            })
            .catch(() => undefined);
          setMenu(false);
        }
      : null;
  return (
    <article
      className={styles.row}
      data-report-card={row.id}
      data-source={row.source}
      data-saved={row.saved ? "" : undefined}
    >
      <span
        className={styles.avatar}
        data-tone={letters ? avatarTone(name) : "muted"}
        aria-hidden="true"
      >
        {letters ?? <Phone size={18} />}
      </span>
      <span className={styles.rowMain}>
        <h3 className={styles.rowName}>
          <Link
            href={callPath(row.id)}
            className={styles.rowLink}
            aria-label={heading}
            onClick={onOpen}
          >
            <SlideText>{name}</SlideText>
          </Link>
        </h3>
        <span className={styles.rowMeta}>
          <span className={styles.metaLength}>
            {lengthWords(row.durationSeconds)} ·{" "}
          </span>
          <span className={styles.metaClock}>{clockWords(row, dates)}</span>
          {row.owner ? (
            <span className={styles.metaOwner}> · {row.owner}</span>
          ) : null}
        </span>
      </span>
      <span className={styles.rowChips}>
        {row.owner ? (
          <span className={styles.chipOwner} title={row.owner}>
            <i
              className={styles.ownerFace}
              data-tone={avatarTone(row.owner)}
              aria-hidden="true"
            >
              {initials(row.owner)}
            </i>
            {/* The seller's first name; the face's two letters tell two
                Priyas apart (owner, live bench, 16 Dec 2026: a column of
                sliding full names was busy). */}
            <SlideText>
              <span aria-hidden="true">{firstName(row.owner)}</span>
            </SlideText>
            <span className={styles.srOnly}>{row.owner}</span>
          </span>
        ) : null}
        {outcome ? (
          <span className={styles.word} data-tone={outcome.tone}>
            {outcome.word}
          </span>
        ) : null}
        <span
          className={styles.word}
          data-tone={status.tone}
          data-report-status=""
          data-ready={row.report?.state}
          style={
            status.tone === "open"
              ? OPEN_CHIP
              : reading
                ? { gap: 4 }
                : undefined
          }
        >
          {status.tone === "open" ? (
            <FileText size={14} aria-hidden="true" />
          ) : reading ? (
            <CircleDashed size={14} aria-hidden="true" />
          ) : null}
          {status.label ? (
            <>
              <span aria-hidden="true">{status.word}</span>
              <span className={styles.srOnly}>{status.label}</span>
            </>
          ) : (
            <span data-chip-word="">{status.word}</span>
          )}
        </span>
      </span>
      <button
        type="button"
        className={styles.save}
        aria-pressed={row.saved}
        aria-label={
          row.saved ? `${SAVED_LABEL}: ${heading}` : `Save report: ${heading}`
        }
        title={row.saved ? SAVED_LABEL : "Save report"}
        onClick={() => onSave(row)}
      >
        <Bookmark size={18} aria-hidden="true" />
      </button>
      {/* How long the call was, as a small dial (phone): the arc fills as
          the minutes run towards an hour (owner, live bench, 15 Dec 2026). */}
      <CallLengthDial seconds={row.durationSeconds} />
      {/* A phone: one button for the call's options (owner, 15 Dec 2026: "no
          report icon and Save, one icon with the options in it"). */}
      <button
        type="button"
        className={styles.rowMore}
        aria-label={`Options for ${heading}`}
        aria-haspopup="dialog"
        aria-expanded={menu}
        onClick={() => {
          setCopied(false);
          setMenu(true);
        }}
      >
        <Ellipsis size={20} aria-hidden="true" />
      </button>
      {menu ? (
        <Sheet open title={name} onClose={() => setMenu(false)}>
          <div className={styles.rowMenu}>
            <Link href={href} onClick={onOpen}>
              <FileText size={20} aria-hidden="true" />
              Open report
            </Link>
            <button
              type="button"
              aria-pressed={row.saved}
              onClick={() => {
                onSave(row);
                setMenu(false);
              }}
            >
              <Bookmark size={20} aria-hidden="true" />
              {row.saved ? "Remove from saved" : "Save report"}
            </button>
            <button type="button" onClick={() => void copyLink()}>
              <Link2 size={20} aria-hidden="true" />
              {copied ? "Link copied" : "Copy link"}
            </button>
            {share ? (
              <button type="button" onClick={share}>
                <Share2 size={20} aria-hidden="true" />
                Share report
              </button>
            ) : null}
          </div>
        </Sheet>
      ) : null}
      <ChevronRight className={styles.chevron} size={18} aria-hidden="true" />
    </article>
  );
}

/**
 * How much of a call's length dial is drawn (owner, live bench, 16 Dec 2026:
 * on a 60-minute clock a normal 3 to 5 minute call was a sliver that read as
 * a spinner). Half an hour or more fills the ring; shorter calls grow on a
 * square-root curve, so 3 min is about a third and 10 min more than half.
 */
export function dialShare(seconds: number): number {
  return Math.min(1, Math.sqrt(Math.max(0, seconds) / 1800));
}

/** A call's length as a 44 px dial: minutes inside (hours from an hour on),
 *  the arc drawn by dialShare. */
function CallLengthDial({ seconds }: { seconds: number }) {
  const minutes = Math.max(0, Math.round(seconds / 60));
  const share = dialShare(seconds);
  const words = minutes >= 60 ? `${Math.floor(minutes / 60)}h` : `${minutes}m`;
  const ring = 2 * Math.PI * 17;
  return (
    <span className={styles.lengthDial} aria-hidden="true">
      <svg viewBox="0 0 44 44" width="44" height="44">
        <circle cx="22" cy="22" r="17" className={styles.dialTrack} />
        <circle
          cx="22"
          cy="22"
          r="17"
          className={styles.dialArc}
          strokeDasharray={ring}
          style={
            {
              "--dial-off": `${ring * (1 - Math.max(share, 0.04))}`,
            } as CSSProperties
          }
        />
      </svg>
      <b>{words}</b>
    </span>
  );
}

/** "Open report" on a row: the app's green fill on the row's own chip. */
const OPEN_CHIP = { ...OPEN_FILL, gap: 4 } as const;

/** A row as the strip reads it. */
function stripCallOf(row: ReportRow) {
  return {
    id: row.id,
    name: row.prospect,
    createdAt: row.createdAt,
    createdMs: row.createdMs,
    durationSeconds: row.durationSeconds,
    owner: row.owner,
    report: row.report ?? null,
  };
}

/**
 * The one calm line at the top of Calls (after-call spec S5/S6): your newest
 * call's report being made, "Sunil Patil's report · Ready in about 2 min"
 * with a thin bar; then "Sunil Patil's report is ready" and Open, one tap to
 * the report. Nothing to accept and no pop-up; it shows only while there is
 * such a call, in the same tile as the list's links.
 */
function ReadyStrip({
  rows,
  dates,
  onOpen,
}: {
  rows: readonly ReportRow[];
  dates: DisplayDates;
  onOpen: () => void;
}) {
  // The strip's clock: when the list came, or later when a ready line's 10
  // minutes run out (the timer below), never read while drawing.
  const [later, setLater] = useState(0);
  // Opened: drawn again without its line (a tap that stays, as a new tab).
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  const now = Math.max(lastNoted(), later);
  const strip = pickStrip(newestFirst(rows).map(stripCallOf), now);
  const until = strip?.kind === "ready" ? readyUntil(strip.call) : null;
  useEffect(() => {
    if (until === null) return;
    const timer = window.setTimeout(
      () => setLater(Date.now()),
      Math.max(1000, until - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [until]);
  if (!strip) return null;
  const { call } = strip;
  const name = stripName(call);
  if (strip.kind === "reading") {
    const words = readyInWords(call.report?.etaSeconds ?? null);
    return (
      <div className={styles.links} data-ready-strip="reading">
        <div
          className={styles.callLog}
          role="status"
          style={{ gridTemplateColumns: "40px minmax(0, 1fr)", cursor: "auto" }}
        >
          <span className={styles.linkIcon} aria-hidden="true">
            <FileText size={20} />
          </span>
          <span>
            <b>{name}</b>
            <small>{words}</small>
            <span style={{ paddingTop: 6 }}>
              <Meter value={stripShare(call, now)} max={1} />
            </span>
          </span>
        </div>
      </div>
    );
  }
  return (
    <div className={styles.links} data-ready-strip="ready">
      <Link
        href={callPath(call.report?.id ?? call.id)}
        className={styles.callLog}
        style={{ gridTemplateColumns: "40px minmax(0, 1fr) auto" }}
        data-sx-action="report_open"
        onClick={() => {
          openedStrip(call.id);
          redraw();
          onOpen();
        }}
      >
        <span
          className={styles.linkIcon}
          aria-hidden="true"
          style={{
            background: "var(--sx-tone-good-soft)",
            color: "var(--sx-tone-good)",
          }}
        >
          <FileText size={20} />
        </span>
        <span>
          <b>{name} is ready</b>
          <small>
            {lengthWords(call.durationSeconds)} call · {clockWords(call, dates)}
          </small>
        </span>
        <span
          className={styles.word}
          aria-hidden="true"
          style={{ ...OPEN_FILL, display: "inline-flex" }}
        >
          Open
        </span>
      </Link>
    </div>
  );
}

/** Under the list: Analyse a call (when the hero reviews), the phone's calls, old calls. */
function MoreLinks({
  analyse,
  organisation,
  onAnalyse,
}: {
  analyse: boolean;
  organisation: boolean;
  onAnalyse: () => void;
}) {
  return (
    <>
      {analyse || organisation ? (
        <div className={styles.links}>
          {analyse ? (
            <button
              type="button"
              className={styles.callLog}
              onClick={onAnalyse}
              data-analyse-link=""
            >
              <span className={styles.linkIcon} aria-hidden="true">
                <Plus size={20} />
              </span>
              <span>
                <b>Analyse a call</b>
                <small>Upload a recording and get its report</small>
              </span>
              <ChevronRight size={18} aria-hidden="true" />
            </button>
          ) : null}
          {organisation ? (
            <Link
              href={`${CALLS_PATH}?view=calls`}
              className={styles.callLog}
              data-your-calls=""
            >
              <span className={styles.linkIcon} aria-hidden="true">
                <Phone size={20} />
              </span>
              <span>
                <b>Your phone calls</b>
                <small>Calls and recordings on this phone, newest first</small>
              </span>
              <ChevronRight size={18} aria-hidden="true" />
            </Link>
          ) : null}
        </div>
      ) : null}
      {/* Find my old calls: the phone app only; nothing shows elsewhere. */}
      <OldCallsCard />
    </>
  );
}

/** "13 Nov · 6:40 PM", with the year when it isn't this year (section 16 B). */
export function cardWhen(
  row: Pick<ReportRow, "createdAt">,
  dates: { locale: string; timeZone: string; today: string },
): string {
  const at = new Date(row.createdAt);
  if (Number.isNaN(at.getTime())) return "";
  const year = new Intl.DateTimeFormat("en-GB", {
    year: "numeric",
    timeZone: dates.timeZone,
  }).format(at);
  const day = new Intl.DateTimeFormat(dates.locale, {
    day: "numeric",
    month: "short",
    year: year === dates.today.slice(0, 4) ? undefined : "numeric",
    timeZone: dates.timeZone,
  }).format(at);
  const time = new Intl.DateTimeFormat(dates.locale, {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
    timeZone: dates.timeZone,
  })
    .format(at)
    .replace(
      /\s?([ap])\.?\s?m\.?$/i,
      (_, half: string) => ` ${half.toUpperCase()}M`,
    );
  return `${day} · ${time}`;
}

/** "21 min", "45 sec" (section 16 F). */
export function durationWords(seconds: number): string {
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))} sec`;
  return `${Math.round(seconds / 60)} min`;
}

function AnalyseScreen({ onBack }: { onBack: () => void }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  return (
    <div className={styles.page} data-reports-analyse="">
      {/* No visible title or line (owner, 15 Dec 2026: "remove h1 h2 or
          subtitle"): the upload box says it all; screen readers keep a name. */}
      <h1 className={styles.srOnly}>Analyse a call</h1>
      <div className={styles.upload}>
        {/* Just the back arrow, inside the card's corner (owner, live bench,
            15 Dec 2026); its name stays for screen readers. */}
        <button
          type="button"
          className={`${styles.back} ${styles.backIcon}`}
          onClick={onBack}
          aria-label="Back to Calls"
          title="Back to Calls"
        >
          <ChevronLeft size={22} aria-hidden="true" />
        </button>
        <span className={styles.uploadIcon} aria-hidden="true">
          <FileAudio size={28} />
        </span>
        <button
          type="button"
          className={`${styles.primary} ${styles.uploadButton}`}
          onClick={() => input.current?.click()}
        >
          Choose audio file
        </button>
        <input
          ref={input}
          type="file"
          accept={RECORDING_ACCEPT}
          hidden
          data-recording-input=""
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (!file) return;
            setChosen(file.name);
            handOverRecording(file);
            // New analysis takes this screen's place: its Back is Calls.
            router.replace(NEW_ANALYSIS_PATH);
          }}
        />
        <p className={styles.chosen} aria-live="polite" data-chosen-file="">
          {chosen ? `Selected: ${chosen}` : "No file selected"}
        </p>
      </div>
      {/* Every kind of file it takes, as tiles with their own marks under
          the card (owner, live bench, 15 Dec 2026). */}
      <FormatRing />
    </div>
  );
}

/** The kinds of file it takes as a slowly turning 3D ring (owner, live
 *  bench, 15 Dec 2026): three.js once it has loaded, CSS 3D until then and
 *  where motion is off. */
function FormatRing({ compact = false }: { compact?: boolean }) {
  return (
    <section
      className={styles.formatStage}
      data-compact={compact || undefined}
      aria-label="Files it takes"
    >
      <p className={styles.srOnly}>Takes {RECORDING_FORMATS}</p>
      {/* A slowly turning 3D ring of the file kinds (owner, live bench, 15
              Dec 2026: "a magnificent 3D animation here"), drawn in CSS 3D so
              no new library ships; touching it pauses the turn. */}
      <div
        className={styles.formatRing}
        style={{ "--n": RECORDING_KINDS.length } as CSSProperties}
        aria-hidden="true"
      >
        {RECORDING_KINDS.map((kind, index) => {
          const Mark = FORMAT_MARKS[kind];
          return (
            <span
              key={kind}
              className={styles.formatTile}
              style={{ "--i": index } as CSSProperties}
            >
              <Mark size={20} strokeWidth={1.9} />
              <b>{kind}</b>
            </span>
          );
        })}
      </div>
      <FormatRing3D kinds={RECORDING_KINDS} marks={FORMAT_MARKS} />
    </section>
  );
}

/** The 3D ring (three.js and GSAP), loaded only on Analyse a call and only
 *  in the browser, after the page is drawn; the CSS ring shows until then. */
const FormatRing3D = dynamic(() => import("./format-ring-3d"), {
  ssr: false,
  loading: () => null,
});

/** Each file kind's mark: what it usually is to a seller. */
const FORMAT_MARKS: Record<(typeof RECORDING_KINDS)[number], LucideIcon> = {
  MP3: Music,
  WAV: AudioWaveform,
  M4A: Smartphone,
  AAC: Headphones,
  OGG: Radio,
  OPUS: MessageCircle,
  FLAC: Gem,
  AMR: PhoneCall,
  "3GP": Phone,
  WEBM: Globe,
  AIFF: Disc3,
  CAF: Mic,
  WMA: Monitor,
};

function YourCalls({
  query,
  filter,
  identity,
}: {
  query: string;
  filter: ReturnType<typeof callsFilter>;
  identity: string;
}) {
  return (
    <div className={styles.page} data-reports-calls="">
      <Link href={CALLS_PATH} className={styles.back}>
        <ChevronLeft size={20} aria-hidden="true" />
        Back to Calls
      </Link>
      <RecordingHealthCard />
      <RecordingLine />
      <SectionBoundary name="Your calls" resetKey={identity}>
        <PhoneCalls key={identity} filter={filter} query={query} />
      </SectionBoundary>
    </div>
  );
}

export function ReportsSkeleton() {
  return (
    <div className={styles.page} aria-busy="true" data-reports-loading="">
      <h1 className={styles.srOnly}>{CALLS_PAGE_NAME}</h1>
      <GhostHero />
      <div className={styles.ghostSearch} aria-hidden="true">
        <i />
        <i />
      </div>
      <GhostRows />
    </div>
  );
}

/** Calls while it loads, in the shape of what comes (owner, live bench, 15
 *  Dec 2026: "a proper skeleton, then a reveal like Ask Dipak's"): the card
 *  with its count, chip, button and a row of file tiles; then the calls. One
 *  soft light sweeps across; the real page rises in when it arrives. */
function GhostHero() {
  return (
    <div
      className={styles.ghostHero}
      aria-busy="true"
      aria-label="Loading calls"
    >
      <span className={styles.ghostCount}>
        <i />
        <i />
      </span>
      <i className={styles.ghostChip} />
      <i className={styles.ghostCta} />
      <span className={styles.ghostTiles}>
        {Array.from({ length: 5 }, (_, index) => (
          <i key={index} />
        ))}
      </span>
    </div>
  );
}

function GhostRows() {
  return (
    <div className={styles.ghostRows} aria-hidden="true">
      <i className={styles.ghostDay} />
      <div className={styles.ghostCard}>
        {Array.from({ length: 5 }, (_, index) => (
          <span
            key={index}
            className={styles.ghostRow}
            style={{ "--i": index } as CSSProperties}
          >
            <i data-ghost="face" />
            <i data-ghost="name" />
            <i data-ghost="meta" />
            <i data-ghost="dial" />
            <i data-ghost="more" />
          </span>
        ))}
      </div>
    </div>
  );
}
