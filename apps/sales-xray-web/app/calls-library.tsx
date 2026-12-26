"use client";

import { appOrigin } from "./app-origin";
import { CALLS_PATH } from "./analysis-routes";
import { callHref, storyHref } from "./acquisition-client";
import {
  callDate,
  callTone,
  submissionState,
  type CallTone,
} from "./call-status";
import {
  AlertCircle,
  ArrowRight,
  ArrowUpDown,
  AudioLines,
  ChevronRight,
  ArrowDown,
  Download,
  Eye,
  FolderOpen,
  LoaderCircle,
  RefreshCw,
  Search,
  UserRound,
  Users,
  X,
} from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { useChipsOwnRow } from "./calls-chip-row";

import { AcquisitionShell } from "./acquisition-shell";
import { useUploadSession, useUploadSnapshot } from "./hooks/upload-session";
import {
  acquisition,
  parseSubmissionLibraryPage,
  rememberSubmission,
  CALL_LEAD_STAGE_WORDS,
  type LibrarySubmission,
  type SubmissionLibraryPage,
} from "./acquisition-client";
import { seededLibraryPage } from "./calls-seed";
import { displayName } from "./display-name";
import { leadLink } from "./leads/leads-client";
import {
  cachedCallsPage,
  readCallsList,
  rememberCallsPage,
} from "./calls-cache";
import { useServerSeedAllowed } from "./initial-session";
import type { ServerRead } from "./server-reads";
import { useRowKeys } from "./ui/row-keys";
import { SectionBoundary } from "./ui/section-boundary";
import { useWorkspaceAccess } from "./workspace-access";
import { formatClock } from "./lightbox/time";
import { newCallHref } from "./new-call-navigation";
import { callTitle, unnamedCallName, type CallLabel } from "./call-label";
import { useDisplayDates } from "./display-clock";
import { dayKey, daysBetween, type DisplayDates } from "./display-dates";
import {
  CALL_LABEL_EVENT,
  readCallLabel,
  renameCall,
  type CallLabelChange,
} from "./call-label-client";
import { analyseAllHost, noHostChanges } from "./analyse-all";
import { AnalyseAllControl } from "./analyse-all-control";
import analyseAllStyles from "./analyse-all.module.css";
import { ownsCall, requestWorkspace } from "./call-ownership";
import { CallLabelEditor, RenameCallButton } from "./call-label-editor";
import styles from "./calls-library.module.css";
import { CallsBodySkeleton } from "./calls-skeleton";
import { Picker } from "./ui/picker";

// The skeletons live in a small module so loading screens load them alone.
export { CallsBodySkeleton, CallsSkeleton } from "./calls-skeleton";
import { CallsDrawer } from "./calls-drawer";
import { useCallInsights, type CallInsight } from "./calls-insights";
import { insightFromSummary, needsOwnRead } from "./call-summary";
import { useRowsInView } from "./rows-in-view";
import { CALLS_PAGE_NAME } from "./calls-page-name";
import { csvRows } from "./csv-export";
import { Panel } from "./ui/kit";
import { RecentCallsList, RecentCallsSkeleton } from "./dashboard/recent-calls";
import { callsFilter, PhoneCalls } from "./calls/phone-calls";
import { RecordingHealthCard } from "./capture-guard/recording-health-card";
import { RecordingLine } from "./capture-setup/recording-check";

const libraryError =
  "Saved calls could not be loaded. Try again; your completed work remains private.";
const duplicateError =
  "The saved calls list could not be verified. Try again before opening a call.";
const libraryReadTimeoutMs = 12_000;
const processingRefreshIntervalMs = 15_000;

/*
 * The library's duration_seconds is the length the server measured from the
 * decoded audio at upload (MeasuredSource: sample count, never the browser's
 * or the container's claim), rounded up to the second. Organisation counts the
 * same number as "minutes recorded".
 */
function hasRecordedLength(submission: LibrarySubmission) {
  return (
    Number.isFinite(submission.durationSeconds) &&
    submission.durationSeconds > 0
  );
}

function formatDuration(durationSeconds: number) {
  return formatClock(durationSeconds * 1000);
}

export { callTone, submissionState };
export type { CallTone };

function formatCreatedDate(createdAt: string, dates: DisplayDates) {
  return new Intl.DateTimeFormat(dates.locale, {
    dateStyle: "medium",
    timeZone: dates.timeZone,
  }).format(new Date(createdAt));
}

function formatCreatedTime(createdAt: string, dates: DisplayDates) {
  return new Intl.DateTimeFormat(dates.locale, {
    timeStyle: "short",
    timeZone: dates.timeZone,
  }).format(new Date(createdAt));
}

/** Days from a call's day to today (0 today), in the display's zone. */
function daysAgo(createdAt: string, dates: DisplayDates) {
  const day = dayKey(createdAt, dates.timeZone);
  return day === null ? null : daysBetween(day, dates.today);
}

// "reports" is the server's order: calls whose analysis started (a Report,
// in progress or paused) first, then calls never analysed, each newest first.
type CallSort = "reports" | "newest" | "oldest" | "longest";

const SORTS: { id: CallSort; label: string }[] = [
  { id: "reports", label: "Reports first" },
  { id: "newest", label: "Newest first" },
  { id: "oldest", label: "Oldest first" },
  { id: "longest", label: "Longest first" },
];

function sortCalls(rows: LibrarySubmission[], sort: CallSort) {
  if (sort === "reports") return rows;
  const copy = [...rows];
  if (sort === "newest")
    copy.sort(
      (a, b) =>
        new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
    );
  else if (sort === "oldest")
    copy.sort(
      (a, b) =>
        new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
    );
  else
    copy.sort(
      (a, b) =>
        (hasRecordedLength(b) ? b.durationSeconds : 0) -
        (hasRecordedLength(a) ? a.durationSeconds : 0),
    );
  return copy;
}

function dayGroup(createdAt: string, dates: DisplayDates) {
  const days = daysAgo(createdAt, dates);
  if (days === null) return "Earlier";
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return "This week";
  if (days < 31) return "This month";
  return "Earlier";
}

function hoursLabel(totalMs: number) {
  const minutes = Math.round(totalMs / 60_000);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return `${hours} h ${minutes % 60} min`;
}

