/**
 * Practice (docs/product/ask-dipak.md, "Practice"): the weekly test, how a role
 * play went, whether a pinned skill was heard in real calls, and the team's
 * training. Every number here was counted by the server.
 */
import { humanDetail } from "../chat-state";

const BASE = "/v1/sales-xray/ask-dipak/practice";
const HEARD = "/v1/me/coaching/heard";

export type Choice = "a" | "b" | "c";
export type TestResult = Readonly<{
  picked: Choice;
  fits: Choice;
  right: boolean;
  reason: string;
  remember: string;
}>;
export type TestQuestion = Readonly<{
  lesson_id: string;
  title: string;
  situation: string;
  answers: readonly Readonly<{ id: Choice; text: string }>[];
  result: TestResult | null;
}>;
export type WeekTest = Readonly<{
  /** The Monday it belongs to. */
  week: string;
  state: "open" | "done";
  questions: readonly TestQuestion[];
  answered: number;
  right: number;
  total: number;
}>;
/** A test as it is told on a list. */
export type TestCount = Readonly<{
  week: string;
  done: boolean;
  right: number;
  answered: number;
  total: number;
}>;
export type PlayMark = Readonly<{
  at: string;
  buyer: string | null;
  right: number;
  total: number;
}>;
export type Given = Readonly<{
  task_id: string;
  lesson_id: string;
  title: string;
  by: string;
  day: string;
  state: "open" | "done";
  late: boolean;
}>;
export type Buyer = Readonly<{
  id: string;
  name: string;
  line: string;
  /** What starts this buyer in the chat. */
  ask: string;
  lesson_id: string;
  /** The company's own buyer (company-buyers.ts). */
  own?: boolean;
}>;
export type Mine = Readonly<{
  week: string;
  pinned: readonly Readonly<{ lesson_id: string; title: string }>[];
  test: TestCount | null;
  role_play: PlayMark | null;
  given: readonly Given[];
  /** The AI that plays and marks a buyer is on for this company. */
  role_play_on: boolean;
  turns_needed: number;
  buyers: readonly Buyer[];
}>;

export type Thing = Readonly<{
  id: string;
  name: string;
  /** 2 well done, 1 partly, 0 not in the talk. */
  level: 0 | 1 | 2;
  line: string;
}>;
/** One price, total, date or promise the seller named, held by rule against the
 *  approved answers. */
export type FactSaid = Readonly<{
  kind: "price" | "total" | "date" | "promise";
  /** "unsure": it could not be read; never wrong. */
  state: "right" | "wrong" | "unsure";
  said: string;
  approved: string;
  question: string;
  must: boolean;
}>;
export type PlayFacts = Readonly<{
  /** Whether there is an approved price, day or promise at all. */
  checks: boolean;
  /** One wrong must-know. */
  again: boolean;
  said: readonly FactSaid[];
}>;
export type PlayScore = Readonly<{
  state: "scored" | "too_short" | "off" | "later" | "tomorrow";
  /** With the company's own buyer only. */
  facts?: PlayFacts | null;
  buyer: string | null;
  buyer_id: string | null;
  turns: number;
  turns_needed: number;
  score: Readonly<{
    right: number;
    total: number;
    things: readonly Thing[];
    try_next: string;
  }> | null;
}>;

export type Moment = Readonly<{
  submission_id: string;
  call: string;
  at: string;
  /** How far into the call; null where the report has no time for it. */
  start_ms: number | null;
  /** Where that moment ends. */
  end_ms?: number;
  heard: boolean;
  quote?: string | null;
}>;
export type HeardLesson = Readonly<{
  question_id: string;
  title: string;
  /** What the report listens for. */
  part: string | null;
  state: "heard" | "not_heard" | "no_moment" | "no_calls" | "cannot_hear";
  calls_heard: number;
  moments: readonly Moment[];
  own: Readonly<{
    yes: number;
    partly: number;
    not_yet: number;
    no_opportunity: number;
  }>;
}>;
export type Heard = Readonly<{
  days: number;
  calls_read: number;
  lessons: readonly HeardLesson[];
}>;

export type Trainee = Readonly<{
  person_id: string;
  name: string | null;
  photo_url: string | null;
  pinned: readonly string[];
  test: TestCount | null;
  role_plays: number;
  given_open: number;
  /** Why to help them first; null for nothing. */
  help: string | null;
}>;
export type TeamTraining = Readonly<{
  week: string;
  can_give: boolean;
  people: readonly Trainee[];
  missed_most: Readonly<{
    lesson_id: string;
    title: string;
    people: number;
  }> | null;
}>;
export type PersonTraining = Trainee &
  Readonly<{
    can_give: boolean;
    can_hear: boolean;
    tests: readonly TestCount[];
    role_play_marks: readonly PlayMark[];
    given: readonly Given[];
  }>;

export class PracticeError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      headers: {
        accept: "application/json",
        ...(body ? { "content-type": "application/json" } : {}),
      },
      ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
    });
  } catch {
    throw new PracticeError(0, "No internet just now. Try again.");
  }
  const found = (await response.json().catch(() => null)) as
    | (T & { detail?: unknown })
    | null;
  if (!response.ok || found === null)
    throw new PracticeError(
      response.status,
      humanDetail(found?.detail) ?? "That didn’t work. Try again.",
    );
  return found;
}

export const readMine = () => call<Mine>(BASE);
export const startTest = () =>
  call<{ test: WeekTest }>(`${BASE}/test`, {}).then((found) => found.test);
export const answerTest = (lesson: string, choice: Choice) =>
  call<{ test: WeekTest }>(`${BASE}/test/answers`, {
    lesson_id: lesson,
    choice,
  }).then((found) => found.test);
export const scorePlay = (chat: string) =>
  call<PlayScore>(`${BASE}/role-play/${encodeURIComponent(chat)}`, {});
export const readHeard = (person?: string) =>
  call<Heard>(person ? `${HEARD}/${encodeURIComponent(person)}` : HEARD);
export const readTeamTraining = () => call<TeamTraining>(`${BASE}/team`);
export const readPersonTraining = (person: string) =>
  call<PersonTraining>(`${BASE}/team/${encodeURIComponent(person)}`);
export const giveLesson = (
  body: Readonly<{
    person_id: string;
    lesson_id: string;
    day: string;
    command_id: string;
  }>,
) => call<{ given: Given }>(`${BASE}/give`, body).then((found) => found.given);
/** The seller read a given lesson, or a manager takes one back. */
export const closeGiven = (
  task: string,
  how: "done" | "take-back",
  command: string,
) =>
  call<unknown>(`${BASE}/given/${encodeURIComponent(task)}/${how}`, {
    command_id: command,
  });
