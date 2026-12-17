import { humanDetail } from "./chat-state";
/**
 * Founders Brain v0 (owner's order, 18 Dec 2026): the founder answers a short
 * interview, and Ask Dipak shows the founder's answer before Dipak's lesson.
 * Off for every workspace until an operator turns it on; then only owners and
 * admins may answer (GET/PUT /v1/sales-xray/founders-brain).
 */

const BASE = "/v1/sales-xray/founders-brain";

export type BrainQuestion = Readonly<{
  id: string;
  text: string;
  answer: string | null;
}>;

export type Brain =
  | Readonly<{ enabled: false }>
  | Readonly<{
      enabled: true;
      can_edit: boolean;
      questions: readonly BrainQuestion[];
      answered: number;
      total: number;
    }>;

export const MAX_ANSWER = 4000;

export class BrainError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function call(path: string, init: RequestInit = {}): Promise<Brain> {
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
    | (Brain & { detail?: unknown })
    | null;
  if (!response.ok || body === null) {
    const detail =
      humanDetail(body?.detail) ?? "Couldn’t reach Sales X-Ray just now.";
    throw new BrainError(response.status, detail);
  }
  return body;
}

export const readBrain = () => call("");

export const saveAnswer = (questionId: string, text: string) =>
  call(`/answers/${encodeURIComponent(questionId)}`, {
    method: "PUT",
    body: JSON.stringify({ text }),
  });

/** Where the interview opens: the first unanswered question, else the first. */
export function firstOpen(questions: readonly BrainQuestion[]): number {
  const index = questions.findIndex((question) => !question.answer);
  return index < 0 ? 0 : index;
}
