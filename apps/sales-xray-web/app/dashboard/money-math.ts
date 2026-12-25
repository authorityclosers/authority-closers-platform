/**
 * The sum behind "Money in your leads" (money-card.tsx): leads counted from the
 * company's own list, times two values that are an estimate. Every part shown on
 * screen is a part of this one sum, so what is written adds up to the figure.
 */
import { inr, type RevenueTargets } from "./revenue-client";

const WHOLE = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });

/** 5 of every 100 leads buy, until the workspace says otherwise. */
export const DEFAULT_WINS = 5;
/** ₹1 lakh a win while nothing of the workspace's own is known: a guess, and
 *  every sum with it says so (`dealOf`). */
export const DEFAULT_DEAL = 100_000;

/** What one win is worth in the estimate, the same as in the month's target and
 *  the leakage report, and where that comes from in a few words. */
export function dealOf(
  targets: Pick<RevenueTargets, "typical_deal" | "one_sale"> | null | undefined,
): { deal: number; from: string; guess: boolean; canType: boolean } {
  const known = targets?.one_sale;
  const deal = known ? known.amount : targets?.typical_deal;
  if (!deal || deal <= 0)
    return {
      deal: DEFAULT_DEAL,
      from: "Our guess",
      guess: true,
      canType: true,
    };
  const averaged = known?.source === "own" || known?.source === "few";
  return {
    deal,
    from: averaged
      ? `Average of your last ${WHOLE.format(known.sales)} sales`
      : known?.earned
        ? "What you earn on one sale"
        : "Your usual sale",
    guess: false,
    canType: known?.can_type ?? true,
  };
}

/** The team's leads by stage: all of them, and those past their next step. */
export type LeadCounts = {
  all: Record<string, number>;
  late: Record<string, number>;
  /** Test leads are out of `all`, and so out of the lists it opens (the late
   *  ones never had any). An older server counts them in and shows them. */
  noTest?: boolean;
};

export type Money = {
  /** Rupees one win is worth in the estimate. */
  deal: number;
  /** How many of 100 leads buy in the estimate. */
  wins: number;
  noTest: boolean;
  slipping: {
    worth: number;
    leads: number;
    notConnected: number;
    late: number;
    /** Not connected and late: in both lists, counted once. */
    both: number;
  };
  coming: {
    worth: number;
    leads: number;
    interested: number;
    followUp: number;
    /** Those of the two that are late: they count as slipping. */
    late: number;
  };
};

/** Both figures from the team's leads and the estimate, each lead once. */
export function moneyIn(
  { all, late, noTest = false }: LeadCounts,
  typicalDeal?: number | null,
  winsInHundred?: number | null,
): Money {
  const count = (from: Record<string, number>, key: string) =>
    Math.max(0, from[key] ?? 0);
  // A late lead of a stage is one of that stage's leads.
  const lateOf = (key: string) => Math.min(count(late, key), count(all, key));
  const deal = typicalDeal && typicalDeal > 0 ? typicalDeal : DEFAULT_DEAL;
  const wins =
    winsInHundred && winsInHundred > 0 ? winsInHundred : DEFAULT_WINS;
  const worth = (leads: number) => Math.round((leads * wins * deal) / 100);
  const lateAll = Object.keys(late).reduce(
    (sum, key) => sum + count(late, key),
    0,
  );
  const notConnected = count(all, "not_connected");
  const both = lateOf("not_connected");
  const interested = count(all, "interested");
  const followUp = count(all, "follow_up");
  const lateComing = lateOf("interested") + lateOf("follow_up");
  const slipping = lateAll + notConnected - both;
  const coming = interested + followUp - lateComing;
  return {
    deal,
    wins,
    noTest,
    slipping: {
      worth: worth(slipping),
      leads: slipping,
      notConnected,
      late: lateAll,
      both,
    },
    coming: {
      worth: worth(coming),
      leads: coming,
      interested,
      followUp,
      late: lateComing,
    },
  };
}

const LAKH = 100_000;
const CRORE = 10_000_000;

/** Whole rupees: "₹2,13,750". */
export const rupees = (value: number) => `₹${WHOLE.format(value)}`;

/** The headline: "₹2.85 L", "₹45,000", "₹1.25 Cr". Two places, so a sum of
 *  leads at ₹1 lakh a win is the figure itself, not one near it. */
export function amount(value: number): string {
  const unit = value >= CRORE ? CRORE : value >= LAKH ? LAKH : 0;
  if (!unit || value >= 100 * CRORE) return inr(value);
  // 99.996 L would say "₹100 L".
  const short = Number((value / unit).toFixed(2));
  if (unit === LAKH && short >= 100) return "₹1 Cr";
  return `₹${short} ${unit === CRORE ? "Cr" : "L"}`;
}

/** The headline's short form is the amount to the rupee. */
export function isExact(value: number): boolean {
  if (value < LAKH) return true;
  if (value >= 100 * CRORE) return false;
  return value % ((value >= CRORE ? CRORE : LAKH) / 100) === 0;
}

/** An amount inside the sum, never rounded: "₹1.25 L", "₹1,23,456". */
export const exactly = (value: number) =>
  isExact(value) ? amount(value) : rupees(value);

/** Why nothing stands under Can still come. */
export function noneComing({ interested, followUp }: Money["coming"]): string {
  const all = interested + followUp;
  if (!all) return "No lead is Interested or in Follow-up yet.";
  const kind = !followUp ? "interested " : !interested ? "follow-up " : "";
  if (all === 1)
    return `Your one ${kind}lead is late, so it counts under Slipping away.`;
  const who = all === 2 ? "Both" : `All ${WHOLE.format(all)}`;
  return `${who} ${kind}leads are late, so they count under Slipping away.`;
}
