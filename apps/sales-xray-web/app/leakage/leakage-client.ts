"use client";

/**
 * Revenue leakage, what every page of it reads: the filters in the address,
 * the report and the leads behind a number, and how a figure is said.
 *
 * - The address is the one place the filters live, so Back, a refresh and a
 *   shared link show the same report.
 * - An amount only ever comes from the server. One it did not give stays null
 *   here and is never drawn as ₹0; a field this app does not know is left out.
 * - The last answer for the same person, company and filters shows at once
 *   (shell/kept-data.ts) and the new one replaces it in place.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { identityOf } from "../calls-cache";
import { inr } from "../dashboard/revenue-client";
import { deskRequest } from "../leads/leads-client";
import { readReport } from "../reports/report-read";
import { keepData, refusedKept, useKeptSince } from "../shell/kept-data";
import { useLastAnswer } from "../shell/last-answer";
import { STEP_KEY } from "../shell/step-back";
import { useWorkspaceAccess } from "../workspace-access";
import { LEAKAGE_CHANGED } from "./leakage-settings-client";
import type {
  LeakageBand,
  LeakageCategoryKey,
  LeakageCheck,
  LeakageCheckKey,
  LeakageFigureKind,
  LeakageGroup,
  LeakageLead,
  LeakageLeads,
  LeakageMoneyState,
  LeakageNowKey,
  LeakagePeriodKey,
  LeakagePerson,
  LeakageReason,
  LeakageReport,
  LeakageShare,
} from "./leakage-types";
import { NOW_WORDS, OBJECTION_WORDS, reasonWords } from "./leakage-words";
import { waitWords } from "./reason-words";

/* ---------- Filters, in the address ---------- */

export const LEAKAGE_PATH = "/reports/leakage";

export type LeakageFilterValues = {
  period: LeakagePeriodKey;
  /** Only with a period of one's own. */
  start: string | null;
  end: string | null;
  person: string | null;
  course: string | null;
  source: string | null;
};

export const NO_FILTERS: LeakageFilterValues = {
  period: "quarter",
  start: null,
  end: null,
  person: null,
  course: null,
  source: null,
};

const PERIODS: readonly LeakagePeriodKey[] = [
  "quarter",
  "month",
  "week",
  "custom",
];
const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** A day the calendar has: not the 31st of February. */
const isDay = (value: string) => {
  const at = new Date(`${value}T00:00:00Z`);
  return (
    DAY.test(value) &&
    !Number.isNaN(at.getTime()) &&
    at.toISOString().slice(0, 10) === value
  );
};

export function filtersFrom(
  params: Pick<URLSearchParams, "get">,
): LeakageFilterValues {
  const one = (name: string) => {
    const value = params.get(name)?.trim();
    return value && value.length <= 160 ? value : null;
  };
  const day = (name: string) => {
    const value = one(name);
    return value && isDay(value) ? value : null;
  };
  const asked = PERIODS.find((key) => key === one("period")) ?? "quarter";
  const [start, end] = [day("start"), day("end")];
  // Dates of one's own need both ends, the first one first.
  const own = asked === "custom" && !!start && !!end && start <= end;
  return {
    period: asked === "custom" && !own ? "quarter" : asked,
    start: own ? start : null,
    end: own ? end : null,
    person: one("person"),
    course: one("course"),
    source: one("source"),
  };
}

const FILTER_NAMES = ["start", "end", "person", "course", "source"] as const;

/** The filters as a query, without the "?"; what is not chosen is left out. */
export function leakageQuery(
  filters: LeakageFilterValues,
  extra: Record<string, string | null | undefined> = {},
): string {
  const query = new URLSearchParams();
  if (filters.period !== "quarter") query.set("period", filters.period);
  for (const name of FILTER_NAMES) {
    const value = filters[name];
    if (value) query.set(name, value);
  }
  for (const [name, value] of Object.entries(extra))
    if (value) query.set(name, value);
  return query.toString();
}