function exportCsv(rows: string[][], filename: string) {
  const blob = new Blob([csvRows(rows)], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function excerpt(text: string | null, max = 96) {
  if (!text) return null;
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/**
 * The list's view lives in the address (status, rep, sort, q), so a reload or
 * a shared link opens the same view. Unknown values read as the default.
 */
const STATUS_PARAM: Partial<Record<CallTone, string>> = {
  active: "processing",
  ready: "completed",
  attention: "attention",
  idle: "not_analysed",
};

export function readCallsView(search: string) {
  const params = new URLSearchParams(search);
  const status = params.get("status");
  const sort = params.get("sort");
  return {
    filter: ((Object.keys(STATUS_PARAM) as CallTone[]).find(
      (tone) => STATUS_PARAM[tone] === status,
    ) ?? "all") as "all" | CallTone,
    rep: params.get("rep") ?? "",
    sort: (SORTS.some((option) => option.id === sort)
      ? sort
      : "reports") as CallSort,
  };
}

/** The address for a view; other parameters (an open call) are kept. */
export function callsViewSearch(
  search: string,
  view: { filter: "all" | CallTone; rep: string; sort: CallSort; q: string },
) {
  const params = new URLSearchParams(search);
  const put = (key: string, value: string) =>
    value ? params.set(key, value) : params.delete(key);
  put("status", view.filter === "all" ? "" : (STATUS_PARAM[view.filter] ?? ""));
  put("rep", view.rep);
  put("sort", view.sort === "reports" ? "" : view.sort);
  put("q", view.q);
  const next = params.toString();
  return next ? `?${next}` : "";
}

const FILTERS: { id: "all" | CallTone; label: string }[] = [
  { id: "all", label: "All" },
  { id: "ready", label: "Report ready" },
  { id: "active", label: "In progress" },
  { id: "attention", label: "Needs attention" },
  { id: "idle", label: "Not analysed yet" },
];

/** The Calls page reads calls with Reports before never-analysed ones. */
const LIST_PATH =
  "/submissions?include_owners=true&order=reports_first&include_summary=true&include_leads=true";

/**
 * A teammate on a phone row's one quiet line: "Swamini F.", "You", "Rahul E.
 * (2)". The wide screen's column keeps the whole name.
 */
function shortRep(rep: string) {
  const match = /^(.*?)( \(\d+\))?$/.exec(rep);
  const [first, ...rest] = (match?.[1] ?? rep).trim().split(/\s+/);
  const last = rest.at(-1);
  return `${last ? `${first} ${last[0]}.` : first}${match?.[2] ?? ""}`;
}

/**
 * A phone row's length in words, so it never reads like the clock time beside
 * it (Liquid Glass, 22 Oct 2026): "40 s", "21 min", "1 h 5 min".
 */
function lengthWords(ms: number) {
  if (ms < 60_000) return `${Math.max(1, Math.round(ms / 1000))} s`;
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)} h${rest ? ` ${rest} min` : ""}`;
}

/** A saved call whose analysis never started (the server orders these last). */
function notAnalysed(submission: LibrarySubmission) {
  return (
    !submission.hasReport &&
    (submission.state === "ready" || submission.state === "awaiting_upload")
  );
}

function openLabel(submission: LibrarySubmission) {
  const tone = callTone(submission);
  return tone === "ready"
    ? "Open report"
    : tone === "active"
      ? "View progress"
      : "Open call";
}

/** The phone meta line's short status; the full wording is in the drawer. */
function shortState(submission: LibrarySubmission) {
  const tone = callTone(submission);
  if (tone === "ready") return "Ready";
  if (tone === "active")
    return submission.state === "queued" ? "Queued" : "Analysing";
  if (tone === "attention")
    return submission.state === "held" ? "Paused" : "Needs attention";
  return submissionState(submission);
}

function isProcessing(submission: LibrarySubmission) {
  return (
    !submission.hasReport &&
    ["queued", "processing", "running", "active"].includes(submission.state)
  );
}

export function CallsLibrary({
  variant = "standalone",
  studioHref = "/",
  preview = false,
  insights = false,
  initial = null,
}: {
  variant?: "standalone" | "embedded";
  studioHref?: "/" | "/sales-xray";
  /** Compact account-backed home preview; hidden until saved rows exist. */
  preview?: boolean;
  /** Calls workspace: per-call insights, preview drawer, stats, bulk export. */
  insights?: boolean;
  /** The list's first page as the server read it (dev), or null. */
  initial?: ServerRead;
}) {
  const access = useWorkspaceAccess();
  const identityKey =
    access?.authenticated === true
      ? access.context
        ? JSON.stringify([
            access.context.personId,
            access.context.sessionId,
            access.context.tenantId,
          ])
        : "authenticated-context-pending"
      : `authentication:${String(access?.authenticated ?? "unknown")}`;
  // The server read the list for one identity (person, session, workspace)
  // as this document loaded: only that identity, mounting now, starts from
  // it, and only while it stays (never a later one).
  const seedAllowed = useServerSeedAllowed(
    access?.context ? identityKey : null,
  );
  const [firstIdentity] = useState(identityKey);
  const [seed] = useState(() =>
    preview || !seedAllowed ? null : seededLibraryPage(initial),
  );
  return (
    <CallsLibraryContent
      key={identityKey}
      identityKey={identityKey}
      seed={identityKey === firstIdentity ? seed : null}
      variant={variant}
      studioHref={studioHref}
      preview={preview}
      insights={insights}
    />
  );
}

function CallsLibraryContent({
  variant = "standalone",
  studioHref = "/",
  preview = false,
  insights = false,
  identityKey,
  seed,
}: {
  variant?: "standalone" | "embedded";
  studioHref?: "/" | "/sales-xray";
  /** Compact account-backed home preview; hidden until saved rows exist. */
  preview?: boolean;
  insights?: boolean;
  identityKey: string;
  /** The first page the server read for this identity: no first read here. */
  seed: SubmissionLibraryPage | null;
}) {
  const embedded = variant === "embedded";
  const access = useWorkspaceAccess();
  const uploadStore = useUploadSession();
  const uploadSnapshot = useUploadSnapshot();
  const router = useRouter();
  const searchParams = useSearchParams();

  const selectedId = searchParams.get("id") || searchParams.get("call");

  // Warm up the two pages the user is most likely to navigate to from here.
  useEffect(() => {
    router.prefetch("/");
    router.prefetch("/dashboard");
  }, [router]);

  // The last list this identity read (calls-cache.ts): the page paints
  // from it at once and reads again quietly (design system v2). Not under
  // test, where every case starts from nothing.
  const [cached] = useState(() =>
    seed || preview || process.env.NODE_ENV === "test"
      ? null
      : cachedCallsPage(identityKey),
  );
  // A list read before with no calls in it paints nothing: this read may bring
  // calls, and "No calls yet" must never show while they are on their way.
  const first = seed ?? (cached?.submissions.length ? cached : null);
  const [submissions, setSubmissions] = useState<LibrarySubmission[]>(
    first?.submissions ?? [],
  );
  const submissionsRef = useRef<LibrarySubmission[]>(first?.submissions ?? []);

  const [nextCursor, setNextCursor] = useState<string | null>(
    first?.nextCursor ?? null,
  );
  const [loading, setLoading] = useState(
    !first && access?.authenticated === true,
  );
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  // In a workspace Calls starts with "Your calls" (the phone's): what follows
  // waits for its answer, so the list filling in pushes nothing down (robot
  // f543ab73, 1 Nov 2026: 0.20 to 0.26 at 360 and 390 px on a slow network).
  // A read that never answers holds it back no longer than the list's own.
  const [phoneSettled, setPhoneSettled] = useState(false);
  const settlePhone = useCallback(() => setPhoneSettled(true), []);
  useEffect(() => {
    const timer = window.setTimeout(settlePhone, libraryReadTimeoutMs);
    return () => window.clearTimeout(timer);
  }, [settlePhone]);
  // Only the call being opened says so; the others are just unavailable.
  const [openingId, setOpeningId] = useState<string | null>(null);
  const opening = openingId !== null;
  // The view in the address (status, rep, sort), the same on the server.
  const [addressView] = useState(() => readCallsView(searchParams.toString()));
  const [filter, setFilter] = useState<"all" | CallTone>(addressView.filter);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  // The sidebar search opens Calls with ?q=; a new one replaces the box.
  // The box writes ?q= too: those writes are acknowledged, never re-applied,
  // so the address catching up can't overwrite what is being typed.
  const urlQuery = searchParams.get("q") ?? "";
  const [query, setQuery] = useState(urlQuery);
  const [seenUrlQuery, setSeenUrlQuery] = useState(urlQuery);
  const [boxWrites, setBoxWrites] = useState<string[]>([]);
  // The words a search sent here (never the box's own typing): they put the
  // phone's calls first (reportsFirst, below).
  const [askedQuery, setAskedQuery] = useState(urlQuery);
  if (urlQuery !== seenUrlQuery) {
    setSeenUrlQuery(urlQuery);
    const acknowledged = boxWrites.indexOf(urlQuery);
    if (acknowledged >= 0) setBoxWrites(boxWrites.slice(acknowledged + 1));
    else {
      setQuery(urlQuery);
      setAskedQuery(urlQuery);
    }
  }
  // A rep from the address stays only if the loaded calls include them.
  const [selectedRep, setSelectedRep] = useState(addressView.rep);
  const [sort, setSort] = useState<CallSort>(addressView.sort);
  // Server render and first paint agree (false); the browser then reads its host.
  const analyseAllHere = useSyncExternalStore(
    noHostChanges,
    analyseAllHost,
    () => false,
  );
  useEffect(() => {
    const { pathname, search, hash } = window.location;
    const next = callsViewSearch(search, {
      filter,
      rep: selectedRep,
      sort,
      q: new URLSearchParams(search).get("q") ?? "",
    });
    if (next !== search)
      window.history.replaceState(
        window.history.state,
        "",
        `${pathname}${next}${hash}`,
      );
  }, [filter, selectedRep, sort]);
  // The search box writes ?q= itself (see boxWrites above).
  const changeQuery = (value: string) => {
    setQuery(value);
    setBoxWrites((writes) => [...writes, value].slice(-50));
    const { pathname, search, hash } = window.location;
    const params = new URLSearchParams(search);
    if (value) params.set("q", value);
    else params.delete("q");
    const next = params.toString();
    window.history.replaceState(
      window.history.state,
      "",
      `${pathname}${next ? `?${next}` : ""}${hash}`,
    );
  };
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const [previewId, setPreviewId] = useState<string | null>(null);
  // The preview keeps its call on screen while it slides away.
  const [shownPreviewId, setShownPreviewId] = useState<string | null>(null);
  if (previewId && previewId !== shownPreviewId) setShownPreviewId(previewId);
  // Phones show row checkboxes only in Select mode; desktops always do.
  const [selecting, setSelecting] = useState(false);
  // Keys on a computer (Liquid Glass slice 9, 22 Oct 2026): J/K move through
  // the calls. Enter is the row's own button: it opens the call's Report, as a
  // click does (the release's browser proof presses it; wb-ci 39763038763).
  // Calls carry no lead here, so C and L have nothing to act on.
  const rowsRef = useRef<HTMLDivElement>(null);
  useRowKeys(rowsRef, {}, !preview);
  // Dates in the browser's language and zone; a page drawn on the server
  // starts from the server's (display-clock.tsx), so it keeps its words.
  const dates = useDisplayDates();
  const searchInput = useRef<HTMLInputElement | null>(null);
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const [attempt, setAttempt] = useState(0);
  const seededIds = () =>
    new Set(first?.submissions.map((submission) => submission.id));
  const seenSubmissionIds = useRef(seededIds());
  const firstPageSubmissionIds = useRef(seededIds());
  const loadedCursors = useRef(new Set<string>());
  const activeRequest = useRef<AbortController | null>(null);
  const activeRequestKind = useRef<"initial" | "more" | "refresh" | null>(null);
  const pendingRefresh = useRef<{
    identityKey: string;
    forceReset: boolean;
  } | null>(null);
  const refreshHandler = useRef<
    (identityKey: string, forceReset: boolean) => void
  >(() => {});
  // A saved outcome can outlive this view in the root upload provider. The
  // initial list read covers it; only a new saved ID after mount is a refresh
  // event for this identity.
  const lastSavedUploadId = useRef<string | null>(
    uploadSnapshot.phase === "saved" ? uploadSnapshot.submissionId : null,
  );
  const requestGeneration = useRef(0);
  const mounted = useRef(true);

  // A later authorised read can remove rep visibility. Drop the old scope,
  // including pages that were not part of this read, rather than keeping it.
  function ownersWithdrawn(rows: LibrarySubmission[]) {
    return (
      submissionsRef.current.some((row) => row.owner) &&
      (rows.length === 0 || rows.some((row) => !row.owner))
    );
  }

  function clearRepScope() {
    setSelectedRep("");
    setPicked(new Set());
    setPreviewId(null);
    setRenamingId(null);
  }

  function refreshFirstPage(identityKey: string, forceReset: boolean) {
    if (!mounted.current || access?.authenticated !== true) return;
    if (activeRequest.current) {
      if (activeRequestKind.current === "refresh") {
        if (forceReset)
          pendingRefresh.current = { identityKey, forceReset: true };
        return;
      }
      const queued = pendingRefresh.current;
      pendingRefresh.current = {
        identityKey,
        forceReset: forceReset || queued?.forceReset === true,
      };
      return;
    }

    const controller = new AbortController();
    let timedOut = false;
    const timeout = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, libraryReadTimeoutMs);
    activeRequest.current = controller;
    activeRequestKind.current = "refresh";
    const generation = ++requestGeneration.current;
    setRefreshing(true);
    void acquisition(preview ? "/submissions" : LIST_PATH, {
      signal: controller.signal,
    })
      .then((value) => {
        const page = parseSubmissionLibraryPage(value);
        if (
          controller.signal.aborted ||
          !mounted.current ||
          requestGeneration.current !== generation
        )
          return;

        const current = submissionsRef.current;
        const currentIds = new Set(current.map((submission) => submission.id));
        const refreshedFirstPageIds = new Set(
          page.submissions.map((submission) => submission.id),
        );
        const firstPageMembershipChanged =
          refreshedFirstPageIds.size !== firstPageSubmissionIds.current.size ||
          [...refreshedFirstPageIds].some(
            (id) => !firstPageSubmissionIds.current.has(id),
          );
        const hasNewSubmission = page.submissions.some(
          (submission) => !currentIds.has(submission.id),
        );
        const withdrawn = ownersWithdrawn(page.submissions);
        if (withdrawn) clearRepScope();
        const resetPage =
          withdrawn ||
          forceReset ||
          firstPageMembershipChanged ||
          hasNewSubmission;
        const refreshedById = new Map(
          page.submissions.map((submission) => [submission.id, submission]),
        );
        const nextRows = resetPage
          ? page.submissions
          : current.map(
              (submission) => refreshedById.get(submission.id) ?? submission,
            );
        submissionsRef.current = nextRows;
        setSelectedRep((selected) =>
          nextRows.some((row) => row.owner?.personId === selected)
            ? selected
            : "",
        );
        setSubmissions(nextRows);
        firstPageSubmissionIds.current = refreshedFirstPageIds;
        if (resetPage) {
          seenSubmissionIds.current = new Set(
            page.submissions.map((submission) => submission.id),
          );
          loadedCursors.current = new Set([""]);
          setNextCursor(page.nextCursor);
        }
        setError("");
      })
      .catch(() => {
        if (
          (!controller.signal.aborted || timedOut) &&
          mounted.current &&
          requestGeneration.current === generation &&
          access?.authenticated === true
        )
          setError(libraryError);
      })
      .finally(() => {
        window.clearTimeout(timeout);
        if (activeRequest.current === controller) {
          activeRequest.current = null;
          activeRequestKind.current = null;
        }
        if (mounted.current && requestGeneration.current === generation)
          setRefreshing(false);
        const queued = pendingRefresh.current;
        if (queued && queued.identityKey === identityKey) {
          pendingRefresh.current = null;
          refreshHandler.current(queued.identityKey, queued.forceReset);
        } else if (queued) {
          pendingRefresh.current = null;
        }
      });
  }

  useEffect(() => {
    refreshHandler.current = refreshFirstPage;
  });

  useEffect(
    () => () => {
      mounted.current = false;
      requestGeneration.current += 1;
      pendingRefresh.current = null;
      activeRequest.current?.abort();
      activeRequest.current = null;
    },
    [],
  );

  useEffect(() => {
    if (access?.authenticated !== true) return;
    // The server already read the first page (a retry reads again).
    if (seed && attempt === 0) {
      mounted.current = true;
      if (!preview) rememberCallsPage(identityKey, seed);
      return;
    }
    const controller = new AbortController();
    let timedOut = false;
    const timeout = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, libraryReadTimeoutMs);
    activeRequest.current = controller;
    activeRequestKind.current = "initial";
    const generation = ++requestGeneration.current;
    mounted.current = true;
    // The full list is read once for this identity, however many ask now.
    void (
      preview
        ? acquisition("/submissions", { signal: controller.signal }).then(
            parseSubmissionLibraryPage,
          )
        : readCallsList(identityKey, controller.signal)
    )
      .then((page) => {
        if (
          controller.signal.aborted ||
          !mounted.current ||
          requestGeneration.current !== generation
        )
          return;
        const resolved = page.submissions.length > 0 ? page.submissions : [];
        if (!preview) rememberCallsPage(identityKey, page);
        submissionsRef.current = resolved;
        firstPageSubmissionIds.current = new Set(
          resolved.map((submission) => submission.id),
        );
        for (const submission of resolved)
          seenSubmissionIds.current.add(submission.id);
        setSubmissions(resolved);
        setNextCursor(page.nextCursor);
      })
      .catch(() => {
        if (
          (!controller.signal.aborted || timedOut) &&
          mounted.current &&
          requestGeneration.current === generation
        ) {
          setError(libraryError);
        }
      })
      .finally(() => {
        window.clearTimeout(timeout);
        if (activeRequest.current === controller) {
          activeRequest.current = null;
          activeRequestKind.current = null;
        }
        if (mounted.current && requestGeneration.current === generation)
          setLoading(false);
        const queued = pendingRefresh.current;
        if (queued && queued.identityKey === identityKey) {
          pendingRefresh.current = null;
          refreshHandler.current(queued.identityKey, queued.forceReset);
        } else if (queued) {
          pendingRefresh.current = null;
        }
      });
    return () => {
      controller.abort();
      if (activeRequest.current === controller) activeRequest.current = null;
      if (activeRequestKind.current === "initial")
        activeRequestKind.current = null;
      if (requestGeneration.current === generation)
        requestGeneration.current += 1;
    };
  }, [access?.authenticated, attempt, identityKey, preview, seed]);

  useEffect(() => {
    if (
      uploadSnapshot.phase !== "saved" ||
      uploadSnapshot.submissionId === lastSavedUploadId.current ||
      access?.authenticated !== true
    )
      return;
    lastSavedUploadId.current = uploadSnapshot.submissionId;
    refreshHandler.current(identityKey, true);
  }, [access?.authenticated, identityKey, uploadSnapshot]);

  // The row read for this identity is the confirmation the root upload status
  // waits for; the store checks the call and the identity that started it.
  useEffect(() => {
    const context = access?.context;
    if (
      !uploadStore ||
      uploadSnapshot.phase !== "saved" ||
      access?.authenticated !== true ||
      !context
    )
      return;
    const savedId = uploadSnapshot.submissionId;
    if (
      submissions.some(
        (submission) => submission.id === savedId && submission.hasReport,
      )
    )
      uploadStore.settleReportReady(savedId, context);
  }, [
    access?.authenticated,
    access?.context,
    submissions,
    uploadSnapshot,
    uploadStore,
  ]);

  useEffect(() => {
    const refreshIfProcessing = () => {
      if (
        document.visibilityState !== "hidden" &&
        submissionsRef.current.some(
          (submission, index) =>
            firstPageSubmissionIds.current.has(submission.id) &&
            (!preview || index < 3) &&
            isProcessing(submission),
        ) &&
        access?.authenticated === true
      )
        refreshHandler.current(identityKey, false);
    };
    window.addEventListener("focus", refreshIfProcessing);
    document.addEventListener("visibilitychange", refreshIfProcessing);
    return () => {
      window.removeEventListener("focus", refreshIfProcessing);
      document.removeEventListener("visibilitychange", refreshIfProcessing);
    };
  }, [access?.authenticated, identityKey, preview]);

  useEffect(() => {
    const hasProcessingRows = submissions.some(
      (submission, index) =>
        firstPageSubmissionIds.current.has(submission.id) &&
        (!preview || index < 3) &&
        isProcessing(submission),
    );
    if (access?.authenticated !== true || !hasProcessingRows) return;
    const interval = window.setInterval(() => {
      if (document.visibilityState !== "hidden")
        refreshHandler.current(identityKey, false);
    }, processingRefreshIntervalMs);
    return () => window.clearInterval(interval);
  }, [access?.authenticated, identityKey, preview, submissions]);

  async function loadMore() {
    const before = nextCursor;
    if (
      !before ||
      loading ||
      refreshing ||
      opening ||
      activeRequest.current !== null ||
      loadedCursors.current.has(before)
    )
      return;
    loadedCursors.current.add(before);
    setLoading(true);
    setError("");
    const controller = new AbortController();
    let timedOut = false;
    const timeout = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, libraryReadTimeoutMs);
    activeRequest.current = controller;
    activeRequestKind.current = "more";
    const generation = ++requestGeneration.current;
    try {
      const page = parseSubmissionLibraryPage(
        await acquisition(
          `${preview ? "/submissions?" : `${LIST_PATH}&`}before=${encodeURIComponent(before)}`,
          {
            signal: controller.signal,
          },
        ),
      );
      if (
        controller.signal.aborted ||
        !mounted.current ||
        requestGeneration.current !== generation
      )
        return;
      if (page.nextCursor === before) throw new Error("library_cursor_loop");
      if (
        page.submissions.some((submission) =>
          seenSubmissionIds.current.has(submission.id),
        )
      )
        throw new Error("library_duplicate_submission");
      const withdrawn = ownersWithdrawn(page.submissions);
      if (withdrawn) {
        clearRepScope();
        seenSubmissionIds.current = new Set();
        firstPageSubmissionIds.current = new Set(
          page.submissions.map((row) => row.id),
        );
        loadedCursors.current = new Set(["", before]);
      }
      const appended = withdrawn
        ? page.submissions
        : [...submissionsRef.current, ...page.submissions];
      submissionsRef.current = appended;
      for (const submission of page.submissions)
        seenSubmissionIds.current.add(submission.id);
      setSubmissions(appended);
      setNextCursor(page.nextCursor);
    } catch (caught) {
      loadedCursors.current.delete(before);
      if (
        (!controller.signal.aborted || timedOut) &&
        mounted.current &&
        requestGeneration.current === generation
      )
        setError(
          caught instanceof Error &&
            (caught.message === "library_duplicate_submission" ||
              caught.message === "library_cursor_loop")
            ? duplicateError
            : libraryError,
        );
    } finally {
      window.clearTimeout(timeout);
      if (activeRequest.current === controller) {
        activeRequest.current = null;
        activeRequestKind.current = null;
      }
      if (mounted.current && requestGeneration.current === generation)
        setLoading(false);
      const queued = pendingRefresh.current;
      if (queued && queued.identityKey === identityKey) {
        pendingRefresh.current = null;
        refreshHandler.current(queued.identityKey, queued.forceReset);
      } else if (queued) {
        pendingRefresh.current = null;
      }
    }
  }

  function retry() {
    if (loading || refreshing) return;
    if (submissionsRef.current.length > 0 && access?.authenticated === true) {
      refreshHandler.current(identityKey, false);
      return;
    }
    requestGeneration.current += 1;
    activeRequest.current?.abort();
    activeRequest.current = null;
    activeRequestKind.current = null;
    pendingRefresh.current = null;
    submissionsRef.current = [];
    firstPageSubmissionIds.current = new Set();
    seenSubmissionIds.current = new Set();
    loadedCursors.current = new Set([""]);
    setSubmissions([]);
    clearRepScope();
    setNextCursor(null);
    setError("");
    setLoading(true);
    setAttempt((value) => value + 1);
  }

  /** Apply a server-confirmed label to its own row only. */
  function applyLabel(id: string, label: CallLabel) {
    const next = submissionsRef.current.map((row) =>
      row.id === id ? { ...row, label } : row,
    );
    submissionsRef.current = next;
    setSubmissions(next);
  }

  // A rename anywhere else (sidebar, report header) shows here at once.
  useEffect(() => {
    const onLabel = (event: Event) => {
      const { submissionId, label } = (event as CustomEvent<CallLabelChange>)
        .detail;
      const row = submissionsRef.current.find(
        (item) => item.id === submissionId,
      );
      if (!row || (row.label && row.label.revision >= label.revision)) return;
      const next = submissionsRef.current.map((item) =>
        item.id === submissionId ? { ...item, label } : item,
      );
      submissionsRef.current = next;
      setSubmissions(next);
    };
    window.addEventListener(CALL_LABEL_EVENT, onLabel);
    return () => window.removeEventListener(CALL_LABEL_EVENT, onLabel);
  }, []);

  // The report's route read ahead, so its outline shows the moment the tap
  // ends (friction report, 25 Oct 2026: no change for a second).
  const warm = (id: string) => {
    try {
      router.prefetch(storyHref(id, studioHref));
    } catch {
      // Not a saved call's id: nothing to read ahead.
    }
  };
  useEffect(() => {
    for (const item of submissions.filter((row) => row.hasReport).slice(0, 3))
      warm(item.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [submissions]);

  function openSubmission(submission: LibrarySubmission) {
    if (opening) return;
    setOpeningId(submission.id);
    rememberSubmission(submission.id);
    router.push(storyHref(submission.id, studioHref));
  }

  // Reading the first page, or still finding out who is signed in: the skeleton
  // holds the page, never a false "No calls yet" that the calls then push down
  // (robot 48381a47 and a9001bc8, 1 Nov 2026: CLS 0.26 at 390 and 1440 px).
  const initialLoading =
    (access?.authenticated === true && loading) || access?.status === "loading";
  const callsHref = CALLS_PATH;
  const counts = submissions.reduce(
    (total, submission) => {
      total[callTone(submission)] += 1;
      return total;
    },
    { ready: 0, active: 0, attention: 0, idle: 0 } as Record<CallTone, number>,
  );
  const needle = query.trim().toLocaleLowerCase();
  const repOptions = [
    ...new Map(
      submissions.flatMap((row) =>
        row.owner ? [[row.owner.personId, row.owner] as const] : [],
      ),
    ).values(),
  ].sort(
    (a, b) =>
      a.name.localeCompare(b.name) || a.personId.localeCompare(b.personId),
  );
  const showReps = !preview && repOptions.length > 0;
  // The chips take their own row when they don't fit beside the controls.
  const chipsOwnRow = useChipsOwnRow(
    toolbarRef,
    `${counts.ready}:${counts.active}:${counts.attention}:${counts.idle}:${showReps}`,
  );
  // A rep from the address or an earlier list filters only while the loaded
  // calls include them; otherwise the list shows everyone's calls.
  const activeRep =
    showReps && repOptions.some((rep) => rep.personId === selectedRep)
      ? selectedRep
      : "";
  const viewerId = access?.context?.personId ?? null;
  const callers = new Set(
    submissions.map((row) => row.owner?.personId ?? viewerId),
  ).size;
  // Number same-name options in UUID order; expose no additional account data.
  const repLabel = (personId: string) => {
    if (personId === viewerId) return "You";
    const owner = repOptions.find((rep) => rep.personId === personId)!;
    // The viewer reads as "You", so only teammates share a numbered name.
    const sameName = repOptions.filter(
      (rep) => rep.name === owner.name && rep.personId !== viewerId,
    );
    return sameName.length > 1
      ? `${owner.name} (${sameName.findIndex((rep) => rep.personId === personId) + 1})`
      : owner.name;
  };
  // An owner or admin sees the team's calls here. When none are theirs, say
  // where their own work lives (the whole list is loaded, so this is certain).
  const currentWorkspace = access?.workspaces?.find(
    (item) => item.tenant_id === access?.context?.tenantId,
  );
  const phoneShown =
    insights &&
    access?.authenticated === true &&
    currentWorkspace?.kind === "organisation";
  // The Reports tab opens on reports: the saved calls, Reports first and
  // newest first, then the phone's own calls a tap away (Flow 2, G1, the
  // Orchestrator 13 Nov 2026: "Report ready" started two screens down, under
  // the dials). Opened from a number on Home, or with a search, the phone's
  // calls stay first: they are what was asked for.
  const reportsFirst = !callsFilter(searchParams) && !askedQuery.trim();
  // The saved calls wait for the phone's only under them (robot f543ab73).
  const phoneWaiting = phoneShown && !phoneSettled && !reportsFirst;
  const personalWorkspace = access?.workspaces?.find(
    (item) => item.kind === "personal" && item.sales_xray_enabled,
  );
  const elsewhere =
    showReps &&
    !nextCursor &&
    currentWorkspace?.kind === "organisation" &&
    personalWorkspace &&
    submissions.length > 0 &&
    !submissions.some((row) => ownsCall(row.owner, viewerId))
      ? { tenant_id: personalWorkspace.tenant_id, name: "Personal" }
      : null;
  const visibleSubmissions = sortCalls(
    submissions.filter(
      (submission) =>
        (filter === "all" || callTone(submission) === filter) &&
        (!activeRep || submission.owner?.personId === activeRep) &&
        (!needle ||
          callTitle(
            submission.label,
            unnamedCallName(submission.createdAt, dates),
          )
            .toLocaleLowerCase()
            .includes(needle)),
    ),
    sort,
  );
  const workspace = insights && !preview;
  // Rows show the Report's facts the list sends (include_summary=true):
  // no per-row reads. The full Report and call record are read for the call
  // opened in the drawer (its moments), and for rows from a server without
  // summaries, only once they come on screen; each once for this identity
  // (calls-cache.ts).
  const { seen: rowsSeen, observeRow } = useRowsInView(workspace);
  const insightIds = visibleSubmissions
    .filter(
      (submission) =>
        // The call in the drawer, when it has a report: one with none has no
        // report or call record to read (robot 4bd92bb9, f02eecc0: two 404s).
        (submission.id === previewId && submission.hasReport) ||
        (needsOwnRead(submission) &&
          (rowsSeen === null || rowsSeen.has(submission.id))),
    )
    .slice(0, 24)
    .map((submission) => submission.id);
  const {
    insightOf,
    statusOf,
    retry: retryInsights,
  } = useCallInsights(
    insightIds,
    workspace && access?.authenticated === true,
    identityKey,
  );
  // A row's insight: its own read when there is one, else the list's
  // summary; and how far its facts are.
  const rowInsight = (submission: LibrarySubmission) =>
    insightOf(submission.id) ??
    (workspace && submission.summary
      ? insightFromSummary(submission.summary)
      : null);
  const rowStatus = (submission: LibrarySubmission) =>
    submission.summary !== undefined && !insightOf(submission.id)
      ? submission.summary
        ? ("ready" as const)
        : ("unavailable" as const)
      : statusOf(submission.id);
  useEffect(() => {
    if (!workspace) return;
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        event.key === "/" &&
        !(target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
      ) {
        event.preventDefault();
        searchInput.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [workspace]);
  // A call with no name of its own is named by its lead (slice 7).
  const titleOf = (submission: LibrarySubmission) =>
    callTitle(
      submission.label,
      submission.lead
        ? displayName(submission.lead.name)
        : unnamedCallName(submission.createdAt, dates),
    );
  // The lead a call belongs to (approved map, slice 7, 22 Oct 2026): where it
  // stands now, and its name unless the call's own name already says it.
  const leadMark = (submission: LibrarySubmission, title: string) => {
    if (!submission.lead) return null;
    const name = displayName(submission.lead.name);
    const stage = CALL_LEAD_STAGE_WORDS[submission.lead.stage];
    const named = !title.toLowerCase().includes(name.toLowerCase());
    return { text: named ? `${name} · ${stage}` : stage, named, name, stage };
  };
  const lengthOf = (
    submission: LibrarySubmission,
    insight: CallInsight | null,
  ) =>
    insight?.durationMs
      ? formatClock(insight.durationMs)
      : hasRecordedLength(submission)
        ? formatDuration(submission.durationSeconds)
        : "—";
  function togglePicked(id: string) {
    setPicked((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  /** The calls ticked, else the calls on screen: the search, the filters and
   *  the dates as they are set. */
  function exportPicked() {
    const rows = picked.size
      ? submissions.filter((submission) => picked.has(submission.id))
      : visibleSubmissions;
    exportCsv(
      [
        [
          "Call",
          "Date",
          "Time",
          "Length",
          "Status",
          "Assessment",
          "Questions",
          "Next steps and commitments",
          "Business details",
          "Link",
        ],
        ...rows.map((submission) => {
          const insight = rowInsight(submission);
          return [
            titleOf(submission),
            formatCreatedDate(submission.createdAt, dates),
            formatCreatedTime(submission.createdAt, dates),
            lengthOf(submission, insight),
            submissionState(submission),
            insight?.assessment ?? "",
            String(insight?.questions ?? ""),
            String(insight?.signals.commitments ?? ""),
            String(insight?.signals.business ?? ""),
            `${appOrigin(window.location.origin)}${callHref(submission.id, studioHref)}`,
          ];
        }),
      ],
      `sales-xray-calls-${new Date().toISOString().slice(0, 10)}.csv`,
    );
  }
  // Bars compare each call's length with the longest loaded call.
  const selectedSubmission = selectedId
    ? submissions.find(
        (s) =>
          s.id === selectedId ||
          (selectedId === "call-1" &&
            (s.id === "call-1" || s.id === "call-001")) ||
          (selectedId === "call-2" &&
            (s.id === "call-2" || s.id === "call-002")) ||
          (selectedId === "call-3" &&
            (s.id === "call-3" || s.id === "call-003")) ||
          (selectedId === "call-4" &&
            (s.id === "call-4" || s.id === "call-004")) ||
          (selectedId === "call-5" &&
            (s.id === "call-5" || s.id === "call-005")) ||
          (selectedId === "call-001" &&
            (s.id === "call-1" || s.id === "call-001")) ||
          (selectedId === "call-002" &&
            (s.id === "call-2" || s.id === "call-002")) ||
          (selectedId === "call-003" &&
            (s.id === "call-3" || s.id === "call-003")) ||
          (selectedId === "call-004" &&
            (s.id === "call-4" || s.id === "call-004")) ||
          (selectedId === "call-005" &&
            (s.id === "call-5" || s.id === "call-005")),
      )
    : null;
  if (preview) {
    // Signed in and still reading: the card's three rows hold their place, so
    // New analysis doesn't grow when they arrive.
    if (access?.authenticated === true && initialLoading)
      return (
        <Panel
          title="Recent calls"
          action={{ href: callsHref, label: "View all calls" }}
          className="calls-library-preview"
        >
          <RecentCallsSkeleton rows={3} />
        </Panel>
      );
    if (access?.authenticated !== true || submissions.length === 0) return null;
    // r17 S6: the Dashboard's recent-calls rows, in the page kit's panel.
    return (
      <Panel
        title="Recent calls"
        action={{ href: callsHref, label: "View all calls" }}
        className="calls-library-preview"
      >
        <RecentCallsList
          calls={submissions.slice(0, 3)}
          onOpen={openSubmission}
        />
        {error ? (
          <div className="calls-library-inline-error" role="alert">
            {error}
          </div>
        ) : null}
      </Panel>
    );
  }

  const grouped = workspace && sort !== "longest";
  /** The length measured from the audio at upload. */
  const lengthCell = (
    submission: LibrarySubmission,
    insight: CallInsight | null,
  ) =>
    insight?.durationMs
      ? {
          text: formatClock(insight.durationMs),
          words: lengthWords(insight.durationMs),
          label: `Measured call duration: ${formatClock(insight.durationMs)}`,
          title: "Measured from the recording",
        }
      : hasRecordedLength(submission)
        ? {
            text: formatDuration(submission.durationSeconds),
            words: lengthWords(submission.durationSeconds * 1000),
            label: `Length: ${formatDuration(submission.durationSeconds)}`,
            title: "Measured from the audio at upload",
          }
        : {
            text: "",
            words: "",
            label: "Length unavailable",
            title: undefined,
          };

  const callRow = (submission: LibrarySubmission) => {
    const tone = callTone(submission);
    const isOpening = openingId === submission.id;
    const isSelected =
      submission.id === selectedId || selectedSubmission?.id === submission.id;
    const insight = workspace ? rowInsight(submission) : null;
    const read =
      workspace && submission.hasReport ? rowStatus(submission) : null;
    const title = titleOf(submission);
    const lead = leadMark(submission, title);
    const label = submission.label;
    const length = lengthCell(submission, insight);
    const rep =
      showReps && submission.owner ? repLabel(submission.owner.personId) : null;
    const day = callDate(submission.createdAt, undefined, dates);
    // Under a Today or Yesterday heading the time says more than the day.
    const when =
      grouped && (day === "Today" || day === "Yesterday")
        ? formatCreatedTime(submission.createdAt, dates)
        : day;
    const fullDate = `${formatCreatedDate(submission.createdAt, dates)}, ${formatCreatedTime(submission.createdAt, dates)}`;
    // Rename needs a server that supplies labels, and only the owner may.
    const mine = ownsCall(submission.owner, viewerId);
    if (renamingId === submission.id && label && mine)
      return (
        <div
          className={`${styles.row} calls-library-row`}
          key={submission.id}
          data-renaming="true"
        >
          <div className={`${styles.rename} calls-library-rename`}>
            <CallLabelEditor
              label={label}
              onSave={(name, revision, signal) =>
                renameCall(submission.id, name, revision, signal)
              }
              onRefresh={(signal) => readCallLabel(submission.id, signal)}
              onConfirmed={(confirmed) => applyLabel(submission.id, confirmed)}
              onClose={() => setRenamingId(null)}
            />
          </div>
        </div>
      );
    return (
      <div
        className={`${styles.row} calls-library-row`}
        key={submission.id}
        ref={workspace ? observeRow : undefined}
        data-call-row={submission.id}
        data-tone={tone}
        data-selected={isSelected ? "true" : undefined}
        data-picked={picked.has(submission.id) ? "true" : undefined}
      >
        <span className={styles.pick}>
          {workspace ? (
            <input
              type="checkbox"
              checked={picked.has(submission.id)}
              onChange={() => togglePicked(submission.id)}
              aria-label={`Select ${title}`}
            />
          ) : null}
        </span>
        <button
          className={`${styles.item} calls-library-item`}
          data-submission-id={submission.id}
          data-row-key={submission.id}
          data-tone={tone}
          type="button"
          disabled={opening}
          aria-busy={isOpening || undefined}
          onPointerDown={() => warm(submission.id)}
          onMouseEnter={() => warm(submission.id)}
          onClick={() => openSubmission(submission)}
        >
          <span className={`${styles.copy} calls-library-copy`}>
            <strong
              data-unnamed={
                label?.displayName || submission.lead ? undefined : "true"
              }
              title={title}
            >
              {title}
            </strong>
            {lead ? (
              <span className={styles.leadLine}>
                <UserRound size={12} aria-hidden="true" />
                <span className={styles.srOnly}>Lead: </span>
                {lead.text}
              </span>
            ) : null}
            {/* Phone: one quiet line carries what the desktop columns show. */}
            <small
              className={styles.meta}
              data-lead={lead ? "" : undefined}
              data-lead-named={lead?.named ? "" : undefined}
            >
              <span className={styles.metaStatus} data-tone={tone}>
                <i aria-hidden="true" />
                {shortState(submission)}
              </span>
              {lead ? (
                <span className={styles.metaLead}>
                  <UserRound size={11} aria-hidden="true" />
                  <span className={styles.srOnly}>Lead: </span>
                  {lead.text}
                </span>
              ) : null}
              <span>{when}</span>
              {length.text ? (
                <span className={styles.metaLength} title={length.label}>
                  {length.words}
                </span>
              ) : null}
              {rep ? (
                <span className={styles.metaRep} title={rep}>
                  {shortRep(rep)}
                </span>
              ) : null}
            </small>
            {/* The summary line shows only with something in it: a row
                never keeps an empty line under its name. */}
            {read && (insight?.callType || insight?.assessment) ? (
              <span className={styles.snippet}>
                {insight.callType ? (
                  <span className={styles.type}>
                    {insight.callType.replace(/_/g, " ")}
                  </span>
                ) : null}
                {insight.assessment ? (
                  <span className={styles.assessment}>
                    {excerpt(insight.assessment, 160)}
                  </span>
                ) : null}
              </span>
            ) : read === "error" ? (
              <span className={styles.snippet}>
                <span className={styles.snippetQuiet}>
                  Summary didn&apos;t load
                </span>
              </span>
            ) : read === "loading" ? (
              <span className={styles.snippet}>
                <span className={styles.snippetSkeleton} aria-hidden="true" />
              </span>
            ) : null}
          </span>
          {showReps ? (
            <span
              className={styles.rep}
              aria-label={rep ? `Rep: ${rep}` : "Rep not shown"}
            >
              {rep ? (
                <>
                  <i aria-hidden="true">{initials(rep)}</i>
                  <span aria-hidden="true">{rep}</span>
                </>
              ) : null}
            </span>
          ) : null}
          <span className={styles.date} title={fullDate}>
            {when}
          </span>
          <span
            className={`${styles.length} calls-library-duration`}
            aria-label={length.label}
            title={length.title}
          >
            <span className="calls-library-duration-clock" aria-hidden="true">
              {length.text}
            </span>
          </span>
          <span
            className={`${styles.status} calls-library-state`}
            data-tone={tone}
          >
            <i aria-hidden="true" />
            {submissionState(submission)}
          </span>
          <span className={`${styles.open} calls-library-open`}>
            {isOpening ? (
              <>
                <LoaderCircle
                  className={styles.spin}
                  size={15}
                  aria-hidden="true"
                />
                <span className={styles.srOnly}>Opening…</span>
              </>
            ) : (
              <>
                <span className={styles.srOnly}>{openLabel(submission)}</span>
                <ChevronRight size={16} aria-hidden="true" />
              </>
            )}
          </span>
        </button>
        <span className={styles.actions}>
          {workspace ? (
            <button
              type="button"
              className={styles.iconButton}
              onClick={() => setPreviewId(submission.id)}
              aria-label={`Preview ${title}`}
              title="Preview"
            >
              <Eye size={15} aria-hidden="true" />
            </button>
          ) : null}
          {label && mine ? (
            <span className={styles.renameSlot}>
              <RenameCallButton
                callTitle={title}
                onClick={() => setRenamingId(submission.id)}
              />
            </span>
          ) : null}
        </span>
      </div>
    );
  };

  const previewSubmission = previewId
    ? (submissions.find((submission) => submission.id === previewId) ?? null)
    : null;
  const shownPreview = shownPreviewId
    ? (submissions.find((submission) => submission.id === shownPreviewId) ??
      null)
    : null;
  const loadedInsights = workspace
    ? submissions
        .map((submission) => rowInsight(submission))
        .filter((insight): insight is CallInsight => insight !== null)
    : [];
  // Call time: the length measured at upload, as Organisation counts it.
  const time = { calls: 0, ms: 0 };
  for (const submission of submissions) {
    const measuredMs = workspace ? rowInsight(submission)?.durationMs : null;
    if (measuredMs || hasRecordedLength(submission)) {
      time.calls += 1;
      time.ms += measuredMs || submission.durationSeconds * 1000;
    }
  }
  // How the reports read so far say calls ended (their own labels).
  const outcomes = loadedInsights.flatMap((insight) =>
    insight.outcome ? [insight.outcome] : [],
  );
  const readingReports = insightIds.some((id) => statusOf(id) === "loading");
  const nextSteps = outcomes.filter((kind) => kind === "follow_up").length;
  const closed = outcomes.filter((kind) => kind === "closed").length;
  // Calls per day over the last 14 days, from the same loaded rows.
  const days = Array.from<number>({ length: 14 }).fill(0);
  for (const submission of submissions) {
    const ago = daysAgo(submission.createdAt, dates);
    if (ago !== null && ago >= 0 && ago < 14) days[13 - ago] += 1;
  }
  const activeDays = days.filter((count) => count > 0).length;
  const busiestDay = Math.max(1, ...days);
  const stats = workspace
    ? {
        calls: `${submissions.length}${nextCursor ? "+" : ""}`,
        // Today and the six days before it (the spark's last seven bars).
        thisWeek: days.slice(-7).reduce((sum, count) => sum + count, 0),
        time: time.calls ? hoursLabel(time.ms) : null,
      }
    : null;
  const waiting = [
    counts.active ? `${counts.active} in progress` : "",
    counts.attention
      ? `${counts.attention} ${counts.attention === 1 ? "needs" : "need"} attention`
      : "",
  ].filter(Boolean);
  // The person who saved a call may start it; an organisation owner or admin
  // may start any member's call there too (owner, 16 Oct).
  const runsWorkspace = (() => {
    const here = access?.workspaces?.find(
      (item) => item.tenant_id === access?.context?.tenantId,
    );
    return (
      here?.kind === "organisation" &&
      (here.role === "owner" || here.role === "admin")
    );
  })();
  const canAnalyseAll =
    analyseAllHere &&
    workspace &&
    sort === "reports" &&
    submissions.some(
      (submission) =>
        notAnalysed(submission) &&
        (runsWorkspace || ownsCall(submission.owner, viewerId)),
    );
  const renderRows = () => {
    if (!grouped) return visibleSubmissions.map(callRow);
    const out: ReactNode[] = [];
    let current = "";
    for (const submission of visibleSubmissions) {
      const group =
        sort === "reports" && notAnalysed(submission)
          ? "Not analysed yet"
          : dayGroup(submission.createdAt, dates);
      if (group !== current) {
        current = group;
        out.push(
          <div
            className={styles.group}
            key={`group-${group}`}
            role="presentation"
          >
            {group === "Not analysed yet" && canAnalyseAll ? (
              <span className={analyseAllStyles.heading}>
                <span data-group-label="">{group}</span>
                <AnalyseAllControl
                  viewerId={viewerId}
                  everyone={runsWorkspace}
                  onFinished={() => refreshHandler.current(identityKey, true)}
                />
              </span>
            ) : (
              group
            )}
          </div>,
        );
      }
      out.push(callRow(submission));
    }
    return out;
  };
  const insightErrors =
    workspace &&
    visibleSubmissions.some((submission) => rowStatus(submission) === "error");

  const phoneCalls = phoneShown ? (
    <SectionBoundary name="Your calls" resetKey={identityKey}>
      <PhoneCalls
        key={identityKey}
        onSettled={settlePhone}
        filter={callsFilter(searchParams)}
        query={query}
      />
    </SectionBoundary>
  ) : null;
  const content = (
    <div
      className={styles.page}
      data-variant={variant}
      data-workspace={workspace ? "true" : undefined}
      data-reps={showReps ? "true" : undefined}
      data-selecting={selecting || picked.size > 0 ? "true" : undefined}
    >
      {/* Calls with no recording: one line at the very top, above the phone's
          calls, never a card over a call (teardown #13; on dev it sat under
          "Your calls", a screen down). */}
      {preview ? null : (
        <>
          <RecordingHealthCard />
          <RecordingLine />
        </>
      )}
      {/* The phone's calls (owner, 27 Oct 2026: call logs and recordings were
          "hidden somewhere"): first when a number or a search asked for them,
          else after the reports. */}
      {reportsFirst ? null : phoneCalls}
      {/* One page heading; New analysis lives in the shell, not here too. */}
      <header
        className={styles.header}
        style={phoneWaiting ? { display: "none" } : undefined}
      >
        <div className={styles.headerCopy}>
          {/* For screen readers: the shell's bar shows the page's name. */}
          <h1 id="calls-library-title">{CALLS_PAGE_NAME}</h1>
          <p className="calls-library-summary">
            {access?.authenticated === true && submissions.length > 0 ? (
              <>
                {`${submissions.length}${nextCursor ? "+" : ""} saved ${submissions.length === 1 && !nextCursor ? "call" : "calls"}`}
                <span className={styles.privacy}>
                  {" "}
                  {/* Owners and admins see the team's calls, not just theirs. */}
                  {showReps
                    ? `· from ${callers}${nextCursor ? "+" : ""} ${callers === 1 && !nextCursor ? "person" : "people"} in this workspace`
                    : "· private to your account and workspace"}
                </span>
              </>
            ) : (
              "Private to your account and workspace"
            )}
          </p>
        </div>
        <div className={styles.headerTools}>
          {/* With no reports, your calls are in view already. */}
          {reportsFirst && phoneShown && submissions.length > 0 ? (
            <button
              type="button"
              className={styles.tool}
              data-jump="your-calls"
              onClick={() =>
                document
                  .getElementById("your-calls-title")
                  ?.scrollIntoView?.({ block: "start", behavior: "smooth" })
              }
            >
              <ArrowDown size={14} aria-hidden="true" />
              Your calls
            </button>
          ) : null}
          {insightErrors ? (
            <button
              type="button"
              className={styles.tool}
              onClick={retryInsights}
            >
              Retry reports
            </button>
          ) : null}
          {workspace && submissions.length > 0 ? (
            <button
              type="button"
              className={`${styles.tool} ${styles.export}`}
              onClick={exportPicked}
              title="Export the selected calls, or the calls on screen, as CSV"
            >
              <Download size={14} aria-hidden="true" />
              {picked.size ? `Export ${picked.size}` : "Export"}
            </button>
          ) : null}
          {access?.authenticated === true && !initialLoading ? (
            <button
              type="button"
              className={`${styles.refresh} calls-library-refresh`}
              onClick={() => {
                refreshHandler.current(identityKey, true);
              }}
              disabled={loading || refreshing || opening}
              title="Check for new calls and status changes"
            >
              <RefreshCw
                className={refreshing ? styles.spin : undefined}
                size={14}
                aria-hidden="true"
              />
              <span>{refreshing ? "Updating…" : "Refresh"}</span>
            </button>
          ) : null}
        </div>
      </header>

      {phoneWaiting ? null : access?.authenticated === false ? (
        <section
          className={styles.empty}
          aria-labelledby="calls-library-sign-in"
        >
          <span className={styles.emptyIcon} aria-hidden="true">
            <FolderOpen size={20} />
          </span>
          <h2 id="calls-library-sign-in">Sign in to see your calls</h2>
          <p>Your calls and reports stay together in your account.</p>
          <Link href="/login" className={styles.primary}>
            Sign in <ArrowRight size={15} aria-hidden="true" />
          </Link>
        </section>
      ) : error && submissions.length === 0 ? (
        <section className={`${styles.empty} calls-library-state`} role="alert">
          <span
            className={styles.emptyIcon}
            data-tone="attention"
            aria-hidden="true"
          >
            <AlertCircle size={20} />
          </span>
          <h2>Your calls didn&apos;t load</h2>
          <p>{error}</p>
          <button
            type="button"
            className={styles.secondary}
            onClick={retry}
            disabled={loading}
          >
            <RefreshCw size={14} aria-hidden="true" /> Try again
          </button>
        </section>
      ) : initialLoading && visibleSubmissions.length === 0 ? (
        <CallsBodySkeleton workspace={workspace} />
      ) : submissions.length === 0 && !nextCursor ? (
        <section className={styles.empty} aria-labelledby="calls-library-empty">
          <span className={styles.emptyIcon} aria-hidden="true">
            <AudioLines size={20} />
          </span>
          <h2 id="calls-library-empty">
            {phoneShown ? "No call reports yet" : "No calls yet"}
          </h2>
          <p>Upload a sales call recording to get its report here.</p>
          <Link href={newCallHref(studioHref)} className={styles.primary}>
            Analyse a call <ArrowRight size={15} aria-hidden="true" />
          </Link>
        </section>
      ) : (
        <>
          {/* Each figure is a button for the list below it (on phones one
              row of four, the Orchestrator, 13 Nov 2026). */}
          {stats ? (
            <dl className={styles.strip} aria-label="Calls at a glance">
              <div className={styles.kpi} id="metric-calls">
                {/* The saved recordings, as the header says them: the phone's
                    calls above count by Home's rule (ph1-50, 1 Nov 2026: "Calls 2"
                    beside five "You called"). */}
                <dt>Saved calls</dt>
                <dd>
                  <b>{stats.calls}</b>
                  {activeDays >= 3 ? (
                    <span
                      className={styles.spark}
                      role="img"
                      aria-label={`Calls per day, last 14 days: ${days.join(", ")}`}
                    >
                      {days.map((count, index) => (
                        <i
                          key={index}
                          data-empty={count === 0 || undefined}
                          style={{
                            height: `${count === 0 ? 8 : 24 + (count / busiestDay) * 76}%`,
                          }}
                        />
                      ))}
                    </span>
                  ) : null}
                  <button
                    type="button"
                    className={styles.kpiTap}
                    aria-label="Show all saved calls"
                    onClick={() => setFilter("all")}
                  />
                </dd>
                <dd className={styles.kpiContext}>
                  {stats.thisWeek} in the last 7 days
                </dd>
              </div>
              <div className={styles.kpi} id="metric-reports-ready">
                <dt>Reports ready</dt>
                <dd>
                  <b>{counts.ready}</b>
                  <button
                    type="button"
                    className={styles.kpiTap}
                    aria-label="Show calls with a report ready"
                    onClick={() => setFilter(counts.ready ? "ready" : "all")}
                  />
                </dd>
                <dd className={styles.kpiContext}>
                  {waiting.length
                    ? waiting.join(" · ")
                    : `of ${stats.calls} ${submissions.length === 1 && !nextCursor ? "call" : "calls"}`}
                </dd>
              </div>
              <div className={styles.kpi} id="metric-duration">
                <dt>Call time</dt>
                <dd>
                  {stats.time ? (
                    <b>{stats.time}</b>
                  ) : (
                    <span className={styles.unknown}>Not known yet</span>
                  )}
                  <button
                    type="button"
                    className={styles.kpiTap}
                    aria-label="Sort calls longest first"
                    onClick={() => setSort("longest")}
                  />
                </dd>
                <dd className={styles.kpiContext}>
                  {time.calls
                    ? `length of ${time.calls}${nextCursor ? "+" : ""} ${time.calls === 1 && !nextCursor ? "call" : "calls"}`
                    : "Shown once calls have a length"}
                </dd>
              </div>
              <div className={styles.kpi} id="metric-next-step">
                <dt>Next step agreed</dt>
                <dd>
                  {outcomes.length ? (
                    <b>{nextSteps}</b>
                  ) : (
                    <span className={styles.unknown}>
                      {readingReports
                        ? "Reading reports"
                        : insightErrors
                          ? "Not loaded"
                          : insightIds.length
                            ? "Not recorded"
                            : "No reports yet"}
                    </span>
                  )}
                  <button
                    type="button"
                    className={styles.kpiTap}
                    aria-label="Show calls with a report ready"
                    onClick={() => setFilter(counts.ready ? "ready" : "all")}
                  />
                </dd>
                <dd className={styles.kpiContext}>
                  {outcomes.length
                    ? `of ${outcomes.length} ${outcomes.length === 1 ? "report" : "reports"} read${closed ? ` · ${closed} closed` : ""}`
                    : insightIds.length
                      ? "How each report says the call ended"
                      : "Shown once a report is ready"}
                </dd>
              </div>
            </dl>
          ) : null}
          <section
            id="calls-library-list"
            aria-labelledby="calls-library-title"
            className={styles.list}
          >
            {selectedSubmission && (
              <div className={styles.selected}>
                <span className={styles.selectedTag}>Selected call</span>
                <div className={styles.selectedCopy}>
                  <strong>{titleOf(selectedSubmission)}</strong>
                  <span>
                    {submissionState(selectedSubmission)} ·{" "}
                    {formatCreatedDate(selectedSubmission.createdAt, dates)}
                  </span>
                </div>
                <button
                  type="button"
                  className={styles.textButton}
                  onClick={() => openSubmission(selectedSubmission)}
                >
                  {selectedSubmission.hasReport
                    ? "Open report"
                    : "View progress"}{" "}
                  <ArrowRight size={14} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className={styles.quietButton}
                  onClick={() => {
                    try {
                      const url = new URL(window.location.href);
                      url.searchParams.delete("id");
                      url.searchParams.delete("call");
                      router.push(url.pathname + (url.search || ""));
                    } catch {}
                  }}
                  title="Clear selection"
                >
                  Clear
                </button>
              </div>
            )}
            <div
              ref={toolbarRef}
              className={styles.toolbar}
              data-chips-row={chipsOwnRow ? "" : undefined}
            >
              <label className={styles.search} data-shrinks="">
                <Search size={15} aria-hidden="true" />
                <input
                  ref={searchInput}
                  type="search"
                  value={query}
                  onChange={(event) => changeQuery(event.target.value)}
                  placeholder="Search calls"
                  aria-label="Search loaded calls by name"
                />
                {query ? (
                  <button
                    type="button"
                    className={styles.searchClear}
                    onClick={() => changeQuery("")}
                    aria-label="Clear search"
                  >
                    <X size={13} aria-hidden="true" />
                  </button>
                ) : workspace ? (
                  <kbd className={styles.kbd} aria-hidden="true">
                    /
                  </kbd>
                ) : null}
              </label>
              <div
                className={`${styles.filters} calls-library-filters`}
                role="group"
                aria-label="Filter loaded calls by status"
                data-chips=""
                // Phones scroll the chips sideways on purpose (faded edge).
                data-scroll-x=""
              >
                {FILTERS.map((option) => {
                  const count =
                    option.id === "all"
                      ? submissions.length
                      : counts[option.id];
                  if (option.id !== "all" && count === 0) return null;
                  return (
                    <button
                      key={option.id}
                      type="button"
                      aria-pressed={filter === option.id}
                      data-tone={option.id}
                      onClick={() => setFilter(option.id)}
                    >
                      {option.label}
                      <span className={styles.chipCount}>{count}</span>
                    </button>
                  );
                })}
              </div>
              {showReps ? (
                <label className={styles.repFilter}>
                  <Users size={14} aria-hidden="true" />
                  <span className={styles.srOnly}>Rep (loaded calls)</span>
                  <Picker
                    title="Rep (loaded calls)"
                    className={styles.repPicker}
                    value={activeRep || null}
                    all={{ label: "All reps" }}
                    options={repOptions.map((rep) => ({
                      key: rep.personId,
                      label: repLabel(rep.personId),
                    }))}
                    onChange={(key) => setSelectedRep(key ?? "")}
                  />
                </label>
              ) : null}
              <label className={styles.sort}>
                <ArrowUpDown size={14} aria-hidden="true" />
                <Picker
                  title="Sort calls"
                  ariaLabel="Sort calls"
                  className={styles.sortPicker}
                  value={sort}
                  options={SORTS.map((option) => ({
                    key: option.id,
                    label: option.label,
                  }))}
                  onChange={(key) => {
                    if (key) setSort(key as CallSort);
                  }}
                />
              </label>
              {workspace ? (
                <button
                  type="button"
                  className={`${styles.tool} ${styles.selectToggle}`}
                  aria-pressed={selecting || picked.size > 0}
                  onClick={() => {
                    if (selecting || picked.size > 0) {
                      setSelecting(false);
                      setPicked(new Set());
                    } else setSelecting(true);
                  }}
                >
                  {selecting || picked.size > 0 ? "Done" : "Select"}
                </button>
              ) : null}
            </div>
            {elsewhere ? (
              <p className={`${styles.elsewhere} calls-library-elsewhere`}>
                <span>
                  None of these calls are yours. Calls you saved in{" "}
                  {elsewhere.name} stay there.
                </span>
                <button
                  type="button"
                  className={styles.textButton}
                  onClick={() => requestWorkspace(elsewhere.tenant_id)}
                >
                  Switch to {elsewhere.name}
                </button>
              </p>
            ) : null}
            <div className={styles.table}>
              <div className={styles.head} aria-hidden="true">
                <span className={styles.pick} />
                <span className={styles.headCells}>
                  <span>Call</span>
                  {showReps ? <span>Rep</span> : null}
                  <span>Date</span>
                  <span className={`${styles.num} ${styles.lengthHead}`}>
                    Length
                  </span>
                  <span>Status</span>
                  <span />
                </span>
                <span className={styles.actions} />
              </div>
              <div
                className={`${styles.rows} calls-library-items`}
                ref={rowsRef}
              >
                {renderRows()}
              </div>
              {visibleSubmissions.length === 0 && submissions.length > 0 ? (
                <p
                  className={`${styles.note} calls-library-filter-empty`}
                  role="status"
                >
                  {needle
                    ? `No loaded calls match “${query.trim()}”.`
                    : activeRep
                      ? "No loaded calls match these filters."
                      : "No loaded calls match this status."}{" "}
                  <button
                    type="button"
                    className={styles.textButton}
                    onClick={() => {
                      setFilter("all");
                      changeQuery("");
                      setSelectedRep("");
                    }}
                  >
                    Show all calls
                  </button>
                </p>
              ) : null}
              {(filter !== "all" || activeRep) && nextCursor ? (
                <p className={`${styles.note} calls-library-filter-note`}>
                  The filter covers loaded calls only. Load more to include
                  older calls.
                </p>
              ) : null}
              {nextCursor ? (
                <button
                  type="button"
                  className={`${styles.more} calls-library-more`}
                  onClick={() => void loadMore()}
                  disabled={loading || refreshing || opening}
                >
                  {loading ? (
                    <>
                      <LoaderCircle
                        className={styles.spin}
                        size={14}
                        aria-hidden="true"
                      />{" "}
                      Loading…
                    </>
                  ) : (
                    "Load more calls"
                  )}
                </button>
              ) : null}
              {error ? (
                <div
                  className={`${styles.note} ${styles.problem} calls-library-inline-error`}
                  role="alert"
                >
                  <AlertCircle size={14} aria-hidden="true" />
                  <span>{error}</span>
                  {nextCursor ? (
                    <button
                      type="button"
                      className={styles.textButton}
                      onClick={() => void loadMore()}
                      disabled={loading || refreshing || opening}
                    >
                      Try again
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
            {workspace && picked.size > 0 ? (
              <div
                className={styles.bulk}
                role="region"
                aria-label="Selected calls"
              >
                <strong>{picked.size} selected</strong>
                <button type="button" onClick={exportPicked}>
                  <Download size={14} aria-hidden="true" /> Export CSV
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setPicked(new Set(visibleSubmissions.map((row) => row.id)))
                  }
                >
                  Select all {visibleSubmissions.length}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPicked(new Set());
                    setSelecting(false);
                  }}
                >
                  Clear
                </button>
              </div>
            ) : null}
          </section>
        </>
      )}
      {reportsFirst ? phoneCalls : null}
      {workspace && shownPreview ? (
        <SectionBoundary name="The call preview" resetKey={shownPreview.id}>
          <CallsDrawer
            key={shownPreview.id}
            open={previewSubmission !== null}
            id={shownPreview.id}
            title={titleOf(shownPreview)}
            // The length in words, as the rows say it, never a second clock.
            meta={[
              formatCreatedDate(shownPreview.createdAt, dates),
              formatCreatedTime(shownPreview.createdAt, dates),
              lengthCell(shownPreview, rowInsight(shownPreview)).words,
            ]
              .filter(Boolean)
              .join(" · ")}
            status={submissionState(shownPreview)}
            tone={callTone(shownPreview)}
            insight={rowInsight(shownPreview)}
            readState={statusOf(shownPreview.id)}
            onRetry={retryInsights}
            hasReport={shownPreview.hasReport}
            canRename={Boolean(
              shownPreview.label && ownsCall(shownPreview.owner, viewerId),
            )}
            lead={
              shownPreview.lead
                ? {
                    href: leadLink(shownPreview.lead.leadId),
                    name: displayName(shownPreview.lead.name),
                    stage: CALL_LEAD_STAGE_WORDS[shownPreview.lead.stage],
                  }
                : null
            }
            onOpen={() => openSubmission(shownPreview)}
            onRename={() => {
              setPreviewId(null);
              setRenamingId(shownPreview.id);
            }}
            onClose={() => setPreviewId(null)}
          />
        </SectionBoundary>
      ) : null}
    </div>
  );
  if (embedded) return content;
  return (
    <AcquisitionShell
      authenticated={access?.authenticated === true}
      homeHref={studioHref}
      active="calls"
      /* Calls read as a normal page: the document scrolls, not an inner box. */
      mobileFit={false}
    >
      {content}
    </AcquisitionShell>
  );
}

function initials(name: string) {
  const words = name
    .replace(/\(\d+\)$/, "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  return (
    words
      .slice(0, 2)
      .map((word) => word[0])
      .join("")
      .toLocaleUpperCase() || "?"
  );
}
