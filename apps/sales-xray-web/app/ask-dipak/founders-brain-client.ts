import { humanDetail } from "./chat-state";
/**
 * Founders Brain v0 (owner's order, 18 Dec 2026): the founder answers Dipak's
 * interview, "The First Seven Days in Sales" (171 questions over 7 days, one at
 * a time), and Ask Dipak shows the founder's answer before Dipak's lesson.
 * Off for every workspace until an operator turns it on; then only owners and
 * admins may answer (GET/PUT /v1/sales-xray/founders-brain).
 */

const BASE = "/v1/sales-xray/founders-brain";

export type BrainQuestion = Readonly<{
  id: string;
  number: number;
  day: number;
  /** The day's part ("How the company began") and its opening line. */
  part: string;
  intro: string | null;
  topic: string;
  text: string;
  answer: string | null;
  /** When these words were given, and whether they changed an earlier answer. */
  answered_at?: string | null;
  edited?: boolean;
  skipped: boolean;
}>;

/** A question of the company's own, with its answer. */
export type OwnAnswer = Readonly<{
  id: string;
  topic: string;
  question: string;
  answer: string;
  owner_only: boolean;
  updated_at?: string | null;
}>;

/** One answer the brain found. */
export type BrainHit = Readonly<{
  id: string;
  kind: "asked" | "own";
  topic: string;
  question: string;
  answer: string;
  owner_only: boolean;
}>;

/** A question the team asked that the brain had no answer to. */
export type TeamAsk = Readonly<{
  id: string;
  question: string;
  /** The same thing in other words, as others asked it. */
  also: readonly string[];
  /** Who asked, the latest first; at most eight names. */
  who: readonly string[];
  people: number;
  times: number;
  asked_at: string;
  /** About a discount or a person: the answer is meant for who asked alone. */
  only_them: boolean;
  /** An admin answered it; the answer waits for a yes. */
  drafted?: boolean;
}>;
export type AnsweredAsk = TeamAsk &
  Readonly<{ answer: string; by: string | null; answered_at: string | null }>;

/** One's own question to the founder, and the answer once it is there. */
export type OwnAsk = Readonly<{
  id: string;
  question: string;
  asked_at: string;
  answered: boolean;
  answer: string | null;
  by: string | null;
  answered_at: string | null;
  /** Nobody else in the team got this answer. */
  only_you: boolean;
}>;

/** Owners and admins see what waits; everybody else only their own. */
export type Asks = Readonly<{
  waiting?: readonly TeamAsk[];
  answered?: readonly AnsweredAsk[];
  mine?: readonly OwnAsk[];
}>;

/** Where the owner switched the training on: his team hears an answer after a
 *  yes. For owners and admins only. */
export type Yes = Readonly<{
  /** May say yes. */
  approves: boolean;
  owner: boolean;
  /** How many wait for a yes. */
  waiting: number;
  drafts: number;
  /** Answers whose last day is over. */
  ended: number;
  /** By `q001` or `own:<id>` (factKey). */
  facts: Readonly<Record<string, Fact>>;
}>;
export type Fact = Readonly<{
  /** Who said yes; null for one from before yeses were needed. */
  by: string | null;
  at: string | null;
  last_day: string | null;
  ended: boolean;
  seen: string;
  /** Newer words wait for a yes. */
  draft: boolean;
}>;
export const factKey = (item: Readonly<{ kind: string; id: string }>) =>
  item.kind === "own" ? `own:${item.id}` : item.id;

/** A seller's own seven days, in one line. */
export type TrainingDoor = Readonly<{
  state: "learning" | "ready" | "early";
  may_call: boolean;
  day: number;
  title: string;
  changed: number;
}>;

