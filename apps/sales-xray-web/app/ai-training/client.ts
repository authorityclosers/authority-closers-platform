/**
 * Teaching the AI (/v1/lead-desk/ai-replies/training): what it knows about the
 * company, what it found by itself and what is still missing before it may
 * answer. Every write answers with the whole state, so the next question
 * needs no second read.
 */
import type { AiChannel, AiMode } from "../leads/ai-replies-client";
import { LeadsError } from "../leads/leads-client";
import { waCall } from "../leads/whatsapp-client";
import type { Count } from "../welcome/company/company-client";

/** The eight places of the desk, in the order they are asked. */
export const PLACES = [
  "sells",
  "price",
  "hours",
  "place",
  "facts",
  "next",
  "things",
  "trial",
] as const;
export type PlaceId = (typeof PLACES)[number];
/** What the AI must know before it may answer by itself. */
export const NEEDED: readonly PlaceId[] = PLACES.slice(0, 6);
export type CardId = "sells" | "price" | "hours" | "place" | "next";

export type PriceLine = Readonly<{
  name: string;
  low: number;
  high: number | null;
  count: Count;
}>;
export type NextStep = "visit" | "survey" | "demo" | "call" | "answers";
export type Hours = Readonly<{
  /** 0 is Monday. */
  days: readonly number[];
  start: string;
  end: string;
}>;
/** What a card holds; which parts depends on the card. */
export type CardValue = Readonly<{
  offers?: readonly string[];
  tell?: boolean;
  from?: boolean;
  lines?: readonly PriceLine[];
  days?: readonly number[];
  start?: string;
  end?: string;
  appointment?: boolean;
  kind?: "here" | "we_come" | "online";
  place?: string | null;
  areas?: string | null;
  step?: NextStep;
  /** Only in what was found: the company's own words are right as they are. */
  keep?: boolean;
}>;
export type Source = "typed" | "talk" | "found";
export type Found = Readonly<{
  words: string;
  value?: CardValue | string | null;
  /** "From your website". */
  fromWords: string;
  ref: string | null;
}>;
export type TrainingCard = Readonly<{
  id: CardId;
  state: "open" | "found" | "done";
  /** What stands, in words; the old form's own words have no value. */
  words: string | null;
  value: CardValue | null;
  /** What stands here now: an answer to something changed since is refused. */
  mark: string;
  found: Found | null;
  /** The trade's own answers to tap. */
  choices: Readonly<{
    offers?: readonly string[];
    /** What a price is asked for, three at most: what was picked under
     *  "sells". */
    products?: readonly string[];
    place?: string | null;
    counts?: readonly Count[];
    unit?: "lakh" | null;
    steps?: readonly Readonly<{ id: NextStep; label: string }>[];
    days?: readonly number[];
    start?: string;
    end?: string;
  }> | null;
}>;
export type Fact = Readonly<{
  question: string;
  state: "open" | "found" | "done";
  /** Null and done: a person tells this. */
  answer: string | null;
  taps: readonly string[];
  found: Found | null;
}>;
export type Asked = Readonly<{
  id: string;
  question: string;
  leads: number;
  yesNo: boolean;
  /** What a teammate answered in that chat by hand. */
  found: Readonly<{ words: string; by: string | null }> | null;
}>;
export type AskedList = Readonly<{ count: number; cards: readonly Asked[] }>;
export type ThingId =
  | "price_list"
  | "brochure"
  | "picture"
  | "video"
  | "website"
  | "hours"
  | "place"
  | "instagram"
  | "reviews";
export type TrainingThing = Readonly<{
  id: string;
  name: string;
  kind: "file" | "link" | "place" | "text";
  ready: boolean;
  /** Prices are kept for a person, so a person sends it. */
  byPerson?: boolean;
  /** Seen on the website and not taken over yet. */
  found?: Found | null;
}>;
export type TrainingView = Readonly<{
  canEdit: boolean;
  /** Switched on for messages in Admin. */
  available: boolean;
  paused: boolean;
  mode: AiMode;
  company: string;
  trade: Readonly<{
    id: string;
    name: string;
    scene: string;
    branch: string | null;
  }> | null;
  gate: Readonly<{
    open: boolean;
    missing: readonly PlaceId[];
    /** It answered by itself before: it may go back without being taught. */
    ran?: boolean;
  }>;
  next: string | null;
  places: Readonly<Record<PlaceId, boolean>>;
  cards: readonly TrainingCard[];
  /** The trade's own questions first, then every other answer it has. */
  facts: readonly Fact[];
  things: readonly TrainingThing[];
  asked: AskedList;
  website: Readonly<{ host: string | null; read: boolean }>;
  trial: Readonly<{ starters: readonly string[] }>;
}>;