/** A page of the report, with the filters it was opened under. */
export function leakageHref(
  to: { reason?: string; person?: string; now?: boolean } = {},
  filters: LeakageFilterValues = NO_FILTERS,
): string {
  const query = leakageQuery(
    to.person ? { ...filters, person: to.person } : filters,
    {
      reason: to.reason,
      now: to.reason && to.now ? "1" : null,
      seller: to.person ? "1" : null,
    },
  );
  return query ? `${LEAKAGE_PATH}?${query}` : LEAKAGE_PATH;
}

/** What the report keeps on its own history entry, so Back finds it as it was
 *  left: the kind that is picked, and the list that is open to its end. */
export const KIND_KEPT = "sxLeakKind";
export const OPEN_KEPT = "sxLeakOpen";

/** Another address for the page on screen: its place in the app's own Back, and
 *  what it keeps, stay on its history entry. */
export function putAddress(href: string) {
  window.history.replaceState(
    Object.fromEntries(
      [STEP_KEY, KIND_KEPT, OPEN_KEPT].map((name) => [
        name,
        window.history.state?.[name],
      ]),
    ),
    "",
    href,
  );
}

/** Other filters on the same page: Back still leaves the page in one step. */
export function putFilters(filters: LeakageFilterValues) {
  const here = new URLSearchParams(window.location.search);
  const kept: Record<string, string> = {};
  for (const [name, value] of here)
    if (
      name !== "period" &&
      !FILTER_NAMES.some((known) => known === name) &&
      // One person's page needs its person.
      (name !== "seller" || filters.person)
    )
      kept[name] = value;
  const query = leakageQuery(filters, kept);
  putAddress(query ? `${LEAKAGE_PATH}?${query}` : LEAKAGE_PATH);
}

/* ---------- A tolerant parser ---------- */

type Raw = Record<string, unknown>;
const record = (value: unknown): Raw =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Raw)
    : {};
const list = (value: unknown): Raw[] =>
  Array.isArray(value)
    ? value.filter((item) => item && typeof item === "object").map(record)
    : [];
/** A number, or null: never a made-up 0. */
const maybe = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;
/** A count: how many there are, none when it was not said. */
const count = (value: unknown): number => Math.max(0, maybe(value) ?? 0);
const text = (value: unknown): string | null =>
  typeof value === "string" && value ? value : null;
/** A day or a moment, or null where it isn't one: its line is left out. */
const when = (value: unknown): string | null => {
  const said = text(value);
  return said && !Number.isNaN(Date.parse(said)) ? said : null;
};
const oneOf = <T extends string>(
  value: unknown,
  known: readonly T[],
  other: T,
): T => known.find((item) => item === value) ?? other;

const CATEGORIES: readonly LeakageCategoryKey[] = [
  "process",
  "skill",
  "business",
];
const STATES: readonly LeakageMoneyState[] = [
  "shown",
  "few_leads",
  "few_results",
  "no_gap",
  "not_steady",
  "no_value",
  "count_only",
];
const FIGURES: readonly LeakageFigureKind[] = [
  "minutes",
  "days",
  "calls",
  "score",
];
const CHECKS: readonly LeakageCheckKey[] = [
  "affected",
  "compared",
  "results",
  "gap",
  "sellers",
  "halves",
  "value",
];
const RESULTS = ["paid", "not_paid", "open"] as const;

/** An amount belongs to "shown" and only to it: the two never disagree. */
const priced = (raw: Raw) => {
  const amount = maybe(raw.amount);
  const state = oneOf(raw.state, STATES, "count_only");
  return state === "shown" && amount === null
    ? { state: "few_results" as const, amount: null }
    : { state, amount: state === "shown" ? amount : null };
};

const group = (value: unknown): LeakageGroup => {
  const raw = record(value);
  return {
    leads: count(raw.leads),
    paid: count(raw.paid),
    rate: count(raw.rate),
    open: count(raw.open),
  };
};
const groupOrNone = (value: unknown) =>
  value && typeof value === "object" ? group(value) : null;

const share = (raw: Raw): LeakageShare => ({
  person_id: text(raw.person_id),
  leads: count(raw.leads),
  amount: maybe(raw.amount),
  figure: maybe(raw.figure),
});

