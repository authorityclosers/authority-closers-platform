/**
 * What the company sells, asked once (/v1/lead-desk/company-profile): the
 * trades to pick from, the answers so far and the lead stages that come from
 * them. Every write answers with the whole state, so the next question needs
 * no second read.
 */

export type Question = "sells" | "closest" | "usual_sale";
export type CompanyStep = Question | "path" | "ready";
export type Count = "once" | "month" | "year";

export type TradeOption = Readonly<{
  id: string;
  /** The short word for a tile. */
  tile: string;
  name: string;
  scene: string;
  search: readonly string[];
  branches: readonly Readonly<{ id: string; label: string }>[];
}>;
export type Trades = Readonly<{
  first: readonly string[];
  trades: readonly TradeOption[];
}>;

type AnswerState = "typed" | "confirmed" | "later";
export type PathStage = Readonly<{
  key: string;
  label: string;
  /** Its name before the company changed it. */
  usual: string;
  kind: string;
  meaning: string;
  good_call: boolean;
  can_be_good_call: boolean;
  can_remove: boolean;
}>;
export type CompanyPath = Readonly<{
  state: "open" | "used" | "kept";
  /** The buttons, in this order. */
  choices: readonly ("use" | "keep")[];
  why: "own_stages" | "has_leads" | null;
  version: number;
  good_call: string | null;
  stages: readonly PathStage[];
  removed: readonly Readonly<{ key: string; label: string }>[];
  /** The company's present stages, when it may keep them. */
  mine: readonly PathStage[] | null;
}>;
export type CompanyProfile = Readonly<{
  company: string;
  next: CompanyStep;
  steps: readonly CompanyStep[];
  answers: Readonly<{
    sells: Readonly<{
      state: AnswerState;
      trade: string | null;
      words: string | null;
    }> | null;
    closest: Readonly<{ state: AnswerState; branch: string | null }> | null;
    usual_sale: Readonly<{
      state: AnswerState;
      low: number | null;
      high: number | null;
      count: Count | null;
    }> | null;
  }>;
  trade: Readonly<{
    id: string;
    tile: string;
    name: string;
    scene: string;
    branch: Readonly<{ id: string; label: string }> | null;
  }> | null;
  sale: Readonly<{
    ask: string;
    counts: readonly Count[];
    unit: "lakh" | null;
  }>;
  path: CompanyPath | null;
}>;

export type CompanyCard = Readonly<{
  show: boolean;
  kind?: "start" | "go_on" | null;
  ask?: string | null;
}>;

/** One answer read from what was said; `body` saves it once it is tapped. */
export type Proposal = Readonly<{
  question: Question;
  label: string;
  from: string;
  body: Readonly<Record<string, unknown>>;
}>;
export type Heard = Readonly<{
  proposals: readonly Proposal[];
  unsure: readonly Question[];
}>;

export class CompanyError extends Error {
  constructor(
    message: string,
    /** 0: no answer came. */
    readonly status: number,
  ) {
    super(message);
    this.name = "CompanyError";
  }
}

const BASE = "/v1/lead-desk/company-profile";
/** As sync/write-queue.ts sends it; that file is too big for this screen. */
const SENDER_HEADER = "x-lead-desk-sender";
/** A tap never waits longer than this on a weak connection. */
export const WAIT_MS = 15_000;
const NO_ANSWER = "Check your connection and try again.";
const ELSEWHERE = "You’re in another company now. Open this page again.";

/** Who answers, and for which company. After a change of company in another
 *  tab the server saves nothing here (lead_desk/sender.py). */
export type Sender = Readonly<{ personId: string; tenantId: string }>;

