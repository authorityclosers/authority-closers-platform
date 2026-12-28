/**
 * WhatsApp and first-response SLA calls for the Sales Xray CRM (/v1/lead-desk).
 * The organisation connects its own number; messages follow WhatsApp's rules
 * (free text for 24 hours after the person's last message, a template after).
 */

import { LeadsError } from "./leads-client";
import type { WaMonthlyLimit } from "./whatsapp-money";

const BASE = "/v1/lead-desk";

export type AutoReplies = {
  firstReply: {
    on: boolean;
    /** A file of the workspace's, for a template that sends one. */
    mediaId?: string | null;
    template?: string | null;
    language?: string | null;
    consentQuestion?: string | null;
    /** form_yes: ad leads whose form said yes; every_lead: every new lead. */
    who?: "form_yes" | "every_lead";
    agreed?: boolean;
    agreedAt?: string | null;
  };
  outOfHours: { on: boolean; text?: string | null };
};
export type WaDispatchPolicy = {
  mode: "MANUAL_ONLY" | "DRY_RUN" | "ALLOWLIST_ONLY" | "LIVE" | null;
  allowlist: string[];
  paused: boolean;
  revision: number;
  enforced: boolean;
  globalStop: boolean;
};
/** What keeps a number's automatic replies from leads, and where that is cured
 *  (whatsapp/reach.py). */
export type WaBlock = {
  key: string;
  /** The one line. */
  short: string;
  reason: string;
  fix: string;
  /** A page here, or Meta's own. */
  page?: string | null;
  action?: string | null;
};
/** New leads who got no first message lately, and why. */
export type WaMissed = {
  days: number;
  count: number;
  reasons: { key: string; words: string; count: number }[];
};
export type WaMissedLeads = WaMissed & {
  leads: {
    leadId: string;
    name: string;
    at: string;
    reason: string;
    contacted: boolean;
    /** They have a WhatsApp number and a recorded yes. */
    ready: boolean;
    /** Only their yes to WhatsApp is missing. */
    needsYes?: boolean;
    /** Their message's id, the same for everyone who has the list open. */
    commandId?: string;
    values: string[];
  }[];
};
export type WaNumber = {
  id: string;
  displayNumber: string;
  verifiedName?: string | null;
  quality?: string | null;
  autoReplies: AutoReplies;
  dispatchPolicy?: WaDispatchPolicy;
  /** For owners and admins, in the settings only; the first to cure first. */
  blocks?: WaBlock[] | null;
  missed?: WaMissed | null;
  monthlyLimit?: WaMonthlyLimit | null;
  /** Whose phone a test of the first message goes to. */
  testPhone?: string | null;
};
/** One part of a template to fill in, by what it stands for. */
export type WaBlank = {
  means: "name" | "business" | "other";
  label: string;
  example: string;
};
export type WaTemplate = {
  name: string;
  language: string;
  category: string;
  status: string;
  text: string;
  parts: number;
  /** "document", "image" or "video" when it sends a file. */
  file?: string | null;
  rejectedReason?: string | null;
  /** What each value of a send stands for, in the order they go. */
  blanks?: WaBlank[];
  title?: string | null;
  footer?: string | null;
  buttons?: string[];
  /** Why it can't be sent, plainly (refused, resting, stopped). */
  why?: string | null;
  /** Asked for as about an enquiry; WhatsApp counts it as an offer. */
  turned?: boolean;
  /** WhatsApp lets its words be changed now. */
  editable?: boolean;
  /** Why this app can't send it although WhatsApp approved it. */
  cannot?: string | null;
  /** Its parts were named by whoever wrote it, not read from the words. */
  told?: boolean;
  /** In a chat: how well it fits this person now; null while it wouldn't be
   *  true of them ("sorry we missed your call" to somebody who never called). */
  fit?: number | null;
  /** The numbers that can send it. */
  numberIds?: string[];
  /** In a chat: rupees it counts for to this person, by our own estimate. */
  cost?: number | null;
};
export type WaStatus = {
  configured: boolean;
  numbers: WaNumber[];
  templates: WaTemplate[];
  /** What a message calls the business. */
  business?: string | null;
  /** The template just made or changed. */
  made?: { name: string; language: string } | null;
};
export type WaMessage = {
  id: string;
  direction: "in" | "out";
  kind: string;
  text?: string | null;
  template?: string | null;
  status: string;
  error?: string | null;
  auto?: string | null;
  at: string;
  by?: string | null;
  /** The message this one answers. */
  replyTo?: {
    id: string;
    text?: string | null;
    kind: string;
    direction: "in" | "out";
    by?: string | null;
  } | null;
  reactions?: { emoji: string; direction: "in" | "out"; by?: string | null }[];
  /** A place they sent. */
  place?: {
    latitude: number;
    longitude: number;
    name?: string | null;
    address?: string | null;
  } | null;
  contacts?: { name?: string | null; phones?: string[] }[];
  filename?: string | null;
  /** The page's own id of this send (chats/outbox.ts). */
  commandId?: string | null;
  /** A failed message that can go again as it is; missing on an older API. */
  again?: boolean;
  /** Sending it again as it is can't work. */
  useless?: boolean;
  /** Changed or taken back by whoever wrote it; one taken back has no words. */
  edited?: boolean;
  deleted?: boolean;
  /** What came in that isn't words or a file: "form", "order", "edit", "number". */
  what?: string | null;
  /** They listened to this voice note. */
  played?: boolean;
  /** The answers to tap under it, and what opens them when they are a list. */
  options?: { title: string; line?: string | null }[];
  opens?: string | null;
  /** The thing of the shelf that went, or that their tap asks for. */
  thing?: string | null;
  /** The small line of the list's row they tapped. */
  line?: string | null;
};
/** What to do after WhatsApp didn't take the newest message (`messageId`):
 *  "write_first" (they open `link` and send `text`), "call", "payment" or
 *  "test_mode". */