const person = (raw: Raw): LeakagePerson | null => {
  const id = text(raw.person_id);
  return id
    ? {
        person_id: id,
        name: text(raw.name) ?? "Salesperson",
        photo_url: text(raw.photo_url),
      }
    : null;
};
const some = <T>(items: readonly (T | null)[]): T[] =>
  items.filter((item): item is T => item !== null);

const check = (raw: Raw): LeakageCheck | null => {
  const key = CHECKS.find((item) => item === raw.key);
  return key
    ? {
        key,
        ok: typeof raw.ok === "boolean" ? raw.ok : null,
        have: maybe(raw.have),
        need: maybe(raw.need),
      }
    : null;
};
const band = (raw: Raw): LeakageBand | null => {
  const key = text(raw.key);
  return key ? { key, leads: count(raw.leads), paid: count(raw.paid) } : null;
};

/** A reason, or null for one this app has no words for (a newer server). */
function reason(raw: Raw): LeakageReason | null {
  const key = text(raw.key);
  const category = CATEGORIES.find((item) => item === raw.category);
  if (!key || !category || !reasonWords(key)) return null;
  const kind = FIGURES.find((item) => item === raw.figure_kind) ?? null;
  return {
    key,
    category,
    ...priced(raw),
    more_sales: maybe(raw.more_sales),
    leads: count(raw.leads),
    counted: count(raw.counted),
    per_month: count(raw.per_month),
    open: count(raw.open),
    affected: group(raw.affected),
    compared: groupOrNone(raw.compared),
    gap: maybe(raw.gap),
    value: maybe(raw.value),
    checks: some(list(raw.checks).map(check)),
    figure: kind ? maybe(raw.figure) : null,
    figure_kind: kind,
    target: maybe(raw.target),
    bands: some(list(raw.bands).map(band)),
    people: list(raw.people).map(share),
  };
}

const choices = (value: unknown) =>
  list(value).flatMap((raw) => {
    const key = text(raw.key);
    return key
      ? [{ key, label: text(raw.label) ?? key, leads: count(raw.leads) }]
      : [];
  });

/** The report as this app draws it. Anything missing or odd in the answer is
 *  left out on its own; it never takes the page with it. */
