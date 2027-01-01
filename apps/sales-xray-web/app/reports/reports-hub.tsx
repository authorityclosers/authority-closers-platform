"use client";

/**
 * Reports, /reports (owner, 25 Oct 2026: "all report kinds in one place, with
 * types, categories and intelligence"): Revenue leakage on top for those who
 * see the team (owner, 23 Dec 2026), then what stands out, each a figure with
 * its words, from real numbers only; then every kind of report by
 * category (calls, leads, team), one row each with its live figures beside its
 * name, one tap from its full view. A row without a figure says its name only.
 * Sellers see their own; owners and admins also see the team's.
 */

import { controlChoiceValue } from "../ui/kit";
import {
  AudioLines,
  BarChart3,
  ChevronRight,
  GraduationCap,
  LineChart,
  Timer,
  TrendingUp,
  UsersRound,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { CALLS_PATH } from "../analysis-routes";
import { readCallSummary, type CallSummary } from "../dashboard/dashboard-data";
import { KEPT_RESULTS } from "./kept-results";
import { isPerformance } from "../performance/is-performance";
import { useLastAnswer } from "../shell/last-answer";
import {
  OVERDUE_HREF,
  type useOverdue,
  type Whose,
} from "../dashboard/overdue";
import { TEAM_ROLES_HREF } from "../shell/sidebar-areas";
import {
  readPerformance,
  REPORT_WAIT_MS,
  type Performance,
} from "../leads/leads-client";
import {
  readPipelineReport,
  type PipelineReport,
} from "../leads/pipeline/pipeline-client";
import { waCall, type SlaReport } from "../leads/whatsapp-client";
import { dismissNotice, notify } from "../notice-center";
import { useDesk } from "../ui/desk";
import { DidntLoad } from "../ui/didnt-load";
import { whenWords } from "../ui/from-before";
import { Skeleton } from "../ui/kit";
import { CampaignsRow } from "./campaigns-row";
import { LeakageCard, LeakageRow, type LeakageBefore } from "./leakage-card";
import { MapRow } from "./map-row";
import { readReport, reportReadMessage, reportStatus } from "./report-read";
import styles from "./reports.module.css";

export type ReportKind = "all" | "calls" | "leads" | "team";

const KINDS: { key: ReportKind; label: string }[] = [
  { key: "all", label: "All" },
  { key: "calls", label: "Calls" },
  { key: "leads", label: "Leads" },
  { key: "team", label: "Team" },
];

type Overdue = ReturnType<typeof useOverdue>;

type ReportsValues = {
  calls?: CallSummary | null;
  pipeline?: PipelineReport | null;
  performance?: Performance | null;
  sla?: SlaReport | null;
};

type ReportKey = keyof ReportsValues;
type ReportFailure = { message: string; status: number | null };
export type ReportsData = ReportsValues & {
  errors?: Partial<Record<ReportKey, ReportFailure>>;
  /** From when each one is whose new read failed, and which stands as it was. */
  before?: Partial<Record<ReportKey | "overdue", number>>;
  /** Reads those again; `trying` while it does. */
  again?: () => void;
  trying?: boolean;
  /** The late follow-ups as the list they open counts them
   *  (dashboard/overdue.ts): the team's, or a seller's own. Null when that
   *  count didn't come: no number then, never another one in its place. */
  overdue?: Overdue;
};

type Loaded<T> = T | null | undefined;

const percent = (part: number, whole: number) =>
  whole ? Math.round((part / whole) * 100) : null;

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString("en-IN")} ${count === 1 ? one : many}`;

export type Standout = {
  key: string;
  /** The number itself, said first and large. */
  figure: string;
  /** What it counts, read straight after the figure. */
  words: string;
  href: string;
  /** From when it is, once its new read failed. */
  before?: number;
};

const fact = (
  key: string,
  figure: number | string,
  words: string,
  href: string,
): Standout => ({
  key,
  figure: typeof figure === "number" ? figure.toLocaleString("en-IN") : figure,
  words,
  href,
});

/** A seller's own late follow-ups: Inbound's, as on their Growth (a Cold list
 *  has no promised time to be late against). */
export const MY_OVERDUE: Whose = { who: "mine", side: "inbound" };
const MY_OVERDUE_HREF = "/leads?tab=all&due=late";

/** The last 7 days on Growth, where these figures stand with the rest. */
const WEEK_HREF = "/growth?period=7";

/** The report each fact is read from. */
const FACT_FROM: Record<string, ReportKey | "overdue"> = {
  overdue: "overdue",
  late: "sla",
  connect: "performance",
  lost: "pipeline",
  attention: "calls",
};

/**
 * What stands out, most urgent first, at most three, from facts the server
 * counted (never an estimate): overdue leads, leads waiting past the
 * first-response target, the connect rate's move on last week, and the most
 * common reason for lost leads. Calls that need a look come last: a check of
 * the app's own work never leads the page.
 */
export function standouts(data: ReportsData, manager = true): Standout[] {
  const out: Standout[] = [];
  const { calls, pipeline, performance, sla } = data;
  const overdue = typeof data.overdue === "number" ? data.overdue : 0;
  if (overdue)
    out.push(
      fact(
        "overdue",
        overdue,
        `${overdue === 1 ? "follow-up" : "follow-ups"} overdue`,
        manager ? OVERDUE_HREF : MY_OVERDUE_HREF,
      ),
    );
  const late = sla?.settings.on ? (sla.late?.length ?? 0) : 0;
  if (late)
    out.push(
      fact(
        "late",
        late,
        `${late === 1 ? "new lead" : "new leads"} waited past ${sla?.settings.minutes} min for a first call`,
        "/dashboard",
      ),
    );
  if (performance) {
    const now = percent(
      performance.current.connected,
      performance.current.calls,
    );
    const before = percent(
      performance.previous.connected,
      performance.previous.calls,
    );
    if (now !== null && before !== null && Math.abs(now - before) >= 5)
      out.push(
        fact(
          "connect",
          `${now}%`,
          `of calls connected, ${now > before ? "up" : "down"} from ${before}% the week before`,
          WEEK_HREF,
        ),
      );
  }
  // The same 30 days Analytics opens on.
  const lost = pipeline?.lost_moves[0];
  if (lost?.count)
    out.push(
      fact(
        "lost",
        lost.count,
        `lost in 30 days: ${lost.label}`,
        "/leads?tab=numbers",
      ),
    );
  if (calls?.needsAttention)
    out.push(
      fact(
        "attention",
        calls.needsAttention,
        calls.needsAttention === 1 ? "call needs a look" : "calls need a look",
        `${CALLS_PATH}?tab=review`,
      ),
    );
  return out.slice(0, 3).map((item) => {
    const before = data.before?.[FACT_FROM[item.key]!];
    return before === undefined ? item : { ...item, before };
  });
}

function callsLine(calls: Loaded<CallSummary>) {
  if (calls === undefined) return undefined;
  if (!calls || !calls.total) return "Analyse a call to get your first report";
  return [
    plural(calls.completed, "report"),
    calls.processing ? `${calls.processing} on the way` : null,
    calls.needsAttention ? `${calls.needsAttention} need a look` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

function pipelineLine(pipeline: Loaded<PipelineReport>) {
  if (pipeline === undefined) return undefined;
  if (!pipeline || !pipeline.total) return "Stage by stage, once leads come in";
  const reached = pipeline.first_connect.rate;
  return [
    `${plural(pipeline.total, "lead")} in 30 days`,
    reached !== null ? `${Math.round(reached * 100)}% reached` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

function salesLine(performance: Loaded<Performance>) {
  if (performance === undefined) return undefined;
  if (!performance) return "Won, interested and connected, by period";
  const { current } = performance;
  const connected = percent(current.connected, current.calls);
  return [
    `${current.won} won`,
    `${current.interested} interested`,
    connected !== null ? `${connected}% connected` : null,
  ]
    .filter(Boolean)
    .join(" · ")
    .concat(" in 7 days");
}

function sellersLine(performance: Loaded<Performance>) {
  if (performance === undefined) return undefined;
  const count = performance?.sellers.length ?? 0;
  return count ? `${count} ${count === 1 ? "person" : "people"}` : null;
}

function firstResponseLine(sla: Loaded<SlaReport>) {
  if (sla === undefined) return undefined;
  // Home's Team controls holds it (First call on new enquiries); Leads settings
  // has none (persona row 5a28f46e).
  if (!sla?.settings.on)
    return "Set a first-call target in Team controls on Home";
  const late = sla.late?.length ?? 0;
  return late
    ? `${plural(late, "lead")} waiting past ${sla.settings.minutes} min now`
    : `Everyone answered within ${sla.settings.minutes} min`;
}

type Card = {
  key: string;
  kind: Exclude<ReportKind, "all">;
  icon: LucideIcon;
  tone: string;
  title: string;
  /** Its live figures; undefined while they load, null where it has none. */
  line: string | null | undefined;
  /** From when they are, once their new read failed. */
  before?: number;
  href: string;
  team?: boolean;
};

function cards(data: ReportsData): Card[] {
  return [
    {
      key: "calls",
      kind: "calls",
      icon: AudioLines,
      tone: "teal",
      title: "Call reports",
      line: data.errors?.calls?.message ?? callsLine(data.calls),
      before: data.before?.calls,
      href: CALLS_PATH,
    },
    {
      key: "coaching",
      kind: "calls",
      icon: GraduationCap,
      tone: "violet",
      title: "Coaching",
      line: null,
      href: "/coaching",
    },
    // One card for the owner's numbers (owner Analytics, 2 Nov 2026): Pipeline numbers
    // and Lost and junk opened the same page.
    {
      key: "pipeline",
      kind: "leads",
      icon: LineChart,
      tone: "blue",
      title: "Analytics",
      line: data.errors?.pipeline?.message ?? pipelineLine(data.pipeline),
      before: data.before?.pipeline,
      href: "/leads?tab=numbers",
    },
    {
      key: "sales",
      kind: "team",
      icon: TrendingUp,
      tone: "green",
      title: "How sales are going",
      line: data.errors?.performance?.message ?? salesLine(data.performance),
      before: data.before?.performance,
      href: WEEK_HREF,
      team: true,
    },
    {
      key: "first-response",
      kind: "team",
      icon: Timer,
      tone: "amber",
      title: "First response",
      line: data.errors?.sla?.message ?? firstResponseLine(data.sla),
      before: data.before?.sla,
      href: "/dashboard",
      team: true,
    },
    {
      key: "insights",
      kind: "team",
      icon: BarChart3,
      tone: "blue",
      // The page's own name, and the menus'.
      title: "Insights",
      line: null,
      href: "/organisation/insights",
      team: true,
    },
    {
      key: "sellers",
      kind: "team",
      icon: UsersRound,
      tone: "slate",
      title: "Sellers",
      line: sellersLine(data.performance),
      before: data.before?.performance,
      href: TEAM_ROLES_HREF,
      team: true,
    },
  ];
}

const KIND_EVENT = "sx:reports-kind";

const readKind = (): ReportKind => {
  const asked = new URLSearchParams(window.location.search).get("kind");
  return KINDS.some((item) => item.key === asked)
    ? (asked as ReportKind)
    : "all";
};

const onKind = (change: () => void) => {
  window.addEventListener("popstate", change);
  window.addEventListener(KIND_EVENT, change);
  return () => {
    window.removeEventListener("popstate", change);
    window.removeEventListener(KIND_EVENT, change);
  };
};

/** The category, kept in the address without adding to Back. */
function useKind(): [ReportKind, (next: ReportKind) => void] {
  const kind = useSyncExternalStore(onKind, readKind, () => "all" as const);
  return [
    kind,
    (next) => {
      const params = new URLSearchParams(window.location.search);
      if (next === "all") params.delete("kind");
      else params.set("kind", next);
      const query = params.toString();
      window.history.replaceState(
        window.history.state,
        "",
        `${window.location.pathname}${query ? `?${query}` : ""}`,
      );
      window.dispatchEvent(new Event(KIND_EVENT));
    },
  ];
}

export type ReportsReaders = {
  [K in ReportKey]: (signal: AbortSignal) => Promise<ReportsValues[K]>;
};

const REPORTS_READERS: ReportsReaders = {
  calls: readCallSummary,
  pipeline: (signal) => readPipelineReport({ days: 30 }, signal),
  performance: (signal) => readPerformance(7, signal),
  sla: (signal) => waCall<SlaReport>("/reports/sla", { signal }),
};

type ReportsLoad = { manager: boolean; version: number; data: ReportsData };

function currentReports(
  loaded: ReportsLoad,
  manager: boolean,
  version: number,
): ReportsData {
  if (loaded.manager !== manager) return {};
  if (loaded.version === version) return loaded.data;
  // Retrying preserves successful categories and restores only failed ones to
  // loading immediately, without an extra reset render from an effect.
  const next = { ...loaded.data };
  for (const key of Object.keys(next.errors ?? {}) as ReportKey[])
    delete next[key];
  delete next.errors;
  return next;
}

/** Independent bounded reads: failures stay distinct from an empty report. */
export function useReportsData(
  manager: boolean,
  readers: ReportsReaders = REPORTS_READERS,
): ReportsData {
  const [loaded, setLoaded] = useState<ReportsLoad>({
    manager,
    version: 0,
    data: {},
  });
  const [version, setVersion] = useState(0);
  // Whose last read failed; a new try clears it only by its own answer.
  const [failing, setFailing] = useState<readonly ReportKey[]>([]);
  const retry = useCallback(() => setVersion((value) => value + 1), []);
  const read = currentReports(loaded, manager, version);
  // Each report's last answer stands until its new one lands, and stays when
  // that read fails.
  const calls = useLastAnswer<ReportsValues["calls"]>(KEPT_RESULTS.calls);
  const pipeline = useLastAnswer<ReportsValues["pipeline"]>(
    KEPT_RESULTS.pipeline,
  );
  const performance = useLastAnswer<ReportsValues["performance"]>(
    manager ? KEPT_RESULTS.performance : null,
    isPerformance,
  );
  const sla = useLastAnswer<ReportsValues["sla"]>(
    manager ? KEPT_RESULTS.sla : null,
  );
  const last = {
    calls: calls.last,
    pipeline: pipeline.last,
    performance: performance.last,
    sla: sla.last,
  };
  const since = {
    calls: calls.at,
    pipeline: pipeline.at,
    performance: performance.at,
    sla: sla.at,
  };
  const refused = Object.entries(read.errors ?? {})
    .filter(([, error]) => [401, 403, 404].includes(error?.status ?? 0))
    .map(([key]) => key);
  const data: ReportsData = { ...read };
  for (const key of Object.keys(last) as ReportKey[]) {
    if (read[key] || last[key] === null || refused.includes(key)) continue;
    Object.assign(data, { [key]: last[key] });
    if (failing.includes(key) && since[key] !== null)
      data.before = { ...data.before, [key]: since[key] };
    if (read.errors?.[key]) {
      data.errors = { ...data.errors };
      delete data.errors[key];
    }
  }
  const keep = {
    calls: calls.keep,
    pipeline: pipeline.keep,
    performance: performance.keep,
    sla: sla.keep,
  };
  const drop = {
    calls: calls.refused,
    pipeline: pipeline.refused,
    performance: performance.refused,
    sla: sla.refused,
  };
  const store = useRef({ keep, drop });
  useEffect(() => {
    store.current = { keep, drop };
  });
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const load = <K extends ReportKey>(
      key: K,
      read: (signal: AbortSignal) => Promise<ReportsValues[K]>,
      wait?: number,
    ) => {
      readReport(read, signal, wait).then(
        (value) => {
          if (signal.aborted) return;
          (store.current.keep[key] as (value: ReportsValues[K]) => void)(value);
          setFailing((now) =>
            now.includes(key) ? now.filter((one) => one !== key) : now,
          );
          setLoaded((now) => {
            const data = currentReports(now, manager, version);
            const errors = { ...data.errors };
            delete errors[key];
            return {
              manager,
              version,
              data: { ...data, [key]: value, errors },
            };
          });
        },
        (error: unknown) => {
          if (signal.aborted) return;
          store.current.drop[key](error);
          setFailing((now) => (now.includes(key) ? now : [...now, key]));
          setLoaded((now) => {
            const data = currentReports(now, manager, version);
            return {
              manager,
              version,
              data: {
                ...data,
                [key]: null,
                errors: {
                  ...data.errors,
                  [key]: {
                    message: reportReadMessage(error),
                    status: reportStatus(error),
                  },
                },
              },
            };
          });
        },
      );
    };
    load("calls", readers.calls);
    // Counted over a whole period: a big team's takes its time.
    load("pipeline", readers.pipeline, REPORT_WAIT_MS);
    if (manager) {
      load("performance", readers.performance, REPORT_WAIT_MS);
      load("sla", readers.sla);
    }
    return () => controller.abort();
  }, [manager, version, readers]);
  const older = data.before !== undefined;
  if (older) {
    data.again = retry;
    data.trying = failing.some((key) => !read.errors?.[key]);
  }
  useEffect(() => {
    const errors = Object.values(read.errors ?? {});
    if (!errors.length) return;
    const signedOut = errors.some((error) => error.status === 401);
    // The page itself says which are from before, with Try again.
    if (older && !signedOut) return;
    notify({
      id: "reports-read",
      tone: "error",
      title: "Some reports didn't load",
      pillAction: true,
      message: signedOut
        ? "Sign in again to see your reports."
        : "Your other reports are still available. Check your connection and try again.",
      action: signedOut
        ? {
            label: "Sign in",
            href: "/login?next=%2Freports",
            run: () => undefined,
            icon: "open",
          }
        : { label: "Try again", run: retry },
    });
    return () => dismissNotice("reports-read");
  }, [read.errors, retry, older]);
  return data;
}

export function ReportsHub({
  manager,
  data,
  leakage = false,
  campaigns = false,
  map = false,
}: {
  /** Owners and admins: the team's reports too. */
  manager: boolean;
  data: ReportsData;
  /** Revenue leakage is there for this person; "still": its room, unread. */
  leakage?: boolean | "still";
  /** Campaigns is there for this person: the owner and admins. */
  campaigns?: boolean;
  /** The map has a place on it (map/map-door.ts). */
  map?: boolean;
}) {
  const [asked, setKind] = useKind();
  // A computer shows every kind on one screen: nothing to pick there.
  const desk = useDesk();
  const kind = desk ? "all" : asked;
  const kinds = manager ? KINDS : KINDS.filter((item) => item.key !== "team");
  const shown = cards(data).filter(
    (card) => (manager || !card.team) && (kind === "all" || card.kind === kind),
  );
  const loaded =
    data.overdue !== "wait" &&
    data.calls !== undefined &&
    data.pipeline !== undefined &&
    (!manager || (data.performance !== undefined && data.sla !== undefined));
  const facts = standouts(data, manager);
  const failed =
    Object.keys(data.errors ?? {}).length > 0 || data.overdue === null;
  const times = Object.values(data.before ?? {});
  const oldest = times.length ? Math.min(...times) : null;
  const [leak, setLeak] = useState<LeakageBefore>(null);
  const [ads, setAds] = useState<LeakageBefore>(null);
  const before = oldest !== null || leak !== null;
  return (
    <div className={styles.hub}>
      {desk ? null : (
        <div
          className={styles.kinds}
          role="tablist"
          aria-label="Kind of report"
        >
          {kinds.map((item) => (
            <button
              data-sx-feature="reports_hub_kind"
              data-sx-value={controlChoiceValue(
                ["all", "calls", "leads", "team"],
                item.key,
              )}
              data-sx-kind="change"
              key={item.key}
              type="button"
              role="tab"
              aria-selected={kind === item.key}
              className={styles.kind}
              onClick={() => setKind(item.key)}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
      {before || ads ? (
        <DidntLoad
          what={before ? "Some new numbers" : "Campaigns"}
          note={
            before ? "The ones marked with a time are from before." : undefined
          }
          busy={data.trying || leak?.busy || ads?.busy}
          onRetry={() => {
            data.again?.();
            leak?.again();
            ads?.again();
          }}
        />
      ) : null}
      {leakage && kind !== "calls" ? (
        leakage === "still" ? (
          <LeakageRow line={undefined} />
        ) : (
          <LeakageCard onBefore={setLeak} />
        )
      ) : null}
      {campaigns && (kind === "all" || kind === "leads") ? (
        <CampaignsRow onFailed={setAds} />
      ) : null}
      {map && (kind === "all" || kind === "leads") ? <MapRow /> : null}
      {kind === "all" ? (
        <section className={styles.group} aria-labelledby="standout-title">
          <h2 id="standout-title">What stands out</h2>
          {!loaded ? (
            // Two facts at a tile's own height: the sections below never move
            // when they arrive (ux-audit, 1 Nov 2026).
            <div
              className={styles.facts}
              data-facts-loading=""
              aria-hidden="true"
            >
              {[88, 72].map((width) => (
                <span key={width} className={styles.fact}>
                  <Skeleton width={width} height={26} />
                  <Skeleton width="80%" height={13} />
                </span>
              ))}
            </div>
          ) : facts.length ? (
            <ul className={styles.facts}>
              {facts.map((item) => (
                <li key={item.key}>
                  <Link
                    data-sx-feature="reports_hub_link_open"
                    className={styles.fact}
                    href={item.href}
                  >
                    <b>{item.figure}</b>{" "}
                    <span>
                      {item.words}
                      {item.before === undefined ? null : (
                        <small>From {whenWords(item.before)}</small>
                      )}
                    </span>
                    <ChevronRight size={16} aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className={styles.calm}>
              {failed
                ? "Some reports are unavailable. Your other reports are below."
                : oldest !== null
                  ? `From ${whenWords(oldest)}: nothing needed you. Your reports are below.`
                  : "Nothing needs you right now. Your reports are below."}
            </p>
          )}
        </section>
      ) : null}
      {(["calls", "leads", "team"] as const)
        .filter((group) => shown.some((card) => card.kind === group))
        .map((group) => (
          <section
            key={group}
            className={styles.group}
            aria-labelledby={`reports-${group}`}
          >
            <h2 id={`reports-${group}`}>
              {KINDS.find((item) => item.key === group)?.label}
            </h2>
            <ul className={styles.rows}>
              {shown
                .filter((card) => card.kind === group)
                .map((card) => {
                  const Icon = card.icon;
                  return (
                    <li key={card.key}>
                      <Link
                        data-sx-feature="reports_hub_link_open"
                        className={styles.row}
                        href={card.href}
                        data-tone={card.tone}
                      >
                        <span className={styles.icon} aria-hidden="true">
                          <Icon size={19} />
                        </span>
                        <strong>{card.title}</strong>
                        {card.line === undefined ? (
                          <span className={styles.figures}>
                            <Skeleton width={140} height={12} />
                          </span>
                        ) : card.line ? (
                          <span className={styles.figures}>
                            {card.line}
                            {card.before === undefined ? null : (
                              <small>From {whenWords(card.before)}</small>
                            )}
                          </span>
                        ) : null}
                        <ChevronRight size={16} aria-hidden="true" />
                      </Link>
                    </li>
                  );
                })}
            </ul>
          </section>
        ))}
    </div>
  );
}
