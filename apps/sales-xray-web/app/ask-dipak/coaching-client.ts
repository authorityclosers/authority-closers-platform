import { humanDetail } from "./chat-state";
/**
 * The coaching loop's reads and writes for the app (13 Nov 2026 meeting,
 * section 5; docs/product/ask-dipak.md): my missions with their counts, the
 * pinned skills (up to five), my latest calls from leads and my yes or no for each.
 */

const BASE = "/v1/sales-xray/ask-dipak";

export type Mission = Readonly<{
  question_id: string;
  title: string;
  mission: string | null;
  active: boolean;
  ticked: boolean;
  done_calls: number;
  not_done_calls: number;
  partly_calls?: number;
}>;

export type Growth = Readonly<{
  max_active: number;
  active: readonly string[];
  missions: readonly Mission[];
}>;

export type RecentCall = Readonly<{
  call_id: string;
  lead_name: string;
  called_at: string;
  answered: readonly string[];
  waiting: readonly string[];
}>;

export type Calls = Readonly<{
  active: readonly Readonly<{ question_id: string; title: string }>[];
  calls: readonly RecentCall[];
}>;

export class CoachingError extends Error {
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
      ...init.headers,
    },
  });
  const body = (await response.json().catch(() => null)) as
    | (T & { detail?: unknown })
    | null;
  if (!response.ok || body === null) {
    const detail =
      humanDetail(body?.detail) ?? "Couldn’t reach Sales XRay just now.";
    throw new CoachingError(response.status, detail);
  }
  return body;
}

export const readGrowth = () => call<Growth>("/growth");

export const setActive = (questionId: string, active: boolean) =>
  call<Growth>(`/focus/${encodeURIComponent(questionId)}`, {
    method: "PUT",
    body: JSON.stringify({ active }),
  });

export const readCalls = () => call<Calls>("/calls");

/** One seller's pinned skills and how the after-call answers went, for owners
    and managers (GET /team; a seller gets 403). */
export type TeamSkill = Readonly<{
  question_id: string;
  title: string;
  active: boolean;
  done_calls: number;
  partly_calls?: number;
  not_done_calls: number;
  no_opportunity_calls?: number;
}>;
export type TeamSeller = Readonly<{
  person_id: string;
  name: string;
  active: readonly string[];
  missions: readonly TeamSkill[];
}>;
export type Team = Readonly<{
  max_active: number;
  people: readonly TeamSeller[];
}>;
export const readTeam = () => call<Team>("/team");

export const answerCall = (callId: string, questionId: string, done: boolean) =>
  call<unknown>(`/calls/${encodeURIComponent(callId)}/check`, {
    method: "PUT",
    body: JSON.stringify({ answers: [{ question_id: questionId, done }] }),
  });

export type PracticeAnswer = "yes" | "partly" | "not_yet" | "no_opportunity";
export type PracticeCheck = Readonly<{
  missions: readonly Readonly<{
    question_id: string;
    title: string;
    mission: string | null;
    answer: PracticeAnswer | null;
  }>[];
}>;
export const readCheck = (callId: string) =>
  call<PracticeCheck>(`/calls/${encodeURIComponent(callId)}/check`);
export const answerPractice = (
  callId: string,
  answers: Readonly<Record<string, PracticeAnswer>>,
) =>
  call<PracticeCheck>(`/calls/${encodeURIComponent(callId)}/check`, {
    method: "PUT",
    body: JSON.stringify({
      answers: Object.entries(answers).map(([question_id, answer]) => ({
        question_id,
        answer,
      })),
    }),
  });