export function parseLeakage(value: unknown): LeakageReport {
  const raw = record(value);
  const [period, filters, headline, basis, hours] = [
    record(raw.period),
    record(raw.filters),
    record(raw.headline),
    record(raw.basis),
    record(record(raw.basis).hours),
  ];
  const amount = maybe(headline.amount);
  const said = oneOf(
    headline.state,
    ["money", "counting", "empty"] as const,
    "counting",
  );
  const state = said === "money" && amount === null ? "counting" : said;
  const recovery = record(raw.recovery);
  const won = record(raw.won_back);
  const categories = list(raw.categories);
  return {
    schema: "lead-desk/1",
    now: when(raw.now) ?? new Date().toISOString(),
    can_manage: raw.can_manage === true,
    period: {
      key: oneOf(period.key, PERIODS, "quarter"),
      start: when(period.start) ?? "",
      end: when(period.end) ?? "",
      finished: period.finished !== false,
      monthly: period.monthly === true,
      days: count(period.days),
    },
    filters: {
      people: some(list(filters.people).map(person)),
      courses: choices(filters.courses),
      sources: choices(filters.sources),
      person_id: text(filters.person_id),
      course: text(filters.course),
      source: text(filters.source),
    },
    headline: {
      state,
      amount: state === "money" ? amount : null,
      now_amount: maybe(headline.now_amount),
      possible_amount: maybe(headline.possible_amount),
      percent: maybe(headline.percent),
      more_sales: maybe(headline.more_sales),
      leads: count(headline.leads),
      need_now: count(headline.need_now),
      usual_amounts: count(headline.usual_amounts),
    },
    // All three, always in this order: a tile never comes and goes.
    categories: CATEGORIES.map((key) => {
      const found = categories.find((item) => item.key === key) ?? {};
      return {
        key,
        leads: count(found.leads),
        amount: maybe(found.amount),
        reasons: count(found.reasons),
      };
    }),
    reasons: some(list(raw.reasons).map(reason)),
    act_now: list(raw.act_now).flatMap((item) => {
      const key = text(item.key);
      return key && NOW_WORDS[key]
        ? [
            {
              key: key as LeakageNowKey,
              leads: count(item.leads),
              from_file: count(item.from_file),
              oldest_at: when(item.oldest_at),
            },
          ]
        : [];
    }),
    objections: list(raw.objections).flatMap((item) => {
      const key = text(item.key);
      return key && OBJECTION_WORDS[key]
        ? [
            {
              key,
              buyers: count(item.buyers),
              share: count(item.share),
              handled: count(item.handled),
              next_step: count(item.next_step),
              paid: count(item.paid),
              declined: count(item.declined),
              no_response: count(item.no_response),
              open: count(item.open),
              with_handling: groupOrNone(item.with_handling),
              without_handling: groupOrNone(item.without_handling),
              ...priced(item),
              quote: text(item.quote),
              people: list(item.people).map(share),
            },
          ]
        : [];
    }),
    skills: list(raw.skills).flatMap((item) => {
      const key = text(item.key);
      return key
        ? [
            {
              key,
              weak: count(item.weak),
              between: count(item.between),
              strong: count(item.strong),
            },
          ]
        : [];
    }),
    people: list(raw.people).flatMap((item) => {
      const id = text(item.person_id);
      return id
        ? [
            {
              person_id: id,
              had: count(item.had),
              leads: count(item.leads),
              amount: maybe(item.amount),
              reasons: list(item.reasons).flatMap((line) => {
                const key = text(line.key);
                return key && reasonWords(key)
                  ? [
                      {
                        key,
                        leads: count(line.leads),
                        amount: maybe(line.amount),
                        figure: maybe(line.figure),
                      },
                    ]
                  : [];
              }),
            },
          ]
        : [];
    }),
    sources: list(raw.sources).flatMap((item) => {
      const key = text(item.key);
      return key
        ? [
            {
              key,
              label: text(item.label) ?? key,
              leads: count(item.leads),
              not_leads: count(item.not_leads),
              paid: count(item.paid),
            },
          ]
        : [];
    }),
    recovery: raw.recovery
      ? {
          ...priced(recovery),
          leads: count(recovery.leads),
          rate: maybe(recovery.rate),
          left_rate: maybe(recovery.left_rate),
          gap: maybe(recovery.gap),
          value: maybe(recovery.value),
        }
      : null,
    won_back: raw.won_back
      ? {
          leads: count(won.leads),
          amount: count(won.amount),
          no_amount: count(won.no_amount),
          start: when(won.start),
          end: when(won.end),
          parts: list(won.parts).flatMap((item) => {
            const key = (
              ["follow_ups", "stalled", "objections", "other"] as const
            ).find((known) => known === item.key);
            return key
              ? [{ key, leads: count(item.leads), amount: count(item.amount) }]
              : [];
          }),
        }
      : null,
    basis: {
      start: when(basis.start) ?? when(period.start) ?? "",
      end: when(basis.end) ?? when(period.end) ?? "",
      outcome_days: count(basis.outcome_days),
      leads: count(basis.leads),
      paid: count(basis.paid),
      not_paid: count(basis.not_paid),
      no_result: count(basis.no_result),
      not_leads: count(basis.not_leads),
      from_file: count(basis.from_file),
      calls: count(basis.calls),
      calls_heard: count(basis.calls_heard),
      calls_rated: count(basis.calls_rated),
      need: count(basis.need),
      have: count(basis.have),
      hours: {
        set: hours.set === true,
        days: Array.isArray(hours.days)
          ? hours.days.filter((day): day is number => typeof day === "number")
          : [],
        start: text(hours.start) ?? "",
        end: text(hours.end) ?? "",
        days_off: Array.isArray(hours.days_off)
          ? hours.days_off.filter(
              (day): day is string => typeof day === "string",
            )
          : [],
      },
      first_call_minutes: count(basis.first_call_minutes),
      first_call_set: basis.first_call_set === true,
      grace_minutes: count(basis.grace_minutes),
      quiet_days: count(basis.quiet_days),
      routine_tries: maybe(basis.routine_tries),
      value: maybe(basis.value),
      value_from:
        (["own", "typical"] as const).find(
          (from) => from === basis.value_from,
        ) ?? null,
      value_deals: count(basis.value_deals),
      ...(basis.value_low && basis.value_high
        ? {
            value_low: count(basis.value_low),
            value_high: count(basis.value_high),
          }
        : {}),
      value_stays: basis.value_stays === true,
      value_earned: basis.value_earned === true,
      cut: basis.cut === true,
    },
  };
}

