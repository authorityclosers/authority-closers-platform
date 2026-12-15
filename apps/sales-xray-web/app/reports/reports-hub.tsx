"use client";

/**
 * Reports, /reports (owner, 25 Oct 2026: "all report kinds in one place, with
 * types, categories and intelligence"): what stands out first, from real
 * numbers only; then every kind of report by category (calls, leads, team),
 * each with its own live line, one tap from its full view. Sellers see their
 * own; owners and admins also see the team's.
 */

import { controlChoiceValue } from "../ui/kit";
import {
  AudioLines,
  BarChart3,
  ChevronRight,
  GraduationCap,
  LineChart,
  Sparkles,
  Timer,
  TrendingUp,
  UsersRound,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

import { CALLS_PATH } from "../analysis-routes";
import { readCallSummary, type CallSummary } from "../dashboard/dashboard-data";
import { readPerformance, type Performance } from "../leads/leads-client";
import {
  readPipelineReport,
  type PipelineReport,
} from "../leads/pipeline/pipeline-client";
import { waCall, type SlaReport } from "../leads/whatsapp-client";
import { dismissNotice, notify } from "../notice-center";
import { Skeleton } from "../ui/kit";
import { readReport, reportReadMessage, reportStatus } from "./report-read";
import styles from "./reports.module.css";

export type ReportKind = "all" | "calls" | "leads" | "team";

const KINDS: { key: ReportKind; label: string }[] = [
  { key: "all", label: "All" },
  { key: "calls", label: "Calls" },
  { key: "leads", label: "Leads" },
  { key: "team", label: "Team" },
];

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
};

type Loaded<T> = T | null | undefined;