export type Brain =
  | Readonly<{ enabled: false }>
  | Readonly<{
      enabled: true;
      can_edit: boolean;
      title: string;
      framing: string;
      /** How many questions to ask in one sitting before offering a break. */
      per_sitting: number;
      days: readonly Readonly<{ day: number; theme: string }>[];
      questions: readonly BrainQuestion[];
      /** Where the interview picks up; null once every question is answered. */
      next: string | null;
      answered: number;
      total: number;
      /** Questions the company added itself. This and the next two are missing
       *  from an older server, which then keeps no private answers either. */
      own?: readonly OwnAnswer[];
      /** The guide's questions whose answer only owners and admins see. */
      owner_only?: readonly string[];
      counts?: Readonly<{
        answered: number;
        total: number;
        own: number;
        owner_only?: number;
      }>;
      /** Missing from an older server: then neither the long talk nor the
       *  team's questions are offered. */
      asks?: Asks;
      /** Missing where the owner did not switch the training on. */
      yes?: Yes;
      /** Where the training is off: whose last day is over, and which it was. */
      over?: Readonly<Record<string, string>>;
      /** Only for whoever is on the path. */
      training?: TrainingDoor;
    }>;

export const MAX_ANSWER = 4000;
export const MAX_QUESTION = 300;

export class BrainError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** No line at all speaks the browser's own words: say it plainly instead. */
const reach = (url: string, init: RequestInit) =>
  fetch(url, init).catch((problem: unknown) => {
    if (init.signal?.aborted) throw problem;
    throw new BrainError(
      0,
      navigator.onLine === false
        ? "No internet. Try again when you are back online."
        : "Couldn’t reach Sales XRay just now.",
    );
  });

async function call<T = Brain>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const response = await reach(`${BASE}${path}`, {
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    ...init,
    headers: {
      accept: "application/json",
      ...(init.body ? { "content-type": "application/json" } : {}),
      ...init.headers,
    },
  });
  const body = (await response.json().catch(() => null)) as
    | (T & { detail?: unknown })
    | null;
  if (!response.ok || body === null) {
    const detail =
      humanDetail(body?.detail) ?? "Couldn’t reach Sales XRay just now.";
    throw new BrainError(response.status, detail);
  }
  return body;
}

export const readBrain = () => call("");

/** `ownerOnly` is left out where the server does not know it. */
export const saveAnswer = (
  questionId: string,
  text: string,
  ownerOnly?: boolean,
  /** Null for none; left out where there is none to speak of. */
  lastDay?: string | null,
) =>
  call(`/answers/${encodeURIComponent(questionId)}`, {
    method: "PUT",
    body: JSON.stringify({
      text,
      ...(ownerOnly === undefined ? {} : { owner_only: ownerOnly }),
      ...(lastDay === undefined ? {} : { last_day: lastDay }),
    }),
  });

export type OwnWords = Readonly<{
  question: string;
  answer: string;
  topic: string;
  owner_only: boolean;
  last_day?: string | null;
}>;

export const addOwn = (words: OwnWords) =>
  call<OwnAnswer>("/own", { method: "POST", body: JSON.stringify(words) });

export const changeOwn = (id: string, words: Partial<OwnWords>) =>
  call<OwnAnswer>(`/own/${encodeURIComponent(id)}`, {
    method: "PUT",
    body: JSON.stringify(words),
  });

/** Put away, never deleted. */
export const archiveOwn = (id: string) =>
  call<unknown>(`/own/${encodeURIComponent(id)}/archive`, { method: "POST" });

export const searchBrain = (words: string, signal: AbortSignal) =>
  call<{ hits: readonly BrainHit[] }>(
    `/search?q=${encodeURIComponent(words)}`,
    {
      signal,
    },
  );

export const skipQuestion = (questionId: string) =>
  call(`/skips/${encodeURIComponent(questionId)}`, { method: "PUT" });

/** One answer cut from a long talk, as it is kept. */
export type TalkAnswer = Readonly<{
  text: string;
  question_id: string | null;
  question: string;
  topic: string;
  owner_only: boolean;
  /** The same for as long as the talk waits, whatever else he drops. */
  key: number;
}>;

/** As many answers as the server takes at a time. */
export const MOST_AT_ONCE = 40;

/** The same talk sent twice is kept once, so a long one that stops half way
 *  is simply sent again. */
export const keepTalk = async (
  talk: string,
  pieces: readonly TalkAnswer[],
): Promise<Brain> => {
  const now = await call("/talk", {
    method: "POST",
    body: JSON.stringify({ talk, pieces: pieces.slice(0, MOST_AT_ONCE) }),
  });
  const rest = pieces.slice(MOST_AT_ONCE);
  return rest.length ? keepTalk(talk, rest) : now;
};

/** What came of asking: it waits for the founder, or the answer was there. */
export type AskedFounder = Readonly<{
  ask?: OwnAsk;
  known?: Readonly<{ question: string; answer: string }>;
}>;