export type AskedAnswer = Readonly<{
  what: "answer" | "person" | "no" | "later";
  question?: string;
  answer?: string;
}>;
export type AskedDone = Readonly<{
  training: TrainingView;
  /** The answer has an amount while prices are kept for a person. */
  warn: "price_off" | null;
  waiting: readonly Readonly<{
    leadId: string;
    channel: AiChannel;
    name: string;
  }>[];
}>;
export type TeachCard = Readonly<{
  show: boolean;
  kind: "teach" | "asked" | null;
  ask: string | null;
  count?: number | null;
  id?: string | null;
}>;

const BASE = "/ai-replies/training";
const put = <T>(path: string, body: unknown) =>
  waCall<T>(`${BASE}${path}`, { method: "PUT", body: JSON.stringify(body) });
const post = <T>(path: string, body: unknown) =>
  waCall<T>(`${BASE}${path}`, { method: "POST", body: JSON.stringify(body) });

/** An answer that is no state (something between us and the server spoke) is
 *  a failed read, not a broken page. */
export const whole = (view: TrainingView): TrainingView => {
  if (
    view?.gate?.missing &&
    view.places &&
    view.website &&
    view.trial?.starters &&
    [view.cards, view.facts, view.things, view.asked?.cards].every(
      Array.isArray,
    )
  )
    return view;
  throw new LeadsError("That didn’t work. Try again.", 502);
};
export const readTraining = (signal?: AbortSignal) =>
  waCall<TrainingView>(BASE, { signal }).then(whole);
export const saveCard = (
  id: CardId,
  body: Readonly<{
    value: CardValue | Readonly<{ keep: true }>;
    source: Source;
    ref?: string | null;
    seen?: string | null;
  }>,
) =>
  put<TrainingView>(`/cards/${id}`, {
    value: body.value,
    source: body.source,
    ref: body.ref ?? null,
    seen: body.seen ?? null,
  }).then(whole);
export const saveFact = (
  body: Readonly<{
    question: string;
    answer: string | null;
    person: boolean;
    source: Source;
    ref?: string | null;
  }>,
) =>
  put<TrainingView>("/facts", { ...body, ref: body.ref ?? null }).then(whole);
/** Reads the company's own website; null is the one we know. */
export const readWebsite = (address: string | null) =>
  post<TrainingView>("/website", { address }).then(whole);
export const saveTrial = () =>
  put<TrainingView>("/trial", { good: true }).then(whole);
export const saveMode = (mode: AiMode) =>
  put<TrainingView>("/mode", { mode }).then(whole);
export const readAsked = (signal?: AbortSignal) =>
  waCall<AskedList>(`${BASE}/asked`, { signal });
export const readAskedOf = (
  leadId: string,
  channel: string,
  signal?: AbortSignal,
) =>
  waCall<{ card: Asked | null }>(
    `${BASE}/asked/lead/${encodeURIComponent(leadId)}?channel=${encodeURIComponent(channel)}`,
    { signal },
  );
export const answerAsked = (id: string, body: AskedAnswer) =>
  post<AskedDone>(`/asked/${encodeURIComponent(id)}`, body);
export const readTeachCard = (signal?: AbortSignal) =>
  waCall<TeachCard>(`${BASE}/card`, { signal });
export const teachLater = () => post<TeachCard>("/card/later", {});

/** How many of a trade's questions are answered or left to a person before
 *  the place of the questions is lit. */
export const FACTS_NEEDED = 3;
/** The trade's own questions stand first in `facts`. */
export const FACTS_ASKED = 5;

export const cardOf = (view: TrainingView, id: CardId): TrainingCard | null =>
  view.cards.find((card) => card.id === id) ?? null;

/** "2 answers to go". */
export const toGo = (view: TrainingView): string => {
  const left = view.gate.missing.length;
  return `${left} ${left === 1 ? "answer" : "answers"} to go`;
};