export function parseLeakageLeads(value: unknown): LeakageLeads {
  const raw = record(value);
  const leads = list(raw.leads).flatMap((item): LeakageLead[] => {
    const id = text(item.lead_id);
    return id
      ? [
          {
            lead_id: id,
            name: text(item.name) ?? "Lead",
            course: text(item.course),
            source: text(item.source) ?? "",
            arrived_at: when(item.arrived_at) ?? "",
            counts_from: when(item.counts_from),
            person_id: text(item.person_id),
            at: when(item.at),
            figure: maybe(item.figure),
            counted: item.counted === true,
            result: oneOf(item.result, RESULTS, "open"),
            result_at: when(item.result_at),
            lost_reason: text(item.lost_reason),
            amount: maybe(item.amount),
            submission_id: text(item.submission_id),
            quote: text(item.quote),
            start_ms: maybe(item.start_ms),
            end_ms: maybe(item.end_ms),
          },
        ]
      : [];
  });
  return {
    schema: "lead-desk/1",
    key: text(raw.key) ?? "",
    total: maybe(raw.total) ?? leads.length,
    leads,
    people: some(list(raw.people).map(person)),
    next: maybe(raw.next),
  };
}

/* ---------- Reads ---------- */

/** What an earlier build kept is not read by this one. */
const KEPT = "leakage:1";
/** The report as it opens, with no filter on (shell/ahead-steps.ts reads it
 *  before the page is opened). */
export const KEPT_LEAKAGE = `${KEPT}:`;
/** How often the rules changed in this visit: what was kept under the old ones
 *  is not shown again. */
let rules = 0;

export type LeakageRead = {
  /** Never another filter's: null until these filters have an answer. */
  report: LeakageReport | null;
  /** This read failed. A report still on screen is the last one that worked. */
  failed: boolean;
  /** From when `report` is, once its new read failed. */
  before: number | null;
  /** A read is under way. */
  busy: boolean;
  /** Only owners and managers see it, and this person is neither. */
  denied: boolean;
  /** This company has nobody by the person asked for. */
  unknown: boolean;
  again: () => void;
};

/** The company's rules were changed on this screen: what shows is read again. */
function useRulesChanged(readAgain: () => void) {
  const latest = useRef(readAgain);
  useEffect(() => {
    latest.current = readAgain;
  });
  useEffect(() => {
    const changed = () => latest.current();
    window.addEventListener(LEAKAGE_CHANGED, changed);
    return () => window.removeEventListener(LEAKAGE_CHANGED, changed);
  }, []);
}

