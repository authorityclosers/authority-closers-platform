/**
 * AI replies for the Sales Xray CRM (/v1/lead-desk/ai-replies): per organisation off,
 * suggest (a seller reviews each draft and taps send) or auto; answers only from the
 * organisation's own profile, and hands to a person on complaints, price talk,
 * uncertainty or a request for a person.
 */

import type { Thing } from "../chats/things-client";
import type { TaskKind } from "./leads-client";
import { waCall } from "./whatsapp-client";

export type AiMode = "off" | "suggest" | "auto";
/** How far the AI may go: it only answers, or it leads to a call or a visit. */
export type AiReach = "answers" | "leads";
export type AiChannel = "whatsapp" | "messenger" | "instagram";
export type Faq = { question: string; answer: string };
export type AiSettings = {
  mode: AiMode;
  channels: AiChannel[];
  quotePrices: boolean;
  businessName: string;
  about: string;
  offerings: string;
  faqs: Faq[];
  notes: string;
  ready: boolean;
  /** Sales Xray's AI is switched on for messages (in Admin, per environment). */
  available: boolean;
  /** Paused for now: no drafts until Sales Xray resumes them. */
  paused?: boolean;
  /** Auto: AI answers again when a person hasn't for this many minutes, in
   *  working hours and outside them. An older server doesn't say. */
  backIn?: number;
  backOut?: number;
  /** An older server doesn't say. */
  reach?: AiReach;
};
export type AiDraftStatus =
  | "queued"
  | "drafted"
  | "handoff"
  | "paused"
  | "failed";
export type AiDraft = {
  replyId?: string | null;
  /** Older answers had no status: a draft or a hand-off at once. */
  status?: AiDraftStatus;
  draft?: string | null;
  handoff: boolean;
  reason?: string | null;
  words: string;
  /** What goes along with it, for a page that asked for that. */
  offer?: AiOffer | null;
  /** Nothing was asked now: what AI found before for this very message. */
  earlier?: boolean;
};
/** AI looked at the newest message and made no draft: why, ready to show. */
export type AiEnded = {
  messageId: string;
  status: AiDraftStatus;
  reason?: string | null;
  words: string;
};
/** Whose chat it is on a channel; "name" is the teammate who has it (none: you).
 *  `who` answers the next message; `state` says how things stand now. */
export type AiTurnState = {
  who: "ai" | "person";
  why?: string | null;
  name?: string | null;
  state?: "ai" | "person" | "waiting_for_person" | "quiet";
  since?: string | null;
  /** When AI answers what waits, unless a person does before. */
  backAt?: string | null;
  /** A person keeps it: AI never comes back by itself. */
  keep?: boolean;
  /** A teammate who types in this chat now. */
  writing?: string | null;
  waitingSince?: string | null;
  /** The newest message that waits: every tap names the one it was shown for. */
  newestId?: string | null;
  count?: number;
  /** The message that waits, in their words, or what it is ("image"). */
  said?: string | null;
  kind?: string | null;
  /** They may want no more messages: nothing automatic goes until they write
   *  something else, a person answers or says that it was no stop. */
  rests?: boolean;
  /** They wrote so inside a longer message: what they write next and an answer
   *  don't lift it, only their yes or the tap "Not a stop". */
  firm?: boolean;
  /** Which wish of theirs that is: "Not a stop" names the one it was shown for. */
  held?: string | null;
  /** A teammate answered: automatic messages wait until that has reached them. */
  answered?: boolean;
};
/** The answer that stands ready for the newest message; `byAi` false: a plain line. */
export type AiReady = { messageId: string; text: string; byAi: boolean };
/** The same with what goes along: a thing of the shelf and answers to tap. */
export type AiOffer = AiReady & {
  thing?: Thing | null;
  buttons?: { title: string; thing?: string | null }[];
};
/** "Call me tomorrow at 5", or what we promised to come back with, one tap away;
 *  the lead's revision goes with it. */
export type AiFollowUp = {
  at: string;
  label: string;
  revision: number;
  /** asked: they named a time; promised: we said that we write to them. */
  why?: "asked" | "promised";
  /** The follow-up that stands on the lead now and would go. */
  replaces?: string | null;
  /** Our message that promised it: with this it can be put away. */
  messageId?: string | null;
};
/** What we promised to write, beside a follow-up that stays: one tap makes it a
 *  task, under the server's own id, so that two taps make one. */
export type AiOwed = {
  messageId: string;
  at: string;
  label: string;
  /** The follow-up on the lead that stays. */
  keeps?: string | null;
  task: { commandId: string; kind: TaskKind; title: string };
};
export type AiHandoff = { channel: AiChannel; reason: string; at: string };
export type AiLeadState = {
  channels: AiChannel[];
  mode: AiMode;
  ready: boolean;
  /** Sales Xray's AI is switched on for messages (in Admin, per environment). */
  available: boolean;
  /** Paused for now: no drafts until Sales Xray resumes them. */
  paused?: boolean;
  handoffs: AiHandoff[];
  /** Older answers had none: the chat's line then stays away. */
  turns?: Partial<Record<AiChannel, AiTurnState>>;
  readyNow?: Partial<Record<AiChannel, AiReady>>;
  /** WhatsApp, where a thing or buttons go along; seen and sent as one. */
  offers?: Partial<Record<AiChannel, AiOffer>>;
  followUp?: Partial<Record<AiChannel, AiFollowUp>>;
  owed?: Partial<Record<AiChannel, AiOwed>>;
  ended?: Partial<Record<AiChannel, AiEnded>>;
  /** What AI did here since this person last looked. */
  meanwhile?: Partial<Record<AiChannel, { answered: number; words: string }>>;
  /** This person may teach AI what it didn't know. */
  canTeach?: boolean;
  /** "What do I say?" is on for this company (leads/say/). */
  say?: boolean;
};

