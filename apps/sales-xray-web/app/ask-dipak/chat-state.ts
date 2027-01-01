import type { OwnAsk } from "./founders-brain-client";

export type Language = "auto" | "en" | "hi" | "mr" | "hinglish";
export type Suggestion = Readonly<{ id: string; text: string }>;
export type ChatMessage = Readonly<{
  id: string;
  role: "user" | "assistant";
  text: string;
  request_id?: string;
  language?: Exclude<Language, "auto">;
  /** "founder": the workspace founder's own answer (Founders Brain), shown before Dipak's. */
  source?: "approved" | "diagnosis" | "fallback" | "ai" | "founder";
  /** The founder's answer belongs to this question of the interview. */
  founder_question?: string;
  founder_question_id?: string;
  /** Dipak's short tip under a founder's answer; one reply on screen. */
  tip?: boolean;
  /** The tip is the way to its lesson; its text is for app versions that always draw one. */
  way_only?: boolean;
  lesson_id?: string;
  related_lesson_id?: string;
  version?: string;
  translated?: boolean;
  translation_unavailable?: boolean;
  suggestions?: readonly Suggestion[];
  other?: string;
  label?: string;
  saved?: boolean;
  /** A made-up buyer's line in a role play. */
  practice?: boolean;
  /** The company's own practice buyer who speaks here. */
  buyer_card?: Readonly<{ id: string; name: string; who?: string }>;
  /** The founder hasn't said: the seller may ask, from under this reply. */
  ask_founder?: boolean;
  /** Asked from here: his question, and the answer once it is there. */
  founder_asked?: OwnAsk;
}>;
export type Conversation = Readonly<{
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  messages: readonly ChatMessage[];
  pending?: boolean;
}>;
export type Summary = Omit<Conversation, "messages"> & {
  saved_answers?: number;
};
export type ChatState = {
  active: string | null;
  screen?: "home" | "chat";
  mode?: "chat" | "mentor";
  draft: string;
  language: Language;
  introduced: boolean;
  challengeDismissed: string | null;
  pending?: {
    id: string;
    thread: string;
    text: string;
    after: string | null;
    suggestion_id?: string;
    /** Dipak's longer guidance after the founder's own answer. */
    more?: boolean;
    language: Language;
    accepted?: boolean;
  };
};
export const EMPTY_CHAT_STATE: ChatState = {
  active: null,
  draft: "",
  language: "auto",
  introduced: false,
  challengeDismissed: null,
};
const memory = new Map<string, ChatState>();
export const storageKey = (person: string, tenant: string) =>
  `ask-dipak-chat:v1:${person}:${tenant}`;
export function readState(key: string): ChatState {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) ?? "null");
    if (
      saved &&
      typeof saved.draft === "string" &&
      (saved.active === null || typeof saved.active === "string") &&
      ["auto", "en", "hi", "mr", "hinglish"].includes(saved.language)
    ) {
      const state = { ...EMPTY_CHAT_STATE, ...saved } as ChatState;
      memory.set(key, state);
      return state;
    }
  } catch {
    /* A blocked storage policy must not break chat. */
  }
  const remembered = memory.get(key);
  if (remembered) return remembered;
  try {
    const preferences = JSON.parse(
      localStorage.getItem(`${key}:preferences`) ?? "null",
    );
    if (preferences)
      return {
        ...EMPTY_CHAT_STATE,
        mode: preferences.mode === "chat" ? "chat" : "mentor",
        introduced: preferences.introduced === true,
        challengeDismissed:
          typeof preferences.challengeDismissed === "string"
            ? preferences.challengeDismissed
            : null,
        language: ["auto", "en", "hi", "mr", "hinglish"].includes(
          preferences.language,
        )
          ? preferences.language
          : "auto",
      };
  } catch {
    /* Optional preferences do not contain the private draft. */
  }
  return { ...EMPTY_CHAT_STATE };
}
export function saveState(key: string, state: ChatState) {
  memory.set(key, state);
  try {
    sessionStorage.setItem(key, JSON.stringify(state));
    localStorage.setItem(
      `${key}:preferences`,
      JSON.stringify({
        mode: state.mode === "chat" ? "chat" : "mentor",
        introduced: state.introduced,
        challengeDismissed: state.challengeDismissed,
        language: state.language,
      }),
    );
  } catch {
    /* In-memory tab switching still works. */
  }
}
export class ChatRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