export function useLeakage(filters: LeakageFilterValues): LeakageRead {
  const access = useWorkspaceAccess();
  const owner = identityOf(access?.context);
  const query = leakageQuery(filters);
  const name = `${KEPT}:${query}`;
  const keptAs = rules ? `${name}:${rules}` : name;
  const since = useKeptSince<unknown>(owner, keptAs);
  const kept = since?.value ?? null;
  const [round, setRound] = useState(0);
  const asked = JSON.stringify([owner, query, round]);
  const [answer, setAnswer] = useState<{
    key: string;
    asked: string;
    report: LeakageReport | null;
    /** When that report was read. */
    at: number;
    status: number | null;
  } | null>(null);
  useEffect(() => {
    if (!owner) return;
    const controller = new AbortController();
    readReport(
      (signal) =>
        deskRequest<unknown>(`/leakage${query ? `?${query}` : ""}`, { signal }),
      controller.signal,
    ).then(
      (value) => {
        if (controller.signal.aborted) return;
        keepData(owner, keptAs, value);
        setAnswer({
          key: name,
          asked,
          report: parseLeakage(value),
          at: Date.now(),
          status: 200,
        });
      },
      (error: { status?: number }) => {
        if (controller.signal.aborted) return;
        refusedKept(owner, keptAs, error);
        setAnswer((last) => ({
          key: name,
          asked,
          report: last?.key === name ? last.report : null,
          at: last?.key === name ? last.at : 0,
          status: error?.status ?? 0,
        }));
      },
    );
    return () => controller.abort();
  }, [asked, keptAs, name, owner, query]);
  const again = () => setRound((value) => value + 1);
  // What shows stays until the numbers by the new rules are here.
  useRulesChanged(() => {
    rules += 1;
    again();
  });
  const mine = answer?.key === name ? answer : null;
  const last = useMemo(() => {
    try {
      return kept ? parseLeakage(kept) : null;
    } catch {
      // Damaged: the page opens as if nothing were kept.
      return null;
    }
  }, [kept]);
  const settled = answer?.asked === asked;
  const denied = settled && answer?.status === 403;
  const report = denied ? null : (mine?.report ?? last);
  const failed = settled && answer?.status !== 200;
  return {
    report,
    failed,
    // It stands while they are read again, too.
    before:
      mine && mine.status !== 200 && report
        ? mine.report
          ? mine.at
          : (since?.at ?? null)
        : null,
    busy: !settled,
    denied,
    unknown: settled && answer?.status === 404 && filters.person !== null,
    again,
  };
}

const NONE: LeakageLeads[] = [];

export type LeakageLeadsRead = {
  leads: LeakageLead[];
  total: number | null;
  people: LeakagePerson[];
  /** There are more than these. */
  more: boolean;
  loadMore: () => void;
  failed: boolean;
  busy: boolean;
  again: () => void;
};

/** The leads behind one number: the ones it counts, and no others. */
export function useLeakageLeads(
  key: string,
  of: "affected" | "compared" | "now",
  filters: LeakageFilterValues,
): LeakageLeadsRead {
  const access = useWorkspaceAccess();
  const owner = identityOf(access?.context);
  const query = leakageQuery(filters, { key, group: of });
  const name = JSON.stringify([owner, query]);
  const [round, setRound] = useState(0);
  const [read, setRead] = useState<{
    name: string;
    pages: LeakageLeads[];
    failed: boolean;
    busy: boolean;
  } | null>(null);
  // The first page as it stood last under these rules.
  const {
    last: kept,
    keep,
    refused,
  } = useLastAnswer<unknown>(
    key ? `${KEPT}:leads:${rules}:${query}` : null,
    (value) => !!parseLeakageLeads(value),
  );
  const last = useMemo(() => (kept ? [parseLeakageLeads(kept)] : NONE), [kept]);
  const [gone, setGone] = useState<string | null>(null);
  const live = useRef<AbortController | null>(null);
  const load = useCallback(
    (before: LeakageLeads[]) => {
      const after = before.at(-1)?.next ?? null;
      const controller = new AbortController();
      live.current?.abort();
      live.current = controller;
      readReport(
        (signal) =>
          deskRequest<unknown>(
            `/leakage/leads?${query}${after === null ? "" : `&after=${after}`}`,
            { signal },
          ),
        controller.signal,
      ).then(
        (value) => {
          if (controller.signal.aborted) return;
          if (!before.length) keep(value);
          setRead({
            name,
            pages: [...before, parseLeakageLeads(value)],
            failed: false,
            busy: false,
          });
        },
        (error: unknown) => {
          if (controller.signal.aborted) return;
          if (refused(error)) setGone(name);
          setRead({ name, pages: before, failed: true, busy: false });
        },
      );
    },
    [name, query, keep, refused],
  );
  useEffect(() => {
    if (!owner || !key) return;
    load([]);
    return () => live.current?.abort();
  }, [key, load, owner, round]);
  // The leads that show stay until those of the new rules are here.
  useRulesChanged(() => {
    setRead((last) => last && { ...last, busy: true, failed: false });
    setRound((value) => value + 1);
  });
  const mine = read?.name === name ? read : null;
  const pages = mine?.pages.length ? mine.pages : gone === name ? NONE : last;
  const seen = useMemo(() => {
    // A lead that moved between two pages is listed once.
    const byId = new Map<string, LeakageLead>();
    for (const page of pages)
      for (const lead of page.leads)
        if (!byId.has(lead.lead_id)) byId.set(lead.lead_id, lead);
    return [...byId.values()];
  }, [pages]);
  const next = pages.at(-1)?.next ?? null;
  return {
    leads: seen,
    total: pages[0]?.total ?? null,
    people: pages[0]?.people ?? [],
    more: next !== null,
    loadMore: () => {
      if (next === null || !mine || mine.busy) return;
      setRead({ ...mine, busy: true, failed: false });
      load(mine.pages);
    },
    failed: mine?.failed ?? false,
    busy: mine?.busy ?? true,
    again: () => {
      if (mine?.pages.length) {
        setRead({ ...mine, busy: true, failed: false });
        load(mine.pages);
      } else {
        setRead(null);
        setRound((value) => value + 1);
      }
    },
  };
}

