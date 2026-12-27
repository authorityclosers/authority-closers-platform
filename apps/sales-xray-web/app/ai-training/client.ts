/**
 * Teaching the AI (/v1/lead-desk/ai-replies/training): what it knows about the
 * company, what it found by itself and what is still missing before it may
 * answer. Every write answers with the whole state, so the next question
 * needs no second read.
 */
import type { AiChannel, AiDraft, AiMode } from "../leads/ai-replies-client";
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
/* ---------- The training chat ---------- */
export const CUSTOMERS = [
  "cold",
  "price",
  "burnt",
  "confused",
  "twisted",
  "angry",
] as const;
export type CustomerId = (typeof CUSTOMERS)[number];
export type Tongue = "mr" | "hi" | "en" | "mix";
/** What to teach next: a place of the training, the questions customers asked,
 *  or one of the six customers. */
export type Lesson = Readonly<{
  kind: "place" | "asked" | "customer";
  id: string;
  count: number;
}>;
export type Practice = Readonly<{
  can: number;
  of: number;
  customers: readonly Readonly<{
    id: CustomerId;
    /** His lines that it answers well. */
    good: number;
    of: number;
    can: boolean;
  }>[];
  /** The weakest three. */
  next: readonly Lesson[];
  ways: readonly Readonly<{ moment: CustomerId; words: string }>[];
}>;
export type CustomerSaid = Readonly<{
  talk: string;
  /** Null: he has said everything. */
  replyId: string | null;
  words: string;
  /** What an answer is kept for. */
  asks: string;
  line: string | null;
  more: boolean;
}>;
/** The answer in the training chat. */
export type Reply = AiDraft & {
  /** What the customer reads while a person takes over. */
  told?: string | null;
};
/** Somebody of the team wrote other words than the AI's draft. */
export type Better = Readonly<{
  id: string;
  question: string;
  draft: string;
  words: string;
  by: string;
  /** What stands on this card now: a yes to an older one is refused. */
  mark?: string;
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
  /** Not there on an older server. */
  practice?: Practice;
  better?: Readonly<{ count: number; cards: readonly Better[] }>;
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
    /** The answer that stood here: a newer one is not written over. */
    seen: string | null;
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
/** The customer's next words: his own line, the same one again, or yours. */
export const customerSays = (
  body: Readonly<{
    talk: string | null;
    kind: CustomerId;
    tongue: Tongue;
    words?: string;
    line?: string;
    used: readonly string[];
  }>,
) => post<CustomerSaid>("/practice/say", body);
export const markLine = (kind: CustomerId, line: string, good: boolean) =>
  put<TrainingView>("/practice/mark", { kind, line, good }).then(whole);
/** What it should have said: for this one question, or for every such moment. */
export const keepWords = (
  body: Readonly<{
    kind: CustomerId;
    scope: "question" | "moment";
    words: string;
    question: string;
    line: string | null;
  }>,
) => put<TrainingView>("/practice/keep", body).then(whole);
export const dropWay = (words: string) =>
  post<TrainingView>("/practice/drop", { words }).then(whole);
export const settleBetter = (card: Better, keep: boolean) =>
  post<TrainingView>(`/better/${encodeURIComponent(card.id)}`, {
    keep,
    ...(card.mark ? { seen: card.mark } : {}),
  }).then(whole);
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