const EVENT_STREAM = "text/event-stream";
const MAX_EVENT_LENGTH = 16 * 1024 * 1024;

async function readAnswerStream(
  response: Response,
  onPreview: (text: string) => void,
): Promise<Conversation | null> {
  const reader = response.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder();
  let buffered = "";
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) return null;
      buffered += decoder.decode(next.value, { stream: true });
      let boundary = buffered.indexOf("\n\n");
      while (boundary !== -1) {
        const message = buffered.slice(0, boundary);
        buffered = buffered.slice(boundary + 2);
        boundary = buffered.indexOf("\n\n");
        if (!message.startsWith("data: ")) continue;
        const frame = JSON.parse(message.slice(6));
        if (frame?.type === "preview" && typeof frame.text === "string") {
          onPreview(frame.text);
        } else if (frame?.type === "final") {
          return frame.conversation;
        } else if (frame?.type === "error") {
          throw new ChatRequestError(
            humanDetail(frame.detail) ??
              "Couldn’t load your chat. Your draft is kept. Try again.",
            typeof frame.status === "number" ? frame.status : 500,
          );
        }
      }
      if (buffered.length > MAX_EVENT_LENGTH) return null;
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** What the list of chats is kept under on this device (shell/ahead-steps.ts
 *  reads it before Ask Dipak is opened). */
export const LAST_CHATS = "ask:chats";

export async function chatRequest<T>(
  path = "",
  init: RequestInit = {},
  onPreview?: (text: string) => void,
): Promise<T> {
  const response = await fetch(
    `/v1/sales-xray/ask-dipak/conversations${path}`,
    {
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      ...init,
      headers: {
        accept: onPreview ? EVENT_STREAM : "application/json",
        ...(init.body ? { "content-type": "application/json" } : {}),
        ...init.headers,
      },
    },
  );
  const contentType = response.headers.get("content-type")?.split(";")[0];
  const data =
    response.ok && onPreview && contentType === EVENT_STREAM
      ? await readAnswerStream(response, onPreview)
      : await response.json().catch(() => null);
  if (!response.ok || !data)
    throw new ChatRequestError(
      humanDetail(data?.detail) ??
        "Couldn’t load your chat. Your draft is kept. Try again.",
      response.status,
    );
  const isList = path === "" || path === "/saved";
  const valid = isList
    ? Array.isArray(data.conversations)
    : init.method === "DELETE"
      ? data.deleted === true
      : typeof data.id === "string" && Array.isArray(data.messages);
  if (!valid)
    throw new Error("Couldn’t read your chat. Your draft is kept. Try again.");
  return data as T;
}
export const speechLanguage = (
  language: Language,
  recent?: ChatMessage["language"],
) => {
  const chosen = language === "auto" ? recent : language;
  return chosen === "mr" ? "mr-IN" : chosen === "en" ? "en-IN" : "hi-IN";
};

/** The server's own sentence, never a bare HTTP phrase like "Not Found". */
export function humanDetail(detail: unknown): string | undefined {
  if (typeof detail !== "string") return undefined;
  const text = detail.trim();
  if (!text || text.length > 280) return undefined;
  if (
    /^(not found|method not allowed|internal server error|bad gateway|service unavailable|gateway timeout|unauthorized|forbidden|bad request|unprocessable (entity|content)|too many requests|conflict|request timeout)\.?$/i.test(
      text,
    )
  )
    return undefined;
  return text;
}