export type WaWay = {
  key: string;
  messageId: string;
  link?: string | null;
  text?: string | null;
  /** From when it may be tried once more; it never goes by itself. */
  againAt?: string | null;
};
export type WaConversation = {
  configured: boolean;
  connected: boolean;
  numbers: WaNumber[];
  messages: WaMessage[];
  windowOpen: boolean;
  windowClosesAt?: string | null;
  /** Their 24 hours are open, nothing holds the chat, no stop. */
  freely?: boolean;
  optedIn: boolean;
  optInHow?: string | null;
  templates: WaTemplate[];
  /** What a message calls the business. */
  business?: string | null;
  /** What this chat takes from this person right now; none on an older API. */
  can?: ("files" | "voice" | "replies" | "reactions" | "things")[];
  /** There are earlier messages than these. */
  older?: boolean;
  /** They asked us to stop, and haven't said yes since. */
  stopped?: boolean;
  /** Their stop stands until they write themselves. */
  stopFinal?: boolean;
  stoppedAt?: string | null;
  /** The no that stands now, also one that a person may still answer. */
  noAt?: string | null;
  /** Why nothing can go from here right now, in plain words. */
  held?: { key: string; words: string } | null;
  /** Missing on an older API. */
  way?: WaWay | null;
  /** What fills a template: their first name, the business, the seller. */
  fill?: {
    name?: string | null;
    business?: string | null;
    me?: string | null;
    /** The booked meeting's day and time. */
    when?: string | null;
  } | null;
  /** The team's ready messages, with {first_name} and the like in them. */
  quick?: { key: string; label: string; text: string }[];
  /** Their WhatsApp name, while the lead is only a number. */
  profile?: string | null;
  /** What matters about them, in one line; nothing known, nothing here. */
  about?: string | null;
};
/** Settings → WhatsApp → Not leads: numbers that never become leads. */
export type WaNotLead = { number: string; label?: string | null };
export type WaNotLeads = {
  revision: number;
  entries: WaNotLead[];
  /** Members' profile phones, left out too (not on this list). */
  team: number;
  canEdit: boolean;
};
export type WaThread = {
  leadId?: string | null;
  leadName: string;
  lastText?: string | null;
  lastAt: string;
  waiting: boolean;
  windowOpen: boolean;
};
export type Sla = {
  on: boolean;
  minutes: number;
  alertManagers: boolean;
  targets: number[];
};
export type SellerSla = {
  personId?: string | null;
  name: string;
  leads: number;
  inTime: number;
  breached: number;
  waiting: number;
  medianMinutes?: number | null;
};
export type LateLead = {
  leadId: string;
  leadName: string;
  seller: string;
  minutesLate: number;
};
export type SlaReport = {
  settings: Sla;
  start: string;
  end: string;
  sellers: SellerSla[];
  /** Leads waiting for a person past the target right now, the longest late first. */
  late?: LateLead[];
};

/** The answer, and whether WhatsApp refused what was sent: the server then
 *  answers 200 with the chat as it stands and X-WhatsApp-Error: 1. */
/** Somebody answered them while this was being written: nothing went, and the
 *  person decides whether it still should. */
export class ChatCrossed extends LeadsError {}

