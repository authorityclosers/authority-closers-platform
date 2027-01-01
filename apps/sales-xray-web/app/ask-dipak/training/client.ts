/**
 * A new seller's seven days, made from the company's own approved answers
 * (/v1/sales-xray/seller-path). Off for every company until its owner turns it
 * on. What a seller did is kept on the server alone.
 */
import { humanDetail } from "../chat-state";
import { PracticeError } from "../practice/client";

const BASE = "/v1/sales-xray/seller-path";

export type PathState = "learning" | "ready" | "early";
export type Calling = Readonly<{ by: string; at: string; early: boolean }>;

export type Step = Readonly<{
  key: string;
  question: string;
  answer: string;
  /** These very words, so the server knows which ones were read. */
  words: string;
}>;
export type PathStep = Step & Readonly<{ must: boolean; read: boolean }>;
export type PathQuestion = Readonly<{
  key: string;
  question: string;
  must: boolean;
  options: readonly Readonly<{ id: string; text: string }>[];
  result: Readonly<{ picked: string; right: boolean; answer: string }> | null;
}>;
export type PathDay = Readonly<{
  day: number;
  title: string;
  minutes: number;
  done: boolean;
  steps: readonly PathStep[];
  checks: readonly (readonly PathQuestion[])[];
}>;
export type Mine = Readonly<{
  state: PathState;
  calling: Calling | null;
  /** Must-knows that came after they were ready, by their question. */
  new: readonly string[];
  /** The first day that is not done; 8 when all are. */
  day: number;
  days: readonly PathDay[];
  changed: readonly Step[];
  left: Readonly<{ steps: number; questions: number; must: number }>;
  must: Readonly<{ total: number; right: number }>;
}>;
export type Standing = Readonly<{
  on: boolean;
  can_switch?: boolean;
  manages?: boolean;
  mine?: Mine | null;
}>;

export type PathFact = Readonly<{
  topic: string;
  question: string;
  answer: string;
  words: string;
  by: string;
  at: string;
  /** Where we would put it; null where we can't tell. */
  day: number | null;
}>;
export type PathCheck = Readonly<{
  question: string;
  right: string;
  wrong: readonly string[];
  /** The answer changed since: not asked until somebody looks at it. */
  rests: boolean;
}>;
export type Trainee = Readonly<{
  id: string;
  name: string;
  since: string | null;
  state: PathState;
  ready_at: string | null;
  calling: Calling | null;
  day: number;
  steps: number;
  steps_done: number;
  must: number;
  must_right: number;
  missing: readonly string[];
  /** Those of them that came after they were ready. */
  new: readonly string[];
  asked: number;
  first_try: number;
  wrong_first: readonly string[];
  last: string | null;
}>;
export type ManagedDay = Readonly<{
  day: number;
  title: string;
  steps: readonly string[];
  checks: readonly number[];
}>;
export type Managed = Readonly<{
  approves: boolean;
  owner: boolean;
  /** Empty until the path was saved once. */
  version: string;
  waiting: number;
  /** How many questions the week still needs for its first check. */
  short: number;
  days: readonly ManagedDay[];
  must: readonly string[];
  facts: Readonly<Record<string, PathFact>>;
  rests: Readonly<
    Record<
      string,
      Readonly<{
        question: string;
        why: "gone" | "ended" | "owner_only" | "no_yes";
      }>
    >
  >;
  spare: readonly string[];
  checks: Readonly<Record<string, PathCheck>>;
  people: readonly Trainee[];
  team: readonly Readonly<{ id: string; name: string }>[];
}>;

async function call<T>(path = "", method = "GET", body?: unknown): Promise<T> {
  const response = await fetch(`${BASE}${path}`, {
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    method,
    headers: {
      accept: "application/json",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => {
    throw new PracticeError(
      0,
      navigator.onLine === false
        ? "No internet. Try again when you are back online."
        : "Couldn’t reach Sales XRay just now.",
    );
  });
  const read = (await response.json().catch(() => null)) as
    | (T & { detail?: unknown })
    | null;
  if (!response.ok || read === null)
    throw new PracticeError(
      response.status,
      humanDetail(read?.detail) ?? "Couldn’t reach Sales XRay just now.",
    );
  return read;
}

const on = (key: string) => encodeURIComponent(key);

export const readStanding = () => call<Standing>();
export const switchTraining = (value: boolean) =>
  call<Standing>("/switch", "PUT", { on: value });
export const markRead = ({ key, words }: Pick<Step, "key" | "words">) =>
  call<Standing>("/read", "POST", { key, words });
export const answerQuestion = (day: number, key: string, choice: string) =>
  call<Standing>("/answers", "POST", { day, key, choice });

export const readManaged = () => call<Managed>("/manage");
export const savePlan = (
  seen: string,
  days: readonly Pick<ManagedDay, "title" | "steps">[],
  must: readonly string[],
) =>
  call<Managed>("/plan", "PUT", {
    seen,
    days: days.map(({ title, steps }) => ({ title, steps })),
    must,
  });
export const saveQuestion = (
  key: string,
  written: Readonly<{
    question: string;
    right: string;
    wrong: readonly string[];
    words: string;
  }>,
) => call<Managed>(`/questions/${on(key)}`, "PUT", written);
export const dropQuestion = (key: string) =>
  call<Managed>(`/questions/${on(key)}/remove`, "POST");
export const startPerson = (id: string) =>
  call<Managed>(`/people/${on(id)}/start`, "POST");
export const stopPerson = (id: string) =>
  call<Managed>(`/people/${on(id)}/stop`, "POST");
export const letCall = (id: string, value: boolean) =>
  call<Managed>(`/people/${on(id)}/call`, "PUT", { on: value });