/** One call to the lead desk: a path of its own ("/v1/…") or one under BASE. */
export async function ask<T>(
  path: string,
  method: "GET" | "PUT" | "POST" = "GET",
  body?: unknown,
  signal?: AbortSignal,
  sender?: Sender | null,
  wait = WAIT_MS,
): Promise<T> {
  const ending = new AbortController();
  const leave = () => ending.abort();
  const timer = setTimeout(leave, wait);
  if (signal?.aborted) leave();
  signal?.addEventListener("abort", leave, { once: true });
  try {
    const response = await fetch(
      path.startsWith("/v1/") ? path : `${BASE}${path}`,
      {
        method,
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        signal: ending.signal,
        headers: {
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
          ...(sender
            ? { [SENDER_HEADER]: `${sender.personId}:${sender.tenantId}` }
            : {}),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
    );
    const said = (await response.json().catch(() => null)) as {
      detail?: unknown;
    } | null;
    if (!response.ok)
      throw new CompanyError(
        response.status === 425
          ? ELSEWHERE
          : response.status < 500 && typeof said?.detail === "string"
            ? said.detail
            : "Try again in a moment.",
        response.status,
      );
    if (!said) throw new CompanyError(NO_ANSWER, 0);
    return said as T;
  } catch (error) {
    if (error instanceof CompanyError) throw error;
    throw new CompanyError(NO_ANSWER, 0);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", leave);
  }
}

export const readTrades = (signal?: AbortSignal) =>
  ask<Trades>("/trades", "GET", undefined, signal);
export const readCompany = (signal?: AbortSignal) =>
  ask<CompanyProfile>("", "GET", undefined, signal);
export const saveAnswer = (
  question: Question | "good_call" | "path",
  body: Readonly<Record<string, unknown>>,
  sender?: Sender | null,
) =>
  ask<CompanyProfile>(`/answers/${question}`, "PUT", body, undefined, sender);
/** The names of the stages on this screen: they go with every change to the
 *  path, so nothing is put in place that another phone changed meanwhile. */
export const seenStages = (path: CompanyPath) =>
  path.stages.map((stage) => stage.label);
export const takeStages = (path: CompanyPath, sender?: Sender | null) =>
  ask<CompanyProfile>(
    "/use",
    "POST",
    {
      expected_version: path.version,
      stages: seenStages(path),
      ...(path.choices.includes("keep") ? { replace_mine: true } : {}),
    },
    undefined,
    sender,
  );
export const keepStages = (sender?: Sender | null) =>
  ask<CompanyProfile>("/keep", "POST", {}, undefined, sender);
export const readCard = (signal?: AbortSignal) =>
  ask<CompanyCard>("/card", "GET", undefined, signal);
export const cardLater = (sender?: Sender | null) =>
  ask<CompanyCard>("/card/later", "POST", {}, undefined, sender);
export const readHeard = (words: string) =>
  ask<Heard>("/heard", "POST", { words: words.slice(0, 1000) });

/** The step after `step`; past the last one the company is ready. */
export function stepAfter(
  profile: Pick<CompanyProfile, "steps">,
  step: CompanyStep,
): CompanyStep {
  return profile.steps[profile.steps.indexOf(step) + 1] ?? "ready";
}

/** The step before `step`, null at the first question. */
export function stepBefore(
  profile: Pick<CompanyProfile, "steps">,
  step: CompanyStep,
): CompanyStep | null {
  const at =
    step === "ready" ? profile.steps.length : profile.steps.indexOf(step);
  return profile.steps[at - 1] ?? null;
}

/** The stages a lead walks through. "Not connected", "Lost" and junk are side
 *  ways, not steps. */
export const onThePath = (stages: readonly PathStage[]) =>
  stages.filter(
    (stage) => !["not_connected", "lost", "junk"].includes(stage.kind),
  );

/** Words that say nothing about what is sold. */
const SMALL = new Set("a an and for in of on or the to we our".split(" "));

/** Whether every word that was typed is one of the trade's. */
export const fitsWhole = (trade: TradeOption, typed: string): boolean =>
  findTrades([trade], typed, true).length > 0;

/** Trades that fit what is typed: names first, then the words people use, then
 *  their own kinds ("Vehicle" is a loan too, but a showroom before that). When none has every word ("insurance agent", "flats in Pune"), those that
 *  have most of them. */
export function findTrades(
  trades: readonly TradeOption[],
  typed: string,
  whole = false,
): TradeOption[] {
  // One letter can be written in two ways in Hindi and Marathi.
  const plain = (text: string) => text.normalize("NFC").toLowerCase();
  const words = plain(typed).trim().split(/\s+/).filter(Boolean);
  const real = trades.filter((trade) => trade.id !== "other");
  if (!words.length) return real;
  const known = real.map((trade) => {
    const names = plain(`${trade.tile} ${trade.name}`);
    const own = plain([names, ...trade.search].join(" "));
    const kinds = trade.branches.map((branch) => branch.label);
    return { trade, names, own, all: plain([own, ...kinds].join(" ")) };
  });
  const every = (text: string) =>
    words.every((word) => ` ${text}`.includes(` ${word}`));
  const found = known
    .filter(({ all }) => every(all))
    .map(({ trade, names, own }) => ({
      trade,
      first: names.startsWith(words[0]) ? 0 : every(own) ? 1 : 2,
    }));
  if (found.length || whole)
    return found.sort((a, b) => a.first - b.first).map(({ trade }) => trade);
  const telling = words.filter((word) => word.length > 2 && !SMALL.has(word));
  const hitsIn = (text: string) =>
    telling.flatMap((word, at) =>
      text
        .split(/\s+/)
        .some(
          (each) =>
            each.startsWith(word) || (each.length > 3 && word.startsWith(each)),
        )
        ? [at]
        : [],
    );
  return known
    .map(({ trade, own, all }) => ({
      trade,
      hits: hitsIn(all),
      own: hitsIn(own).length,
    }))
    .filter(({ hits }) => hits.length)
    .sort(
      (a, b) =>
        b.hits.length - a.hits.length || a.hits[0] - b.hits[0] || b.own - a.own,
    )
    .map(({ trade }) => trade);
}
