/**
 * Campaigns and "Is tracking working?", read from lead_desk/ads_http.py. The
 * server counts and judges; here its answers become words.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { call } from "../leads/journey/journey-client";
import { LeadsError } from "../leads/leads-client";

export { CAMPAIGNS_HREF, TRACKING_HREF } from "./campaigns-href";
export const GOOGLE_START = "/v1/lead-desk/google/connect-campaigns";
export const META_START = "/v1/lead-desk/meta/connect";

export type Platform = "meta" | "google";
export type Days = 7 | 30;
export type Money = { currency: string; amount: number };

export type Numbers = {
  leads: number;
  good: number;
  sales: number;
  untouched: number;
  perLead: number | null;
  perGood: number | null;
  perSale: number | null;
};

export type CampaignView = Numbers & {
  key: string;
  platform: Platform;
  name: string;
  spend: Money;
};

export type PlatformView = Numbers & {
  platform: Platform;
  state: "off" | "connect" | "choose" | "on";
  account: string | null;
  spend: Money[];
  readAt: string | null;
  problem: string | null;
  /** Leads from its ads that no campaign could be named for. */
  unnamed: number;
  teaches: boolean;
};

export type AdviceKind =
  | "nothing"
  | "early"
  | "waiting"
  | "none_good"
  | "one"
  | "even"
  | "choose";

export type Advice = {
  kind: AdviceKind;
  stop: string | null;
  feed: string | null;
  leads: number;
  good: number;
  untouched: number;
  needed: number;
};

export type Board = {
  days: Days;
  advice: Advice;
  currency: string | null;
  platforms: PlatformView[];
  campaigns: CampaignView[];
};

export type RowKey = "pixel" | "website" | "forms" | "conversions" | "google";

export type Repair = {
  kind: "open" | "pixel" | "use_pixel" | "google" | "meta";
  label: string;
  href: string | null;
  value: string | null;
};

export type TestOffer = {
  kind: "open_site" | "website" | "forms" | "conversions" | "google";
  label: string;
  value: string | null;
  code: string | null;
  note: string;
};

export type TrackingRow = {
  key: RowKey;
  name: string;
  state: "working" | "fault" | "quiet" | "off";
  words: string;
  lastAt: string | null;
  seenBy: string | null;
  fault: string | null;
  repair: Repair | null;
  test: TestOffer | null;
  tested: { at: string; ok: boolean; words: string } | null;
};

export type Tracking = {
  rows: TrackingRow[];
  pixel: string | null;
  dataset: string | null;
  datasetName: string | null;
  sites: number;
  metaConnected: boolean;
  checkedAt: string | null;
};

export type TestSent = {
  ok: boolean;
  waiting: boolean;
  words: string;
  testId: string | null;
  leadId: string | null;
};

export type GoogleAccount = {
  customerId: string;
  name: string;
  active: boolean;
  test: boolean;
};

export const NAMES: Record<Platform, string> = {
  meta: "Meta",
  google: "Google",
};

/** Whole numbers the Indian way: 1,20,000. */
export const count = (value: number) => value.toLocaleString("en-IN");

/** "₹1,24,500", or "₹12.4 L" where there is little room. Whole units. */
export function rupees(money: Money, short = false): string {
  const { amount, currency } = money;
  try {
    if (short && currency === "INR" && amount >= 1_00_000) {
      const crore = amount >= 1_00_00_000;
      const value = amount / (crore ? 1_00_00_000 : 1_00_000);
      return `₹${value.toLocaleString("en-IN", {
        maximumFractionDigits: value >= 100 ? 1 : 2,
      })} ${crore ? "Cr" : "L"}`;
    }
    return new Intl.NumberFormat("en-IN", {
      style: "currency",
      currency,
      maximumFractionDigits: 0,
    }).format(amount);
  } catch {
    return `${currency} ${Math.round(amount)}`;
  }
}

const many = (value: number, one: string, more = `${one}s`) =>
  `${value ? count(value) : "no"} ${value === 1 ? one : more}`;

/** "₹9,000 brought 60 leads, 2 good, no sales". People can also call or write
 *  after an ad, so none seen is said as none seen. */
