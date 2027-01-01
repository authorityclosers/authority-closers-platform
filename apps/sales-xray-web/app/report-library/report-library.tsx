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
 * - A switch: Calls and Reports, each with its number. Search and Filters (lead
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

import { useCompanyApp } from "../company-app";
import { CompanyCalls } from "../calls/company-calls";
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
  Download,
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
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from "react";

import { AcquisitionError } from "../acquisition-client";
import { AcquisitionShell } from "../acquisition-shell";
import {
  CALLS_PATH,
  NEW_ANALYSIS_PATH,
  callPath,
  storyPath,
} from "../analysis-routes";
import { CALL_LIMIT_MINUTES } from "../call-limit";
import { callDate } from "../call-status";
import { OldCallsCard } from "../calls/old-calls/old-calls-card";
import { callsFilter, PhoneCalls } from "../calls/phone-calls";
import { useReadingPoll } from "../calls/ready-poll";
import { OPEN_FILL, readyInWords, soonestReading } from "../calls/ready-state";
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
import { csvRows } from "../csv-export";
import { GhostHero, GhostRows, ReportsSkeleton } from "./reports-skeleton";
import { RecordingLine } from "../capture-setup/recording-check";
import { RecordingHealthCard } from "../capture-guard/recording-health-card";
import { useDisplayDates } from "../display-clock";
import type { DisplayDates } from "../display-dates";
import { notify } from "../notice-center";
import { useKept } from "../shell/kept-data";
import { noLongerTheirs } from "../shell/kept-safe";
import { SignedOutWelcome } from "../shell/signed-out-welcome";
import { stepBack } from "../shell/step-back";
import { useTabAgain } from "../shell/tab-again";
import { OVERLAY_DEPTH_KEY } from "../ui/back-close";
import {
  avatarTone,
  DayStrip,
  durationWords,
  firstName,
  initials,
  SlideText,
  talkWords,
} from "./call-parts";
import { useDesk } from "../ui/desk";
import { Meter } from "../ui/kit";
import { SectionBoundary } from "../ui/section-boundary";
import { VoiceMark } from "../voice-stage/voice-mark";
import { one } from "../ui/one/one";
import { Sheet } from "../ui/sheet";
import { FilterSheet } from "./filter-sheet";
import {
  filtersFromAddress,
  listAddress,
  rememberReturn,
  rowsForTab,
  tabFromAddress,
  type Tab,
} from "./list-address";
import {
  NO_FILTERS,
  SAVED_LABEL,
  activeFilterCount,
  completeRange,
  countLine,
  leadTypeLabel,
  newestFirst,
  rangeWords,
  sellerOf,
  visibleReports,
  type ReportQuery,
  type ReportRow,
} from "./report-filter";
import {
  countsOf,
  dropReports,
  KEPT_REPORTS,
  markSaved,
  readReports,
  saveReport,
  shelveReports,
  shelvedReports,
  watchShelves,
  type KeptReports,
  type ListCounts,
} from "./report-rows";
import styles from "./report-library.module.css";
import sideStyles from "../ui/side-selector.module.css";
import {
  clockWords,
  dayGroups,
  lengthWords,
  OUTCOME_WORD,
  statusWord,
  verdictHead,
  verdictLine,
} from "./call-words";
import { DESK_ROWS, DeskCallRow, SellerPicker, sellersOf } from "./desk-calls";
import deskStyles from "./desk-calls.module.css";
import { useIdentity } from "./use-identity";
import {
  RECORDING_ACCEPT,
  RECORDING_FORMATS,
  RECORDING_KINDS,
  handOverRecording,
} from "./upload-handoff";

/** Rows shown at first, and added by each Show more. */
export const PAGE_ROWS = 20;

export { ReportsSkeleton };
export {
  filtersFromAddress,
  listAddress,
  rememberReturn,
  rowsForTab,
  tabFromAddress,
  type Tab,
} from "./list-address";

export function ReportLibrary({
  read = readReports,
}: { read?: typeof readReports } = {}) {
  const { access, context, identity, organisation } = useIdentity();
  const company = useCompanyApp();
  const params = useSearchParams();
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
      {company && params?.get("view") !== "reports" ? (
        <CompanyCalls week />
      ) : (
        <LibraryBody
          key={identity}
          identity={identity}
          viewerId={context.personId}
          organisation={organisation}
          read={read}
        />
      )}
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
  /** This visit has read the list to its end: who isn't in it has no calls. */
  whole: boolean;
  /** Over the whole list as it was last, until this visit has all of it. */
  counts: ListCounts | null;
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
  server: "Sales XRay couldn't fetch them just now. Try again in a minute.",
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

/** Every report of this identity: the shelf at once (the first time after a
 *  start, what this device keeps), then a fresh read. */
function useReports(
  identity: string,
  viewerId: string,
  read: typeof readReports,
): [Load, () => void] {
  const dates = useDisplayDates();
  const mine = useSyncExternalStore(
    watchShelves,
    () => shelvedReports(identity),
    () => null,
  );
  const last = useKept<KeptReports>(identity, KEPT_REPORTS);
  const [refused, setRefused] = useState(false);
  const shelf = mine ?? (refused ? null : last);
  const [status, setStatus] = useState<Load["status"]>(
    shelf ? "ready" : "loading",
  );
  const [problem, setProblem] = useState<Problem | null>(null);
  const [round, setRound] = useState(0);
  const [whole, setWhole] = useState(false);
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
      setRefused(false);
      if (complete) setWhole(true);
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      if (noLongerTheirs(error)) {
        setRefused(true);
        dropReports(identity);
      }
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
  // Until this visit has the whole list, the counts are the last whole one's.
  const counts =
    shelf?.complete === false &&
    last?.counts &&
    rows.length <= last.counts.calls
      ? last.counts
      : null;
  // While a report is being made the list reads again: at its estimate, then
  // backing off to 2 min, and not while the page is hidden (after-call spec,
  // 11 Dec 2026). A row without the report's state reads as being made while
  // it is analysing. Rows from this device wait for the read on its way.
  const reading = soonestReading(
    (mine?.rows ?? []).map((row) =>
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
      whole,
      counts,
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
  const desk = useDesk();
  const dates = useDisplayDates();
  const company = useCompanyApp();
  const view = company ? "reports" : params.get("view");
  const phoneFilter = company ? null : callsFilter(params);
  const listShown = view !== "analyse" && view !== "calls" && !phoneFilter;
  const [tab, setTab] = useState<Tab>(() => tabFromAddress(params));
  const [filters, setFilters] = useState<ReportQuery>(() =>
    filtersFromAddress(params),
  );
  const [sheetOpen, setSheetOpen] = useState(false);
  const [load, retry] = useReports(identity, viewerId, read);
  // The address names a person with no call here (another workspace's, or one
  // whose calls are gone): every call shows.
  if (
    filters.seller &&
    load.whole &&
    !load.rows.some((row) => sellerOf(row) === filters.seller)
  )
    setFilters({ ...filters, seller: null });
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
    return <AnalyseScreen onBack={() => stepBack(CALLS_PATH, router)} />;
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
    // Drawn from this device, before the first read: it takes the mark too.
    if (!shelvedReports(identity))
      shelveReports(identity, { rows: load.rows, complete: load.complete });
    markSaved(row.id, next);
    try {
      // A list read while it was being saved doesn't know it yet.
      markSaved(row.id, await saveReport(row.id, next));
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
  const open = (id: string) =>
    rememberReturn(`${window.location.pathname}${window.location.search}`, id);

  const { calls, needs, ready } = load.counts ?? countsOf(load.rows);
  const tabRows = rowsForTab(newestFirst(load.rows), tab);
  const shown = visibleReports(tabRows, filters);
  const count = activeFilterCount(filters);
  const range = completeRange(filters.from, filters.to);
  const seller = filters.seller ?? null;
  const narrowed =
    count > 0 || seller !== null || Boolean(filters.query.trim());
  // Whose calls are here: a computer picks one of them beside Filters. The
  // chosen one keeps their name in a view that holds none of their calls.
  const sellers = sellersOf(load.rows, tabRows).filter(
    (item) => item.calls > 0 || item.key === seller,
  );
  const chooseSeller = (next: string | null) =>
    setFilters((current) => ({ ...current, seller: next }));
  const clearAll = () => setFilters(() => NO_FILTERS);
  // Exactly one green button: the hero's. Review when calls wait, else Analyse.

  return (
    <div {...one(styles.page)} ref={top} data-reports-v4="" data-tab={tab}>
      {/* The bar names the page; this is its heading for screen readers. */}
      <h1 className={styles.srOnly}>{CALLS_PAGE_NAME}</h1>
      {/* The reports come first; how this phone records follows them. */}
      {company ? (
        <h2>Reports</h2>
      ) : (
        <CallsHero
          load={load}
          needs={needs}
          ready={ready}
          onReview={() => showTab(tab === "review" ? "all" : "review")}
        />
      )}
      {load.status === "loading" ? null : (
        <ReadyStrip rows={load.rows} dates={dates} onOpen={open} />
      )}
      <RecordingHealthCard />
      <RecordingLine />
      {/* No All / Needs review switch (owner, 15 Dec 2026: "needs review
          should never be the main feature"): All is the list; the hero's
          small link narrows it to calls that need a look, shown here as one
          chip that clears it. Reports is the other side of a phone's switch;
          a computer has no switch, so its list says it with the same chip. */}
      {tab === "review" || (desk && tab === "ready") ? (
        <div className={styles.viewChip}>
          <button
            type="button"
            onClick={() => showTab("all")}
            data-view-chip={tab}
            aria-label={`Showing ${tab === "review" ? "calls that need a look" : "calls with a report"}. Show all calls`}
          >
            {tab === "review" ? "Need a look" : "Reports"}
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      ) : null}
      <div className={styles.panel} id={`reports-panel-${tab}`}>
        <ListSwitch
          value={tab === "ready" ? "reports" : "calls"}
          calls={countWords(load, calls)}
          loading={load.status === "loading" && load.rows.length === 0}
          onChange={(next) => showTab(next === "reports" ? "ready" : "all")}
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
          {desk ? (
            <SellerPicker
              sellers={sellers}
              value={seller}
              onChange={chooseSeller}
            />
          ) : null}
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
          {/* A computer: the calls on screen as a file, the same search,
              filters and dates. */}
          {shown.length ? (
            <button
              type="button"
              className={`${styles.filters} ${styles.export}`}
              data-sx-feature="calls_export"
              onClick={() => exportCalls(shown)}
            >
              <Download size={18} aria-hidden="true" />
              Export
            </button>
          ) : null}
        </div>
        {count || (seller && !desk) ? (
          <div className={styles.chips} aria-label="Applied filters">
            {seller && !desk ? (
              <span className={styles.chip}>
                {sellers.find((item) => item.key === seller)?.name ??
                  "One seller"}
                <button
                  type="button"
                  aria-label="Remove seller filter"
                  onClick={() => chooseSeller(null)}
                >
                  <X size={16} aria-hidden="true" />
                </button>
              </span>
            ) : null}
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
        {tab === "ready" && !desk && shown.length > 0 ? (
          <ReportsList
            key={`${filters.query}:${filters.leadType}:${seller}:${filters.from}:${filters.to}`}
            rows={shown}
            dates={dates}
            onOpen={open}
          />
        ) : (
          <CallList
            key={`${tab}:${filters.query}:${filters.leadType}:${seller}:${filters.from}:${filters.to}`}
            load={load}
            rows={shown}
            dates={dates}
            retry={retry}
            team={sellers.length > 1}
            every={!narrowed && tab === "all"}
            empty={
              load.rows.length === 0 ? (
                <div className={styles.firstTime} data-first-time="">
                  <p>
                    {company
                      ? "Add a recording to a call to see its report here."
                      : "No calls yet. Analyse a call and its report shows here."}
                  </p>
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
        {!company && (
          <MoreLinks
            analyse={false}
            organisation={organisation}
            onAnalyse={openAnalyse}
          />
        )}
      </div>
      <FilterSheet
        open={sheetOpen}
        applied={filters}
        rows={
          seller
            ? load.rows.filter((row) => sellerOf(row) === seller)
            : load.rows
        }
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

/** The calls given, one row each, for a spreadsheet. */
export function callsCsv(rows: readonly ReportRow[], origin: string): string {
  return csvRows([
    ["Lead", "Call", "Date", "Length (min)", "Lead type", "Report", "Link"],
    ...rows.map((row) => [
      row.prospect,
      row.topic,
      row.day,
      (row.durationSeconds / 60).toFixed(1),
      row.source ? leadTypeLabel(row.source) : null,
      row.ready ? "Ready" : row.status,
      `${origin}${callPath(row.id)}`,
    ]),
  ]);
}

function exportCalls(rows: readonly ReportRow[]) {
  const days = rows.map((row) => row.day).sort();
  const url = URL.createObjectURL(
    // The mark at the front lets Excel read Hindi names as they are written.
    new Blob(["\ufeff", callsCsv(rows, window.location.origin)], {
      type: "text/csv;charset=utf-8",
    }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = `calls-${days[0]}-to-${days.at(-1)}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

/** How many, as said on screen: "100+" while older calls are still loading
 *  and the whole list's count isn't known, and nothing until there are calls to
 *  count or when they didn't load. */
export function countWords(
  load: Pick<Load, "status" | "rows" | "complete"> &
    Partial<Pick<Load, "counts">>,
  count: number,
): string | null {
  if (load.status !== "ready" && load.rows.length === 0) return null;
  const words = count.toLocaleString("en-IN");
  return load.status === "ready" && !load.complete && !load.counts
    ? `${words}+`
    : words;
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
  const desk = useDesk();
  const input = useRef<HTMLInputElement>(null);
  // A computer can drop recordings anywhere on the card.
  const [dropping, setDropping] = useState(false);
  const analyse = (files: FileList | null) => {
    if (!files?.length) return;
    handOverRecording(...files);
    router.push(NEW_ANALYSIS_PATH);
  };
  if (load.status === "loading") return <GhostHero />;
  const total = load.rows.length;
  const review = needs > 0;
  // One number and one button (owner, 15 Dec 2026: "too much text", "generic
  // line design and dots"): the count with its few words under it, calls
  // still being analysed as one live tag, and the next step on the right.
  // A call that needs a look is rare and never the headline (owner, 15 Dec
  // 2026): the card always leads with the reports ready; a waiting call is a
  // small link under them.
  const count = countWords(load, ready);
  // "209 reports": no "ready" (owner, live bench, 15 Dec 2026).
  const words = total ? (ready === 1 ? "report" : "reports") : null;
  // A computer opens on the calls: once there are some, the card is one line,
  // and the kinds of file it takes show only to a person with none yet.
  const slim = desk && total > 0;
  // Reports, as the number it stands beside: never the week's calls.
  const week = lastSevenDays(load.rows.filter((row) => row.ready));
  const weekTotal = week.reduce((sum, day) => sum + day.count, 0);
  return (
    <section
      className={styles.hero}
      aria-labelledby="calls-hero-title"
      data-calls-hero={review ? "review" : "ready"}
      data-look="count"
      data-slim={slim ? "" : undefined}
      data-dropping={dropping ? "" : undefined}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        setDropping(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node))
          setDropping(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        setDropping(false);
        analyse(event.dataTransfer.files);
      }}
    >
      <div className={styles.heroHead}>
        <h2 id="calls-hero-title" className={styles.heroTitle}>
          {words ? (
            <>
              <b className={styles.heroCount}>{count}</b>{" "}
              <span className={styles.heroWords}>{words}</span>
            </>
          ) : (
            <span className={styles.heroWords}>
              {/* The calls didn't load: the list says so, never "none". */}
              {count === null ? "Reports" : "No reports yet"}
            </span>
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
      {weekTotal ? (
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
        aria-describedby="calls-hero-limit"
      >
        <Plus size={18} aria-hidden="true" />
        {dropping ? "Drop to analyse" : "Analyse a call"}
      </button>
      <p id="calls-hero-limit" className={styles.heroLimit}>
        Up to {CALL_LIMIT_MINUTES} min a call
      </p>
      <input
        ref={input}
        type="file"
        accept={RECORDING_ACCEPT}
        multiple
        hidden
        data-recording-input=""
        onChange={(event) => analyse(event.target.files)}
      />
      {slim ? null : (
        <div className={styles.heroRing}>
          <FormatRing compact />
        </div>
      )}
    </section>
  );
}

/** How many of these on each of the last seven days, oldest first, today
 * last (owner, 15 Dec 2026: "better graphics"). */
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

function CallList({
  load,
  rows,
  dates,
  retry,
  team,
  every,
  empty,
  onOpen,
  onSave,
}: {
  load: Load;
  rows: readonly ReportRow[];
  dates: DisplayDates;
  retry: () => void;
  /** Several people's calls: a computer's row says whose each is. */
  team: boolean;
  /** Every call is here: no search, filter or view leaves some out. */
  every: boolean;
  empty: ReactNode;
  onOpen: (id: string) => void;
  onSave: (row: ReportRow) => void;
}) {
  const desk = useDesk();
  const step = desk ? DESK_ROWS : PAGE_ROWS;
  const [steps, setSteps] = useState(1);
  const limit = step * steps;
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
          <ol
            className={`${styles.rowsCard} ${styles.list} ${desk ? deskStyles.list : ""}`}
          >
            {group.rows.map((row) => (
              <li key={row.id}>
                {desk ? (
                  <DeskCallRow
                    row={row}
                    dates={dates}
                    team={team}
                    onOpen={onOpen}
                    onSave={onSave}
                  />
                ) : (
                  <CallRow
                    row={row}
                    dates={dates}
                    onOpen={onOpen}
                    onSave={onSave}
                  />
                )}
              </li>
            ))}
          </ol>
        </section>
      ))}
      {rows.length > limit ? (
        <button
          type="button"
          className={styles.secondary}
          onClick={() => setSteps((value) => value + 1)}
        >
          {moreWords(rows.length - limit, step)}
        </button>
      ) : load.complete && every ? (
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
  loading,
  onChange,
}: {
  value: "calls" | "reports";
  /** Null when the calls didn't load: no number rather than a wrong 0. The
   *  reports' own number is the card's above, once on the page. */
  calls: string | null;
  /** The count is on its way: its room is kept. */
  loading: boolean;
  onChange: (next: "calls" | "reports") => void;
}) {
  const options = [
    { key: "calls", label: "Calls", count: calls, Icon: Phone },
    { key: "reports", label: "Reports", count: null, Icon: FileText },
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
              {count !== null ? (
                <span className={styles.switchCount}>{count}</span>
              ) : loading && key === "calls" ? (
                <i className={styles.switchWait} aria-hidden="true" />
              ) : null}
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
  onOpen: (id: string) => void;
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
  onOpen: (id: string) => void;
}) {
  const name = row.prospect ?? row.topic;
  const letters = initials(row.prospect);
  const verdict = verdictLine(row.summary);
  const strong = row.strengths ?? null;
  const missed = row.missed ?? null;
  return (
    <Link
      href={storyPath(row.id)}
      className={styles.reportCard}
      onClick={() => onOpen(row.id)}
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
export function moreWords(left: number, step = PAGE_ROWS): string {
  const next = Math.min(step, left);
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

export {
  clockWords,
  dayGroups,
  lengthWords,
  OUTCOME_WORD,
  statusWord,
  verdictLine,
} from "./call-words";
export {
  dialShare,
  durationWords,
  firstName,
  initials,
  talkWords,
} from "./call-parts";

function CallRow({
  row,
  dates,
  onOpen,
  onSave,
}: {
  row: ReportRow;
  dates: DisplayDates;
  onOpen: (id: string) => void;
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
            href={storyPath(row.id)}
            className={styles.rowLink}
            aria-label={heading}
            onClick={() => onOpen(row.id)}
          >
            <SlideText>{name}</SlideText>
          </Link>
        </h3>
        <span
          className={styles.rowMeta}
          data-owned={row.owner ? "" : undefined}
        >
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
            <VoiceMark className={styles.beingMade} />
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
      {/* How long the call was, in words on a phone (25 Dec 2026): a ring
          round them had no whole to be a part of. */}
      <span className={styles.rowLength} aria-hidden="true">
        {durationWords(row.durationSeconds)}
      </span>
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
            <Link href={href} onClick={() => onOpen(row.id)}>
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
  onOpen: (id: string) => void;
}) {
  // The strip's clock: when the list came, or later when a ready line's 10
  // minutes run out (the timer below), never read while drawing.
  const [later, setLater] = useState(0);
  // Opened: drawn again without its line (a tap that stays, as a new tab).
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  const now = Math.max(lastNoted(), later);
  // No list has come in this visit: nothing is new.
  const strip = now ? pickStrip(newestFirst(rows).map(stripCallOf), now) : null;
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
        href={storyPath(call.report?.id ?? call.id)}
        className={styles.callLog}
        style={{ gridTemplateColumns: "40px minmax(0, 1fr) auto" }}
        data-sx-action="report_open"
        onClick={() => {
          openedStrip(call.id);
          redraw();
          onOpen(call.report?.id ?? call.id);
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
  const desk = useDesk();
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
                {desk ? <small>This week’s calls, newest first</small> : null}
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

function AnalyseScreen({ onBack }: { onBack: () => void }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  return (
    <div {...one(styles.page)} data-reports-analyse="">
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
          multiple
          hidden
          data-recording-input=""
          onChange={(event) => {
            const files = [...(event.target.files ?? [])];
            if (!files.length) return;
            setChosen(
              files.length === 1 ? files[0].name : `${files.length} files`,
            );
            handOverRecording(...files);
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
  // A number's calls, and a computer's list: the bar has their name and Back.
  const desk = useDesk();
  const day = !desk && Boolean(filter);
  return (
    <div {...one(styles.page)} data-reports-calls={day ? "day" : ""}>
      {day || desk ? null : (
        <Link href={CALLS_PATH} className={styles.back}>
          <ChevronLeft size={20} aria-hidden="true" />
          Back to Calls
        </Link>
      )}
      <RecordingHealthCard />
      <RecordingLine />
      <SectionBoundary name="Your calls" resetKey={identity}>
        <PhoneCalls key={identity} filter={filter} query={query} />
      </SectionBoundary>
    </div>
  );
}
