import { humanDetail } from "../ask-dipak/chat-state";
/**
 * Your market: who else sells what this company sells, what changed in its
 * trade this week, and what to say when a customer names another company
 * (/v1/sales-xray/market-watch). Off for every company until staff turn it on;
 * then the GET says only `{ enabled: false }` to those it is not for. Every
 * fact carries its page and its day.
 */
const BASE = "/v1/sales-xray/market-watch";

export const UNITS = [
  "once",
  "sq_ft",
  "month",
  "year",
  "person",
  "hour",
  "night",
] as const;
export type Unit = (typeof UNITS)[number];

/** Where a fact stands: a page, or the founder himself. */
export type Source = Readonly<{
  by?: "you";
  url?: string;
  title?: string;
  site?: string;
  quote?: string;
  /** The page's own day, where it says one. */
  on?: string | null;
  /** The day we read it, or the founder said it. */
  seen: string;
}>;

export type Price = Readonly<{ low: number; high: number; unit: Unit }>;
export type FoundPrice = Price & Readonly<{ for: string; source: Source }>;

/** On the map; not `exact`: only the city is known, so it is the city's middle. */
export type Spot = Readonly<{
  lat: number;
  lon: number;
  exact: boolean;
  city: string;
}>;

export type Rival = Readonly<{
  id: string;
  name: string;
  area: string;
  /** In a straight line, and which way (0 is north); null: not known. */
  at: Readonly<{ km: number; turn: number }> | null;
  /** Absent from a server older than the map. */
  spot?: Spot | null;
  by: "web" | "you";
  source: Source;
  price: FoundPrice | null;
  /** On how many of the company's own calls a customer named them. */
  named: number;
}>;

export type News = Readonly<{
  id: string;
  line: string;
  means: string;
  source: Source;
}>;

export type Say = Readonly<{
  id: string;
  who: string;
  say: string;
  by: "ai" | "you";
  state: "draft" | "team";
  on: string | null;
}>;

export type Asks = Readonly<{
  area: string;
  city: string;
  sells: string;
  price: Price | null;
  names: readonly string[];
}>;

export type MarketOn = Readonly<{
  enabled: true;
  can_edit: boolean;
  asks: Asks | null;
  suggested_sells: string;
  rivals: readonly Rival[];
  rivals_on: string | null;
  news: readonly News[];
  news_on: string | null;
  says: readonly Say[];
  /** Heard on calls and not on the board. */
  also_named: readonly Readonly<{ name: string; calls: number }>[];
  waiting: "rivals" | "news" | "says" | null;
  again_left: number;
  map_credit: string | null;
  home?: Spot | null;
}>;
export type Market = Readonly<{ enabled: false }> | MarketOn;

export type LeadSay = Say & Readonly<{ named: boolean }>;
export type LeadSays =
  | Readonly<{ enabled: false }>
  | Readonly<{
      enabled: true;
      /** False: this person buys nothing from the company. */
      sells?: boolean;
      says: readonly LeadSay[];
    }>;

export class MarketError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${BASE}${path}`, {
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    ...init,
    headers: {
      accept: "application/json",
      ...(init.body ? { "content-type": "application/json" } : {}),
    },
  });
  const body = (await response.json().catch(() => null)) as
    | (T & { detail?: unknown })
    | null;
  if (!response.ok || body === null)
    throw new MarketError(
      response.status,
      humanDetail(body?.detail) ?? "Couldn’t reach Sales XRay just now.",
    );
  return body;
}
const send = (method: "PUT" | "POST", path: string, body?: unknown) =>
  call<MarketOn>(path, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

export const readMarket = () => call<Market>("");
export const saveAsks = (asks: Asks) => send("PUT", "/asks", asks);
export const lookAgain = (kind: "rivals" | "news") =>
  send("POST", `/again/${kind}`);
export const addRival = (rival: {
  name: string;
  area: string;
  price: Price | null;
}) => send("POST", "/rivals", rival);
export const changeRival = (
  id: string,
  change: { price?: Price | null; away?: boolean },
) => send("PUT", `/rivals/${encodeURIComponent(id)}`, change);
export const addSay = (say: { who: string; say: string; team: boolean }) =>
  send("POST", "/says", say);
export const changeSay = (
  id: string,
  change: { say?: string; state?: "draft" | "team" | "away" },
) => send("PUT", `/says/${encodeURIComponent(id)}`, change);
export const saysFor = (lead: string) =>
  call<LeadSays>(`/says/for/${encodeURIComponent(lead)}`);
