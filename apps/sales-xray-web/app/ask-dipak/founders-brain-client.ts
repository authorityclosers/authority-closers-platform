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
      humanDetail(body?.detail) ?? "Couldn’t reach Sales XRay just now.";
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

export const skipQuestion = (questionId: string) =>
  call(`/skips/${encodeURIComponent(questionId)}`, { method: "PUT" });
