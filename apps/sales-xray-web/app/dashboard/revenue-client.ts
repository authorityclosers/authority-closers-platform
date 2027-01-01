/**
 * Revenue targets (owner meeting, 28 Oct 2026; Dipak's idea): a Won deal says what
 * it was worth, each month has the organisation's and each seller's target, and
 * the server works out what it takes to reach the rest. It is the customer's own
 * revenue: our own plan prices never appear here.
 */

import { commandId, deskJson, deskRequest } from "../leads/leads-client";

export type RevenueNeeds = {
  wins: number;
  meetings: number;
  interested: number;
  connected: number;
  calls: number;
  calls_per_day: number;
  working_days_left: number;
  average_deal: number;
  /** Typical rates or the typical deal stood in: too few deals or calls yet. */
  estimate: boolean;
};

export type SellerRevenue = {
  person_id: string;
  name: string;
  target: number | null;
  target_source: "own" | "split" | null;
  won: number;
  deals: number;
  amount_not_set: number;
};

export type Revenue = {
  scope: "mine" | "team";
  month: string;
  currency: string;
  /** How much of the month has gone, 0 to 1. */
  month_gone: number;
  target: number | null;
  target_source: "own" | "split" | "organisation" | "sellers" | null;
  won: number;
  deals: number;
  amount_not_set: number;
  needs: RevenueNeeds | null;
  sellers: SellerRevenue[];
};

export type OneSale = {
  /** Null: nothing is known, and an estimate says that its amount is a guess. */
  amount: number | null;
  /** The average of its own last sales, or of the few it has; or as typed. */
  source: "own" | "few" | "typed" | null;
  /** How many sales the average is of. */
  sales: number;
  /** Whether an amount typed now would count. */
  can_type: boolean;
  /** What was typed counts for good, however many sales there are. */
  stays: boolean;
  /** One sale is worth what the company earns on it, not the price of what it
   *  sold. */
  earned?: boolean;
  /** The sales lie far apart: the lowest and the highest; `amount` is the
   *  middle one. */
  low?: number;
  high?: number;
};

/** From so many pieces on, each costs this much. */
export type PriceStep = { from: number; price: number };

export type RevenueTargets = {
  month: string;
  currency: string;
  organisation: number | null;
  sellers: {
    person_id: string;
    name: string;
    own: number | null;
    split: number | null;
  }[];
  sellers_set_own: boolean;
  typical_deal: number | null;
  /** What one sale is worth in every estimate. Left out by a server that does
   *  not say it yet. */
  one_sale?: OneSale;
  /** Leads of 100 that buy, as the workspace set it; null: the usual 5. Left
   *  out by a server that does not keep it yet. */
  wins_in_100?: number | null;
  /** The company's prices, where one is not enough. */
  prices?: PriceStep[];
  revision: number;
  can_manage: boolean;
};

export type RevenueBreakdown = {
  days: number;
  currency: string;
  won: number;
  deals: number;
  amount_not_set: number;
  by_seller: { key: string; label: string; won: number; deals: number }[];
  by_side: { key: string; label: string; won: number; deals: number }[];
};

export function readRevenue(scope: "mine" | "team", signal?: AbortSignal) {
  return deskRequest<Revenue>(`/revenue?scope=${scope}`, { signal });
}

export function readRevenueTargets(month?: string, signal?: AbortSignal) {
  return deskRequest<RevenueTargets>(
    month ? `/revenue/targets?month=${month}` : "/revenue/targets",
    { signal },
  );
}

/** Said on the window when a target or a revenue setting is saved here: every revenue
 *  bar on screen reads again (phone personas, 31 Oct 2026: Team Home kept no bar after
 *  the team's target was set). */
export const REVENUE_CHANGED = "sx-revenue-changed";

function changed<T>(saved: T): T {
  if (typeof window !== "undefined")
    window.dispatchEvent(new Event(REVENUE_CHANGED));
  return saved;
}

export function saveRevenueTargets(
  month: string,
  change: {
    organisation?: number;
    sellers?: { person_id: string; amount: number }[];
  },
  command = commandId(),
) {
  return deskRequest<RevenueTargets>(
    "/revenue/targets",
    deskJson("PUT", { command_id: command, month, ...change }),
  ).then(changed);
}

export function saveRevenueSettings(
  expectedRevision: number,
  sellersSetOwn: boolean,
  typicalDeal: number | null,
  /** Left out: it stays as it is. */
  winsInHundred?: number,
) {
  return deskRequest<RevenueTargets>(
    "/revenue/settings",
    deskJson("PUT", {
      expected_revision: expectedRevision,
      sellers_set_own: sellersSetOwn,
      typical_deal: typicalDeal,
      ...(winsInHundred === undefined ? {} : { wins_in_100: winsInHundred }),
    }),
  ).then(changed);
}

/** The whole price list each time; an empty one is one price for all. */
export function savePrices(expectedRevision: number, prices: PriceStep[]) {
  return deskRequest<RevenueTargets>(
    "/revenue/prices",
    deskJson("PUT", { expected_revision: expectedRevision, prices }),
  ).then(changed);
}

export function readRevenueBreakdown(days: 7 | 30 | 90, signal?: AbortSignal) {
  return deskRequest<RevenueBreakdown>(`/revenue/breakdown?days=${days}`, {
    signal,
  });
}

const WHOLE = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });

/** "₹45,000", "₹5 L", "₹1.2 Cr": short enough for a chip or a bar. */
export function inr(value: number): string {
  const short = (amount: number, unit: string) =>
    `₹${Number(amount.toFixed(amount >= 100 ? 0 : 1))} ${unit}`;
  if (value >= 10_000_000) return short(value / 10_000_000, "Cr");
  // 99.96 L would say "₹100 L".
  if (value >= 9_995_000) return "₹1 Cr";
  if (value >= 100_000) return short(value / 100_000, "L");
  return `₹${WHOLE.format(value)}`;
}

/** The month's name, India time: "October". */
export function monthName(month: string): string {
  return new Intl.DateTimeFormat("en-IN", {
    month: "long",
    timeZone: "Asia/Kolkata",
  }).format(new Date(`${month}T12:00:00+05:30`));
}