export const campaignLine = (item: CampaignView) =>
  item.leads
    ? `${rupees(item.spend)} brought ${many(item.leads, "lead")}, ${
        item.good ? count(item.good) : "none"
      } good, ${many(item.sales, "sale")}`
    : `${rupees(item.spend)} spent, no lead seen here`;

export type Said = {
  /** Said first and largest; a part may carry a tone of its own. */
  title: { text: string; tone?: "stop" | "feed"; fact?: string }[];
  note: string | null;
  link?: { href: string; label: string };
};

/** The page's one sentence. It says what to stop only when the server's
 *  arithmetic can carry it (lead_desk/ad_advice.py). */
export function sentence(board: Board): Said {
  const { advice, campaigns, platforms } = board;
  const find = (key: string | null) =>
    key ? campaigns.find((item) => item.key === key) : undefined;
  const spent = campaigns
    .filter((item) => item.spend.currency === board.currency)
    .reduce((sum, item) => sum + item.spend.amount, 0);
  const all = board.currency
    ? rupees({ currency: board.currency, amount: spent })
    : null;
  const each = advice.good
    ? rupees({
        currency: board.currency ?? "INR",
        amount: spent / advice.good,
      })
    : null;
  switch (advice.kind) {
    case "choose": {
      const stop = find(advice.stop);
      const feed = find(advice.feed);
      const brought = (item: CampaignView) =>
        `${rupees(item.spend)} brought ${many(item.good, "good lead")}.`;
      return {
        title: [
          ...(stop
            ? [
                {
                  text: `Stop ${stop.name}.`,
                  tone: "stop" as const,
                  fact: brought(stop),
                },
              ]
            : []),
          ...(feed
            ? [
                {
                  text: `Give ${feed.name} more.`,
                  tone: "feed" as const,
                  fact: brought(feed),
                },
              ]
            : []),
        ],
        note: null,
      };
    }
    case "even":
      return {
        title: [{ text: "Keep them all running." }],
        note: `A good lead costs ${each}. No campaign is clearly better or worse.`,
      };
    case "one":
      return {
        title: [{ text: `${each} for a good lead.` }],
        note: "One campaign spends nearly all the money, so there is nothing to compare it with.",
      };
    case "waiting":
      return {
        title: [
          {
            text: `${count(advice.untouched)} of ${count(advice.leads)} leads wait for a first call.`,
          },
        ],
        note: "Call them first. Then you'll see which ad is good.",
        link: {
          href: "/leads?view=to_call&contact=never&side=inbound",
          label: "Call them",
        },
      };
    case "none_good":
      return {
        title: [{ text: `${all} spent, no good lead yet.`, tone: "stop" }],
        note: `${count(advice.leads)} leads came and were called. Change the ad or its form before you spend more.`,
      };
    case "early":
      return {
        title: [{ text: `${all} spent, ${many(advice.good, "good lead")}.` }],
        note: `${many(advice.needed, "more good lead")} and your ads can be compared.`,
      };
    default:
      return platforms.some((item) => item.state === "on")
        ? {
            title: [{ text: `No ad money in ${board.days} days.` }],
            note: platforms.every((item) => item.state !== "on" || item.readAt)
              ? null
              : "What your ads cost is read within the hour.",
          }
        : {
            title: [{ text: "Which ad brings customers?" }],
            note: "Connect your ads once. The answer comes from your own leads.",
          };
  }
}

/** The answer to "Is tracking working?", on its page and on the way to it. */
export function headline(view: Tracking): {
  title: string;
  tone: "good" | "fault" | "quiet";
} {
  const faults = view.rows.filter((row) => row.state === "fault").length;
  if (faults)
    return {
      title: `${faults} ${faults === 1 ? "thing" : "things"} to put right`,
      tone: "fault",
    };
  const working = view.rows.filter((row) => row.state === "working").length;
  if (working) return { title: "Yes, it works", tone: "good" };
  return view.rows.some((row) => row.state === "quiet")
    ? { title: "Ready, nothing heard yet", tone: "quiet" }
    : { title: "Nothing is connected yet", tone: "quiet" };
}

/* ---------- Reads ---------- */

