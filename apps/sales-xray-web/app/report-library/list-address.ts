/**
 * The calls list as its address says it: the view, the search and the filters,
 * the rows they hold and in which order. A report reads the same address to
 * know the call before and after it, and where Back leads (session only).
 */
import { CALLS_PATH } from "../analysis-routes";
import {
  completeRange,
  isDay,
  isLeadTypeFilter,
  isSeller,
  newestFirst,
  visibleReports,
  type ReportQuery,
  type ReportRow,
} from "./report-filter";

/** The switch: every call, the ones waiting on you, the ones with a report. */
export type Tab = "all" | "review" | "ready";

/** The filters a list address carries (tab=all&q=…&type=…&seller=…&from=…&to=…). */
export function filtersFromAddress(params: URLSearchParams): ReportQuery {
  const type = params.get("type");
  const from = params.get("from");
  const to = params.get("to");
  const seller = params.get("seller");
  const range = completeRange(isDay(from) ? from : null, isDay(to) ? to : null);
  return {
    query: params.get("q") ?? "",
    leadType: isLeadTypeFilter(type) ? type : null,
    from: range?.from ?? null,
    to: range?.to ?? null,
    ...(isSeller(seller) ? { seller } : {}),
  };
}

export function tabFromAddress(params: URLSearchParams): Tab {
  const tab = params.get("tab");
  // Reports has one view and two addresses: the switch wrote "reports".
  if (tab === "reports") return "ready";
  return tab === "review" || tab === "ready" ? tab : "all";
}

/** The list's address for this view and these filters, other keys kept. */
export function listAddress(
  current: URLSearchParams,
  tab: Tab,
  filters: ReportQuery,
): string {
  const next = new URLSearchParams(current);
  for (const key of ["tab", "q", "type", "seller", "from", "to"])
    next.delete(key);
  if (tab !== "all") next.set("tab", tab);
  if (filters.query) next.set("q", filters.query);
  if (filters.leadType) next.set("type", filters.leadType);
  if (filters.seller) next.set("seller", filters.seller);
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
  if (tab === "ready") return rows.filter((row) => row.ready);
  return [...rows];
}

const RETURN_KEY = "sx.reports.return";
const OPENED_KEY = "sx.reports.opened";

/** The list a report was opened from, for its way back (session only). */
export function rememberReturn(address: string, id?: string) {
  try {
    sessionStorage.setItem(RETURN_KEY, address);
    if (id) sessionStorage.setItem(OPENED_KEY, id);
    else sessionStorage.removeItem(OPENED_KEY);
  } catch {
    /* no storage: Back still returns through history */
  }
}

/** The list this call was opened from; every call when it came another way. */
export function returnAddress(id: string): string {
  try {
    const address = sessionStorage.getItem(RETURN_KEY);
    if (
      address?.startsWith(CALLS_PATH) &&
      sessionStorage.getItem(OPENED_KEY) === id
    )
      return address;
  } catch {
    /* no storage */
  }
  return CALLS_PATH;
}

/** The report just left for its list, for a few seconds. */
let lastRead: { id: string; at: number } | null = null;
const LAST_READ_MS = 10_000;

/** A report is left for its list: the list opens at that call again. */
export function leaveForList(id: string) {
  lastRead = { id, at: Date.now() };
}

/** Whether this is the call that was just read; true once. */
export function takeLastRead(id: string): boolean {
  if (lastRead?.id !== id) return false;
  const fresh = Date.now() - lastRead.at < LAST_READ_MS;
  lastRead = null;
  return fresh;
}

/** Where an opened call stands among the reports of its list. */
export type CallPlace = Readonly<{
  /** The report above it in the list, and the one under it. */
  previous: ReportRow | null;
  next: ReportRow | null;
  /** 1 for the first. */
  at: number;
  total: number;
}>;

/**
 * The list at this address, in its own order, as a report beside it shows it.
 * A call without a report is passed over: there is nothing to read there yet.
 */
export function callsAt(
  rows: readonly ReportRow[],
  id: string,
  address: string,
): ReportRow[] {
  const params = new URLSearchParams(address.split("?")[1] ?? "");
  return visibleReports(
    rowsForTab(newestFirst(rows), tabFromAddress(params)),
    filtersFromAddress(params),
  ).filter((row) => row.ready || row.id === id);
}

/**
 * The call's place in the list at this address, in the list's own order. A
 * call without a report is passed over: there is nothing to read there yet.
 * Null when the list does not hold the call.
 */
export function placeInList(
  rows: readonly ReportRow[],
  id: string,
  address: string,
): CallPlace | null {
  const listed = callsAt(rows, id, address);
  const index = listed.findIndex((row) => row.id === id);
  if (index < 0) return null;
  return {
    previous: listed[index - 1] ?? null,
    next: listed[index + 1] ?? null,
    at: index + 1,
    total: listed.length,
  };
}