const percent = (part: number, whole: number) =>
  whole ? Math.round((part / whole) * 100) : null;

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString("en-IN")} ${count === 1 ? one : many}`;

export type Standout = { key: string; text: string; href: string };

/**
 * What stands out, most urgent first, at most three, from facts the server
 * counted (never an estimate): calls that need a look, overdue leads, leads
 * waiting past the first-response target, the connect rate's move on last
 * week, and the most common reason for lost leads.
 */
export function standouts(data: ReportsData): Standout[] {
  const out: Standout[] = [];
  const { calls, pipeline, performance, sla } = data;
  if (calls?.needsAttention)
    out.push({
      key: "attention",
      text: `${plural(calls.needsAttention, "call")} ${calls.needsAttention === 1 ? "needs" : "need"} a look`,
      href: `${CALLS_PATH}?status=attention`,
    });
  if (pipeline?.overdue)
    out.push({
      key: "overdue",
      text: `${plural(pipeline.overdue, "lead")} ${pipeline.overdue === 1 ? "is" : "are"} overdue for a call`,
      href: "/leads",
    });
  const late = sla?.settings.on ? (sla.late?.length ?? 0) : 0;
  if (late)
    out.push({
      key: "late",
      text: `${plural(late, "new lead")} waited past ${sla?.settings.minutes} min for a first call`,
      href: "/dashboard",
    });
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
      out.push({
        key: "connect",
        text: `${now}% of calls connected, ${now > before ? "up" : "down"} from ${before}% the week before`,
        href: "/dashboard?period=7",
      });
  }
  const lost = pipeline?.lost_moves[0];
  if (lost?.count)
    out.push({
      key: "lost",
      text: `Most leads lost this month: ${lost.label} (${lost.count})`,
      href: "/leads?tab=numbers",
    });
  return out.slice(0, 3);
}

function callsLine(calls: Loaded<CallSummary>) {
  if (calls === undefined) return undefined;
  if (!calls || !calls.total) return "Analyse a call to get your first report";
  return [
    `${plural(calls.completed, "report")} ready`,
    calls.needsAttention ? `${calls.needsAttention} need a look` : null,
    calls.processing ? `${calls.processing} on the way` : null,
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
  line: string | undefined;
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
      href: CALLS_PATH,
    },
    {
      key: "coaching",
      kind: "calls",
      icon: GraduationCap,
      tone: "violet",
      title: "Coaching",
      line: "Your selling skills, from your analysed calls",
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
      href: "/leads?tab=numbers",
    },
    {
      key: "sales",
      kind: "team",
      icon: TrendingUp,
      tone: "green",
      title: "How sales are going",
      line: data.errors?.performance?.message ?? salesLine(data.performance),
      href: "/dashboard?period=7",
      team: true,
    },
    {
      key: "first-response",
      kind: "team",
      icon: Timer,
      tone: "amber",
      title: "First response",
      line: data.errors?.sla?.message ?? firstResponseLine(data.sla),
      href: "/dashboard",
      team: true,
    },
    {
      key: "insights",
      kind: "team",
      icon: BarChart3,
      tone: "blue",
      title: "Team insights",
      line: "Calls, skills and outcomes across your sellers",
      href: "/organisation/insights",
      team: true,
    },
    {
      key: "sellers",
      kind: "team",
      icon: UsersRound,
      tone: "slate",
      title: "Sellers",
      line: "Each seller's calls, leads and coaching",
      href: "/organisation",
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
  const retry = useCallback(() => setVersion((value) => value + 1), []);
  const data = currentReports(loaded, manager, version);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const load = <K extends ReportKey>(
      key: K,
      read: (signal: AbortSignal) => Promise<ReportsValues[K]>,
    ) => {
      readReport(read, signal).then(
        (value) => {
          if (signal.aborted) return;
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
    load("pipeline", readers.pipeline);
    if (manager) {
      load("performance", readers.performance);
      load("sla", readers.sla);
    }
    return () => controller.abort();
  }, [manager, version, readers]);
  useEffect(() => {
    const errors = Object.values(data.errors ?? {});
    if (!errors.length) return;
    const signedOut = errors.some((error) => error.status === 401);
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
  }, [data.errors, retry]);
  return data;
}

export function ReportsHub({
  manager,
  data,
}: {
  /** Owners and admins: the team's reports too. */
  manager: boolean;
  data: ReportsData;
}) {
  const [kind, setKind] = useKind();
  const kinds = manager ? KINDS : KINDS.filter((item) => item.key !== "team");
  const shown = cards(data).filter(
    (card) => (manager || !card.team) && (kind === "all" || card.kind === kind),
  );
  const loaded =
    data.calls !== undefined &&
    data.pipeline !== undefined &&
    (!manager || (data.performance !== undefined && data.sla !== undefined));
  const facts = standouts(data);
  const failed = Object.keys(data.errors ?? {}).length > 0;
  return (
    <div className={styles.hub}>
      <div className={styles.kinds} role="tablist" aria-label="Kind of report">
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
      {kind === "all" ? (
        <section className={styles.standout} aria-labelledby="standout-title">
          <h2 id="standout-title">
            <Sparkles size={16} aria-hidden="true" />
            What stands out
          </h2>
          {!loaded ? (
            // Two fact rows, at its rows' own height: the sections below
            // never move when the facts arrive (ux-audit, 1 Nov 2026).
            <div className={styles.standoutSkeleton} aria-hidden="true">
              <span>
                <Skeleton width="80%" height={14} />
              </span>
              <span>
                <Skeleton width="60%" height={14} />
              </span>
            </div>
          ) : facts.length ? (
            <ul>
              {facts.map((fact) => (
                <li key={fact.key}>
                  <Link
                    data-sx-feature="reports_hub_link_open"
                    href={fact.href}
                  >
                    <span>{fact.text}</span>
                    <ChevronRight size={16} aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className={styles.calm}>
              {failed
                ? "Some reports are unavailable. Your other reports are below."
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
            <ul className={styles.cards}>
              {shown
                .filter((card) => card.kind === group)
                .map((card) => {
                  const Icon = card.icon;
                  return (
                    <li key={card.key}>
                      <Link
                        data-sx-feature="reports_hub_link_open"
                        className={styles.card}
                        href={card.href}
                        data-tone={card.tone}
                      >
                        <span className={styles.icon} aria-hidden="true">
                          <Icon size={20} />
                        </span>
                        <span className={styles.words}>
                          <strong>{card.title}</strong>
                          {card.line === undefined ? (
                            <Skeleton width={160} height={12} />
                          ) : (
                            <small>{card.line}</small>
                          )}
                        </span>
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