function boardFrom(raw: unknown): Board {
  const body = raw as Partial<Board> | null;
  if (
    !body?.advice ||
    !Array.isArray(body.platforms) ||
    !Array.isArray(body.campaigns)
  )
    throw new LeadsError("Campaigns didn't load. Try again.", 0);
  return body as Board;
}

function trackingFrom(raw: unknown): Tracking {
  const body = raw as Partial<Tracking> | null;
  if (!body || !Array.isArray(body.rows))
    throw new LeadsError("Tracking didn't load. Try again.", 0);
  return body as Tracking;
}

const post = (body?: unknown): RequestInit => ({
  method: "POST",
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

export const readBoard = (days: Days) =>
  call<unknown>(`/campaigns?days=${days}`).then(boardFrom);
export const refreshBoard = (days: Days) =>
  call<unknown>(`/campaigns/refresh?days=${days}`, post()).then(boardFrom);
export const readTracking = () => call<unknown>("/tracking").then(trackingFrom);
export const checkTracking = () =>
  call<unknown>("/tracking/check", post()).then(trackingFrom);
export const savePixel = (pixel: string | null, everywhere = false) =>
  call<unknown>("/tracking/pixel", {
    method: "PUT",
    body: JSON.stringify({ pixel, everywhere }),
  }).then(trackingFrom);
export const sendTest = (
  what: "website" | "forms" | "conversions" | "google",
  body: { code?: string; siteId?: string } = {},
) => call<TestSent>(`/tracking/tests/${what}`, post(body));
/** Where a lead form's test lead is by now (connected_apps_http.py). */
export const readTest = (testId: string) =>
  call<{ status: "waiting" | "passed" | "failed"; words: string }>(
    `/integrations/tests/${encodeURIComponent(testId)}`,
  );
export const readPixels = () =>
  call<{ datasets: { id: string; name: string }[] }>("/meta/datasets").then(
    (found) => found.datasets,
  );
export const readGoogleAccounts = () =>
  call<{ configured: boolean; accounts: GoogleAccount[] }>("/google/status");

/** The whole of connecting Google Ads: its leads come in, stages go back, and
 *  what it costs is read. Each step can be done again, so a second try after a
 *  fault goes on where it stopped. */
export async function startGoogle(
  account: GoogleAccount,
  days: Days,
): Promise<Board> {
  await call(`/google/accounts/${account.customerId}`, post());
  await call("/journey/ads/google_ads", {
    method: "PUT",
    body: JSON.stringify({
      destinationId: account.customerId,
      destinationName: account.name || account.customerId,
      on: true,
      consent: true,
    }),
  });
  return refreshBoard(days);
}

/** One read that keeps what it showed while it reads again. ``onKept``: it
 *  failed, and this is what stays on screen. */
export function useRead<T>(
  read: () => Promise<T>,
  key: string,
  onKept?: (kept: T) => void,
) {
  const [data, setData] = useState<T | null>(null);
  // Which read failed: another one's failure says nothing about this one.
  const [failedAt, setFailedAt] = useState<string | null>(null);
  const latest = useRef(0);
  const kept = useRef<T | null>(null);
  const reading = useRef({ read, key, onKept });
  useEffect(() => {
    reading.current = { read, key, onKept };
  });
  const load = useCallback(() => {
    const mine = ++latest.current;
    const asked = reading.current;
    return asked.read().then(
      (found) => {
        if (mine !== latest.current) return;
        setFailedAt(null);
        kept.current = found;
        setData(found);
      },
      () => {
        if (mine !== latest.current) return;
        setFailedAt(asked.key);
        if (kept.current !== null) asked.onKept?.(kept.current);
      },
    );
  }, []);
  useEffect(() => {
    void load();
    return () => {
      latest.current += 1;
    };
  }, [load, key]);
  /** What a change answered: newer than any read still on its way. */
  const put = useCallback((next: T) => {
    latest.current += 1;
    setFailedAt(null);
    kept.current = next;
    setData(next);
  }, []);
  return { data, failed: failedAt === key, load, put };
}

export const said = (reason: unknown) =>
  reason instanceof LeadsError
    ? reason.message
    : "Check your connection and try again.";