export const askFounder = (
  question: string,
  from: Readonly<{ chat?: string; message?: string; anyway?: boolean }> = {},
) =>
  call<AskedFounder>("/asks", {
    method: "POST",
    body: JSON.stringify({ question, ...from }),
  });

export const answerAsk = (
  id: string,
  words: Readonly<{
    text: string;
    to: "everyone" | "askers";
    question?: string;
    topic?: string;
    change?: boolean;
  }>,
) =>
  call(`/asks/${encodeURIComponent(id)}/answer`, {
    method: "POST",
    body: JSON.stringify(words),
  });

/** The founder needs no answer to it. */
export const putAskAway = (id: string) =>
  call(`/asks/${encodeURIComponent(id)}/away`, { method: "POST" });

/** The one who asked no longer needs it. */
export const takeAskBack = (id: string) =>
  call(`/asks/${encodeURIComponent(id)}/back`, { method: "POST" });

/** One answer that waits for a yes. */
export type Waiting = Readonly<{
  key: string;
  kind: "asked" | "own";
  topic: string;
  question: string;
  answer: string;
  owner_only: boolean;
  last_day: string | null;
  by: string | null;
  /** It came with a file. */
  file: boolean;
  at: string;
  /** These very words: a yes to them is no yes to newer ones. */
  seen: string;
  /** The team has it already, from before yeses were needed. */
  live: boolean;
  old: Readonly<{
    answer: string;
    owner_only: boolean;
    last_day: string | null;
    ended: boolean;
  }> | null;
  /** Approved answers that name another price for the same thing. */
  beside?: readonly Readonly<{
    key: string;
    seen: string;
    question: string;
    answer: string;
    by: string;
    at: string;
  }>[];
}>;
export type Review = Readonly<{
  items: readonly Waiting[];
  approves: boolean;
  /** The admins, and which of them the owner lets say yes. */
  approvers: readonly Readonly<{ id: string; name: string; on: boolean }>[];
}>;
export type Changed = Readonly<{
  question?: string;
  answer?: string;
  owner_only?: boolean;
  last_day?: string | null;
}>;

/** The server takes so many yeses at a time. */
export const YES_AT_ONCE = 100;

export const readReview = () => call<Review>("/review");
export const sayYes = async (
  items: readonly Pick<Waiting, "key" | "seen">[],
  change?: Changed,
  /** Another answer's different price was read, and is right too. */
  both = false,
): Promise<Review> => {
  const now = await call<Review>("/review/approve", {
    method: "POST",
    body: JSON.stringify({
      items: items
        .slice(0, YES_AT_ONCE)
        .map(({ key, seen }) => ({ key, seen })),
      ...(change ? { change } : {}),
      ...(both ? { both } : {}),
    }),
  });
  const rest = items.slice(YES_AT_ONCE);
  return rest.length ? sayYes(rest) : now;
};
export const leaveOut = ({ key, seen }: Pick<Waiting, "key" | "seen">) =>
  call<Review>("/review/leave", {
    method: "POST",
    body: JSON.stringify({ key, seen }),
  });
export const pickApprovers = (people: readonly string[]) =>
  call<Review>("/approvers", {
    method: "PUT",
    body: JSON.stringify({ people }),
  });

/** What a file would bring. */
export type Placed = Readonly<{
  topic: string;
  question: string;
  answer: string;
  owner_only: boolean;
  last_day: string | null;
  old: string | null;
}>;
export type FileLook = Readonly<{
  new: readonly Placed[];
  changed: readonly Placed[];
  same: number;
  /** Left as they are: changed in the app since, put away, or left out. */
  stays: number;
  unread: readonly Readonly<{ line: number; why: string }>[];
}>;
export const MAX_FILE = 2 * 1024 * 1024;

const sendFile = <T>(step: "look" | "keep", file: File) =>
  call<T>(`/file/${step}?name=${encodeURIComponent(file.name.slice(-200))}`, {
    method: "POST",
    body: file,
    headers: { "content-type": "application/octet-stream" },
  });
export const lookAtFile = (file: File) => sendFile<FileLook>("look", file);
export const keepFile = (file: File) =>
  sendFile<Review & { kept: number }>("keep", file);
