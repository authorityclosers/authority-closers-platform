/**
 * WhatsApp and first-response SLA calls for the Sales Xray CRM (/v1/lead-desk).
 * The organisation connects its own number; messages follow WhatsApp's rules
 * (free text for 24 hours after the person's last message, a template after).
 */

import { LeadsError } from "./leads-client";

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
  /** Whose phone a test of the first message goes to. */
  testPhone?: string | null;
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
};
export type WaStatus = {
  configured: boolean;
  numbers: WaNumber[];
  templates: WaTemplate[];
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
};
export type WaConversation = {
  configured: boolean;
  connected: boolean;
  numbers: WaNumber[];
  messages: WaMessage[];
  windowOpen: boolean;
  windowClosesAt?: string | null;
  optedIn: boolean;
  optInHow?: string | null;
  templates: WaTemplate[];
  /** What this chat takes from this person right now; none on an older API. */
  can?: ("files" | "voice" | "replies" | "reactions")[];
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
    throw new LeadsError(
      detail ?? "That didn't work. Try again.",
      response.status,
    );
  }
  return {
    body: (await response.json()) as T,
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
    text?: string;
    template?: string;
    language?: string;
    values?: string[];
    /** One of the workspace's WhatsApp files; `text` is its caption. */
    mediaId?: string;
    /** The message being answered. */
    replyToId?: string;
  },
): Promise<WaConversation> {
  return waCall<WaConversation>(`/leads/${leadId}/whatsapp`, {
    method: "POST",
    body: JSON.stringify({ commandId: crypto.randomUUID(), ...body }),
  });
}

/** The body of a template with its parts filled in, as the person reads it. */
export function filled(text: string, values: string[]): string {
  return text.replace(/\{\{(\d{1,2})\}\}/g, (whole, n: string) => {
    const value = values[Number(n) - 1];
    return value ? value : whole;
  });
}

/** "Free replies for 3 more hours" or the template rule, for the composer. */
export function windowLine(
  chat: WaConversation,
  now: Date = new Date(),
): string {
  if (!chat.windowOpen || !chat.windowClosesAt)
    // A lead from a form may never have written here: no "last message" then.
    return chat.messages.some((message) => message.direction === "in")
      ? "More than 24 hours since their last message: send an approved template."
      : "They haven't written to you here yet: start with an approved template.";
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