/** A price, day or promise in it differs from the founder's approved answer
 *  (say/): nothing went, and the words say what is right. */
export class MessageHeld extends LeadsError {}
/** Only the owner's own send carries it. */
export const asItIsPath = (asItIs?: boolean) => (asItIs ? "?asItIs=true" : "");

export async function waAnswer<T>(
  path: string,
  init: RequestInit = {},
): Promise<{ body: T; refused: boolean }> {
  const response = await fetch(`${BASE}${path}`, {
    credentials: "same-origin",
    cache: "no-store",
    ...init,
    headers: {
      accept: "application/json",
      ...(init.body ? { "content-type": "application/json" } : {}),
      ...(init.headers ?? {}),
    },
  });
  if (!response.ok) {
    let detail: string | undefined;
    try {
      const body = (await response.json()) as { detail?: unknown };
      if (typeof body.detail === "string") detail = body.detail;
    } catch {
      /* no body */
    }
    const words = detail ?? "That didn't work. Try again.";
    throw response.headers.get("x-chat-crossed") === "1"
      ? new ChatCrossed(words, response.status)
      : response.headers.get("x-message-held") === "1"
        ? new MessageHeld(words, response.status)
        : new LeadsError(words, response.status);
  }
  return {
    // 204: nothing to say.
    body: (response.status === 204 ? null : await response.json()) as T,
    refused: response.headers.get("x-whatsapp-error") === "1",
  };
}

export async function waCall<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  return (await waAnswer<T>(path, init)).body;
}

export const START_URL = `${BASE}/whatsapp/start`;

export function sendWhatsApp(
  leadId: string,
  body: {
    /** The send's own id: the same one again never sends twice. */
    commandId?: string;
    numberId?: string;
    /** A failed message to send once more as it was. */
    again?: string;
    text?: string;
    template?: string;
    language?: string;
    values?: string[];
    /** One of the workspace's WhatsApp files; `text` is its caption. */
    mediaId?: string;
    /** The message being answered. */
    replyToId?: string;
    /** The newest message on the sender's screen: an answer given since is
     *  shown to them first. */
    seenId?: string;
    /** The answer that stood ready, sent as it was. */
    ready?: boolean;
    /** A template picked because nothing else could go: it stays here once they
     *  have written. Only for a server that knows it (`way` in its answer). */
    closed?: boolean;
    /** A thing of the shelf by its id, as it stood on the screen (`mark`), and
     *  answers to tap; `text` goes in place of the thing's own words. */
    thing?: string;
    mark?: string;
    /** The product it offers: how many, at what price for one. */
    offer?: {
      productId: string;
      versionId?: string;
      pieces: number;
      each?: number;
    };
    options?: { thing?: string; title: string; line?: string }[];
    opens?: string;
  },
  signal?: AbortSignal,
  asItIs?: boolean,
): Promise<WaConversation> {
  return waCall<WaConversation>(
    `/leads/${leadId}/whatsapp${asItIsPath(asItIs)}`,
    {
      method: "POST",
      body: JSON.stringify({ commandId: crypto.randomUUID(), ...body }),
      signal,
    },
  );
}

/** They wrote STOP and haven't said yes since. */
export function askedToStop(chat: WaConversation): boolean {
  return chat.stopped ?? (!chat.optedIn && /\bstop/i.test(chat.optInHow ?? ""));
}

/** The body of a template with its parts filled in, as the person reads it. */
export { fill as filled } from "./wa-templates/blanks";

/** "Free replies for 3 more hours" or the template rule, for the composer. */
export function windowLine(
  chat: WaConversation,
  now: Date = new Date(),
): string {
  if (!chat.windowOpen || !chat.windowClosesAt)
    // A lead from a form may never have written here: no "last message" then.
    return chat.messages.some((message) => message.direction === "in")
      ? "Send a template: you can write freely once they answer."
      : "They haven't written yet: start with a template.";
  const minutes = Math.max(
    0,
    Math.round(
      (new Date(chat.windowClosesAt).getTime() - now.getTime()) / 60000,
    ),
  );
  if (minutes < 60) return `You can reply freely for ${minutes} more min.`;
  const hours = Math.round(minutes / 60);
  return `You can reply freely for ${hours} more hour${hours === 1 ? "" : "s"}.`;
}

/** In time as a share of the leads that have had their answer or ran out of time. */
export function inTimeShare(seller: SellerSla): string {
  const settled = seller.inTime + seller.breached;
  if (!settled) return "–";
  return `${Math.round((seller.inTime / settled) * 100)}%`;
}