/** Why a person should answer, in the seller's words. */
export const HANDOFF_WORDS: Record<string, string> = {
  human: "They asked for a person.",
  complaint: "It sounds like a complaint.",
  not_interested: "They said they don't need this.",
  payment: "They wrote about a payment. Please check it and answer.",
  price: "Price question — best you answer this one.",
  discount: "They want a better price.",
  unsure: "The answer isn't in your business profile.",
  off_topic: "Not a sales question — AI left this one for you.",
  opt_out: "They asked to stop messages. Nothing automatic goes to them now.",
  may_stop: "They may want no more messages. Read it first.",
  call_only:
    "They want a call, not messages. Nothing automatic goes to them now.",
  not_text: "Not a text message — AI left this one for you.",
  window: "It's more than 24 hours since their last message.",
  no_profile:
    "Add your business profile in Settings → Integrations → AI replies.",
  blocked_reply:
    "The draft said something your profile doesn't, so it wasn't used.",
  repeated: "They sent the same words three times.",
  late: "Their message waited too long for AI.",
  thanks: "They only said thanks or ok. No reply is needed.",
  chat_cap: "AI wrote enough in this chat today.",
  time: "They want to agree on a time. Please answer this one.",
  close: "Ready to close: they said yes to what they want.",
  contract: "They ask about a contract or an agreement.",
  guarantee: "They want a promise. Only you can give one.",
  budget: "AI replies are paused for now.",
  off: "AI replies are switched off for now.",
  failed: "The AI couldn't answer just now.",
};

export function draftReply(
  leadId: string,
  body: {
    channel: AiChannel;
    accountId?: string | null;
    /** This page shows what goes along with a draft. */
    things?: boolean;
  },
  signal?: AbortSignal,
): Promise<AiDraft> {
  return waCall<AiDraft>(`/leads/${leadId}/ai-draft`, {
    signal,
    method: "POST",
    body: JSON.stringify(body),
  });
}

/** "Try it": the reply the AI would draft for a sample message (nothing is sent). */
export function tryReply(body: {
  message: string;
  channel?: AiChannel;
}): Promise<AiDraft> {
  return waCall<AiDraft>("/ai-replies/try", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function tryStatus(replyId: string): Promise<AiDraft> {
  return waCall<AiDraft>(`/ai-replies/try/${replyId}`);
}

/** Whether a queued draft is ready yet. */
export function draftStatus(
  leadId: string,
  replyId: string,
  signal?: AbortSignal,
): Promise<AiDraft> {
  return waCall<AiDraft>(`/leads/${leadId}/ai-draft/${replyId}`, { signal });
}

export function leadAi(leadId: string): Promise<AiLeadState> {
  return waCall<AiLeadState>(`/leads/${leadId}/ai`);
}

/** "Take over" (person) and "Give to AI" (ai): kept in the lead's history. */
export function setAiTurn(
  leadId: string,
  channel: AiChannel,
  who: AiTurnState["who"],
  /** The newest message on the screen. */
  messageId?: string | null,
): Promise<AiLeadState> {
  return waCall<AiLeadState>(`/leads/${leadId}/ai-turn`, {
    method: "POST",
    body: JSON.stringify({
      channel,
      who,
      ...(messageId ? { messageId } : {}),
    }),
  });
}

/** One tap on what waits, from the chat, the list or a notice. The server looks
 *  again: when they wrote since, nothing is done (409, in plain words). */
export function answerChat(
  leadId: string,
  channel: AiChannel,
  what:
    | "send_ready"
    | "let_ai"
    | "mine"
    | "keep"
    | "done"
    | "put_away"
    | "go_on",
  messageId?: string | null,
  /** With "send_ready": the words that were read; others never go. */
  text?: string,
  /** With "go_on": the wish for no more messages that was read (`held`). */
  held?: string | null,
): Promise<AiLeadState> {
  return waCall<AiLeadState>(`/leads/${leadId}/chat-answer`, {
    method: "POST",
    body: JSON.stringify({
      channel,
      what,
      messageId: messageId ?? null,
      ...(text ? { text } : {}),
      ...(held ? { held } : {}),
    }),
  });
}

/** A chat that needs this person, for the line on top of the screen they are on. */
export type ChatAlert = {
  key: string;
  leadId: string;
  channel: AiChannel;
  name: string;
  said: string;
  note: string;
  /** New when it should be heard again. */
  mark: string;
  messageId?: string | null;
  ready: boolean;
  answer?: string | null;
  canAi: boolean;
};
export type HereNow = { turn?: string | null; alerts?: ChatAlert[] };

/** This page, on this device: an app that only stands open on another one never
 *  ends the typing here. */
const DEVICE = Math.random().toString(36).slice(2, 14) || "page";

/** Where this person is in the app; the answer says what needs them. */
export function sayHere(
  body: {
    front: boolean;
    leadId?: string;
    channel?: AiChannel;
    doing?: "typing" | "recording" | "choosing";
  },
  keepalive = false,
): Promise<HereNow> {
  return waCall<HereNow>("/chats/here", {
    method: "POST",
    body: JSON.stringify({ ...body, device: DEVICE }),
    keepalive,
  });
}