/** The server's own order, those with an amount before those without one. */
export const inOrder = (reasons: readonly LeakageReason[]): LeakageReason[] => [
  ...reasons.filter((item) => item.amount !== null),
  ...reasons.filter((item) => item.amount === null),
];

/* ---------- How a figure is said ---------- */

const WHOLE = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });

/** "₹11.2 L", for a list and a headline. */
export const money = (amount: number) => inr(Math.round(amount));
/** "₹11,17,140", for a calculation that is checked by hand. */
export const fullMoney = (amount: number) =>
  `₹${WHOLE.format(Math.round(amount))}`;
export const wholeNumber = (value: number) => WHOLE.format(value);
export const leadsText = (leads: number) =>
  `${WHOLE.format(leads)} ${leads === 1 ? "lead" : "leads"}`;

/** "35", and "1.4" while it is less than ten. */
export const salesWords = (sales: number) => {
  const shown = sales < 10 ? Number(sales.toFixed(1)) : Math.round(sales);
  return `${WHOLE.format(shown) === "0" ? shown : shown.toLocaleString("en-IN")} more ${shown === 1 ? "sale" : "sales"}`;
};

/** How many of a hundred bought: "5.0". */
export const outOf100 = (rate: number) => rate.toFixed(1);

/** A reason's usual figure in its own unit, or null where it has none. */
export function figureText(
  reason: Pick<LeakageReason, "figure" | "figure_kind">,
  /** The minutes a work day has: a long wait is said in work days. */
  workDay?: number,
): string | null {
  const { figure, figure_kind: kind } = reason;
  if (figure === null || kind === null) return null;
  const whole = Math.round(figure);
  if (kind === "minutes") return waitWords(figure, workDay);
  if (kind === "days")
    return `${WHOLE.format(whole)} ${whole === 1 ? "day" : "days"}`;
  if (kind === "calls")
    return `${WHOLE.format(whole)} ${whole === 1 ? "call" : "calls"}`;
  return `${Number(figure.toFixed(1))} of 5`;
}

/** How long ago, in one part: "17 days", "3 months". */
export function agoWords(iso: string | null, now: string): string | null {
  if (!iso) return null;
  const minutes = (Date.parse(now) - Date.parse(iso)) / 60_000;
  if (!Number.isFinite(minutes) || minutes < 0) return null;
  if (minutes < 60) return `${Math.max(1, Math.round(minutes))} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h`;
  const days = Math.round(minutes / 1440);
  if (days < 60) return `${days} ${days === 1 ? "day" : "days"}`;
  return `${Math.round(days / 30.4)} months`;
}
