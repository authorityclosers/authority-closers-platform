/**
 * Chats (owner, 20 Oct 2026: "a better chat experience and not everything
 * confused on one panel"): every WhatsApp, Messenger and Instagram
 * conversation of the Sales Xray CRM in one inbox, read from the CRM's own
 * routes (/v1/lead-desk). A seller sees their own leads' chats; a manager
 * sees the team's.
 *
 * Reads accept any extra field the server adds later (owner, reply clock,
 * read marks) and work without it, so the screen never waits on the server.
 */

import type { AiTurnState } from "../leads/ai-replies-client";
import { LeadsError } from "../leads/leads-client";
import {
  sendSocial,
  type SocialConversation,
  type SocialInboxThread,
  type SocialThread,
} from "../leads/social-client";
import {
  askedToStop,
  sendWhatsApp,
  waAnswer,
  waCall,
  type WaConversation,
  type WaMessage,
  type WaTemplate,
  type WaThread,
} from "../leads/whatsapp-client";
import { displayName, displayNameOf } from "../display-name";
import { numbered } from "../leads/wa-templates/blanks";

export const CHATS_PATH = "/chats";
export const TEAM_CHAT_LABEL = "Team & partners";

export type ChatChannel = "whatsapp" | "messenger" | "instagram";

export const CHANNELS: ChatChannel[] = ["whatsapp", "messenger", "instagram"];

export const CHANNEL_LABEL: Record<ChatChannel, string> = {
  whatsapp: "WhatsApp",
  messenger: "Messenger",
  instagram: "Instagram",
};

/** One conversation in the list. Fields after `windowOpen` arrive later from the server. */
export type ChatThread = {
  key: string;
  channel: ChatChannel;
  leadId: string | null;
  leadName: string;
  lastText: string | null;
  lastAt: string;
  /** Their message is the newest: someone should answer. */
  waiting: boolean;
  windowOpen: boolean;
  accountId?: string | null;
  waId?: string | null;
  place?: string | null;
  lastKind?: string | null;
  lastDirection?: "in" | "out" | null;
  lastStatus?: string | null;
  /** Their first message after our last reply: when the reply clock started. */
  waitingSince?: string | null;
  /** Whose turn it is, as the server decides it for the whole app
   *  (ai_replies/brain.py); null where nobody's AI is (the team's own chats). */
  turn?: AiTurnState | null;
  ownerId?: string | null;
  ownerName?: string | null;
  binned?: boolean;
  /** Their messages since this person last opened the chat (server read marks). */
  unread?: number | null;
  /** Their WhatsApp number, for the search. */
  phone?: string | null;
  /** No name of their own yet: this is their WhatsApp name, or their number. */
  unnamed?: boolean;
  /** The newest message, and why it didn't go. */
  lastId?: string | null;
  lastError?: string | null;
};

export type ChatList = {
  threads: ChatThread[];
  /** The server says who owns each lead, so Mine and Unassigned can filter. */
  owners: boolean;
  /** The organisation's first-response target, when the list carries it. */
  sla?: Sla | null;
};

export type Sla = { on: boolean; minutes: number };

type Extra = Partial<
  Pick<
    ChatThread,
    | "key"
    | "accountId"
    | "waId"
    | "place"
    | "lastKind"
    | "lastDirection"
    | "lastStatus"
    | "waitingSince"
    | "turn"
    | "ownerId"
    | "ownerName"
    | "binned"
    | "unread"
    | "phone"
    | "lastId"
    | "lastError"
  >
> & { profile?: string | null };

/** The address of one chat, for "Open in Chats" elsewhere in the app. */
export function chatHref(
  channel: ChatChannel,
  leadId: string,
  accountId?: string | null,
): string {
  return `${CHATS_PATH}#chat=${[channel, leadId, accountId].filter(Boolean).join(":")}`;
}

/** Two references to one conversation (an account id may be missing on one). A
 *  lead has one WhatsApp chat, whichever of our numbers they wrote to. */
export function sameThread(
  a: Pick<ChatThread, "channel" | "leadId" | "accountId">,
  b: Pick<ChatThread, "channel" | "leadId" | "accountId">,
): boolean {
  return (
    a.channel === b.channel &&
    !!a.leadId &&
    a.leadId === b.leadId &&
    (a.channel === "whatsapp" ||
      !a.accountId ||
      !b.accountId ||
      a.accountId === b.accountId)
  );
}

/** The same conversation keeps the same key across reads. */
export function threadKey(
  channel: ChatChannel,
  leadId: string | null,
  accountId?: string | null,
  fallback = "",
): string {
  return [channel, leadId ?? `none-${fallback}`, accountId ?? ""]
    .filter((part, index) => index < 2 || part)
    .join(":");
}

/** A lead saved as a number only: no letter in its name. */
export const isNumber = (name: string) => !!name.trim() && !/\p{L}/u.test(name);

/** "~Asha": the name they gave themselves on WhatsApp, not one we saved. */
export const selfNamed = (profile: string) => `~${displayName(profile)}`;

function toThread(
  row: (SocialInboxThread | WaThread) & Extra,
  channel: ChatChannel,
  index: number,
): ChatThread {
  const waId =
    channel === "whatsapp" &&
    !row.leadId &&
    row.accountId &&
    typeof row.waId === "string" &&
    /^[0-9]{6,20}$/.test(row.waId) &&
    typeof row.key === "string" &&
    row.key.startsWith(`whatsapp:${row.accountId}:`)
      ? row.waId
      : null;
  const unnamed = !row.leadName || isNumber(row.leadName);
  return {
    key:
      (waId && row.key) ||
      threadKey(channel, row.leadId ?? null, row.accountId, String(index)),
    channel,
    ...(waId ? { waId } : {}),
    leadId: row.leadId ?? null,
    // No name yet: say so, not just the app's name (owner, 22 Oct 2026).
    leadName:
      unnamed && row.profile
        ? selfNamed(row.profile)
        : row.leadName
          ? displayName(row.leadName)
          : `New ${CHANNEL_LABEL[channel]} contact`,
    ...(unnamed && row.leadId ? { unnamed: true } : {}),
    lastText: row.lastText ?? null,
    lastAt: row.lastAt,
    waiting: Boolean(row.waiting),
    windowOpen: Boolean(row.windowOpen),
    accountId: row.accountId ?? null,
    place: row.place ?? null,
    lastKind: row.lastKind ?? null,
    lastDirection: row.lastDirection ?? (row.waiting ? "in" : null),
    lastStatus: row.lastStatus ?? null,
    waitingSince: row.waitingSince ?? null,
    turn: row.turn && typeof row.turn === "object" ? row.turn : null,
    ownerId: row.ownerId ?? null,
    ownerName: displayNameOf(row.ownerName ?? null),
    ...(row.binned ? { binned: true } : {}),
    unread: typeof row.unread === "number" ? row.unread : null,
    phone: row.phone ?? null,
    lastId: row.lastId ?? null,
    lastError: row.lastError ?? null,
  };
}

const isRow = (value: unknown): value is SocialInboxThread =>
  !!value &&
  typeof (value as SocialInboxThread).lastAt === "string" &&
  typeof (value as SocialInboxThread).leadName === "string";

/** Somebody of the company has to answer here: AI doesn't, or not yet. */
export function needsPerson(thread: ChatThread): boolean {
  if (!thread.waiting || thread.binned) return false;
  const state = thread.turn?.state;
  return !state || state === "waiting_for_person" || state === "person";
}

/** AI has what waits here. */
export const withAi = (thread: ChatThread) =>
  thread.waiting && thread.turn?.state === "ai";

const rank = (thread: ChatThread) =>
  !thread.turn?.state ? 2 : needsPerson(thread) ? 0 : withAi(thread) ? 1 : 2;

/** Where it stands in a computer's list: who waits for a person, what AI has
 *  in hand, and all others. */
export const groupOf = (thread: ChatThread) =>
  (["waits", "ai", "rest"] as const)[rank(thread)];

/** Since when a person is owed an answer that can still be written; else null. */
const owedSince = (thread: ChatThread) =>
  rank(thread) === 0 && thread.windowOpen && thread.waitingSince
    ? new Date(thread.waitingSince).getTime()
    : null;

/** Who needs a person first and of them the longest wait, then what AI has in
 *  hand, then the newest first, as people know it. */
export function sortThreads(threads: ChatThread[]): ChatThread[] {
  return [...threads].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (owedSince(a) ?? Infinity) - (owedSince(b) ?? Infinity) ||
      new Date(b.lastAt).getTime() - new Date(a.lastAt).getTime(),
  );
}

function slaOf(value: unknown): Sla | null {
  const sla = value as Partial<Sla> | null;
  return sla && typeof sla.minutes === "number" && sla.minutes > 0
    ? { on: sla.on !== false, minutes: sla.minutes }
    : null;
}

/** GET /chats: the three channels in one list, with the reply target. */
function fromChats(value: unknown): ChatList | null {
  const body = value as { threads?: unknown; sla?: unknown } | null;
  if (!body || !Array.isArray(body.threads)) return null;
  const rows = (body.threads as unknown[]).filter(isRow) as ((
    | SocialInboxThread
    | WaThread
  ) &
    Extra & { channel?: unknown })[];
  const threads = rows
    .filter((row) => CHANNELS.includes(row.channel as ChatChannel))
    .map((row, index) => toThread(row, row.channel as ChatChannel, index));
  const seen = new Set<string>();
  return {
    threads: sortThreads(threads).filter((thread) => {
      // One row a person: a lead has one WhatsApp chat (sameThread).
      const one =
        thread.channel === "whatsapp" && thread.leadId
          ? `whatsapp:${thread.leadId}`
          : thread.key;
      if (seen.has(one)) return false;
      seen.add(one);
      return true;
    }),
    owners: rows.some((row) => "ownerId" in row),
    sla: slaOf(body.sla),
  };
}

/**
 * Every conversation of the last month across the three channels, in one read
 * (GET /chats); `days` looks further back. An older server without it answers
 * from the two inboxes.
 */
export async function readChats(days?: number): Promise<ChatList> {
  try {
    const list = fromChats(
      await waCall<unknown>(days ? `/chats?days=${days}` : "/chats"),
    );
    if (list) return list;
  } catch (reason) {
    if (
      !(reason instanceof LeadsError) ||
      (reason.status !== 404 && reason.status !== 405)
    )
      throw reason;
  }
  return readInboxes();
}

/**
 * The same from the WhatsApp and the Messenger/Instagram inboxes. A channel
 * the organisation hasn't connected simply adds nothing; only when nothing
 * answers at all is it an error.
 */
async function readInboxes(): Promise<ChatList> {
  const [social, whatsapp] = await Promise.allSettled([
    waCall<unknown>("/social/inbox"),
    waCall<unknown>("/whatsapp/inbox"),
  ]);
  if (social.status === "rejected" && whatsapp.status === "rejected") {
    const reason = social.reason as unknown;
    throw reason instanceof LeadsError
      ? reason
      : new LeadsError("Your chats didn't load. Try again.", 0);
  }
  const rows = (result: PromiseSettledResult<unknown>) =>
    result.status === "fulfilled" && Array.isArray(result.value)
      ? (result.value as unknown[]).filter(isRow)
      : [];
  const socialRows = rows(social) as (SocialInboxThread & Extra)[];
  const waRows = rows(whatsapp) as (WaThread & Extra)[];
  const threads = [
    ...waRows.map((row, index) => toThread(row, "whatsapp", index)),
    ...socialRows.map((row, index) =>
      toThread(
        row,
        row.channel === "instagram" ? "instagram" : "messenger",
        index,
      ),
    ),
  ];
  // Two rows can share a key only when the server leaves out the account;
  // the newest stays.
  const seen = new Set<string>();
  const unique = sortThreads(threads).filter((thread) => {
    if (seen.has(thread.key)) return false;
    seen.add(thread.key);
    return true;
  });
  return {
    threads: unique,
    owners: [...socialRows, ...waRows].some((row) => "ownerId" in row),
  };
}

/** The organisation's first-response target, when it has one. */
export async function readSla(): Promise<Sla | null> {
  try {
    return slaOf(await waCall<unknown>("/sla"));
  } catch {
    return null;
  }
}

/* ---------- One conversation ---------- */

export type ChatMessage = {
  id: string;
  direction: "in" | "out";
  kind: string;
  text: string | null;
  template?: string | null;
  status: string;
  error?: string | null;
  auto?: string | null;
  humanAgent?: boolean;
  at: string;
  by?: string | null;
  /** WhatsApp: the message this one answers, and the reactions on it. */
  replyTo?: WaMessage["replyTo"];
  reactions?: WaMessage["reactions"];
  /** A file still on its way out, shown from this phone. */
  localUrl?: string;
  place?: WaMessage["place"];
  contacts?: WaMessage["contacts"];
  filename?: string | null;
  /** The page's own id of this send (outbox.ts). */
  commandId?: string | null;
  /** A failed message the server can send again as it is; undefined where it
   *  never says (Messenger, Instagram, an older API). */
  again?: boolean;
  /** Sending it again as it is can't work (WhatsApp only). */
  useless?: boolean;
  /** WhatsApp: changed or taken back by whoever wrote it. */
  edited?: boolean;
  deleted?: boolean;
  /** WhatsApp: a form's answers, an order, an edit alone, a new number. */
  what?: string | null;
  /** WhatsApp: they listened to our voice note. */
  played?: boolean;
  /** WhatsApp: the answers to tap under it, and what opens them as a list. */
  options?: WaMessage["options"];
  opens?: string | null;
  /** The thing of the shelf that went, or that their tap asks for. */
  thing?: string | null;
  /** The small line of the list's row they tapped. */
  line?: string | null;
  /** Not with the server yet: how it stands in the outbox (outbox.ts). */
  local?: {
    id: string;
    state: "waiting" | "sending" | "ask" | "failed";
    /** It was tried and will be again by itself. */
    stuck: boolean;
    /** The server did answer: it isn't the internet. */
    line: boolean;
    lost: boolean;
    /** It waits for the right price, day or promise (leads/say/). */
    held?: boolean;
  };
};

export type ChatDetail = {
  channel: ChatChannel;
  place: string;
  accountId: string | null;
  messages: ChatMessage[];
  windowOpen: boolean;
  windowClosesAt: string | null;
  /** Meta's Human Agent tag: a person may still answer within 7 days. */
  humanAgent: boolean;
  teamChat?: { connected: boolean };
  /** WhatsApp only: the approved templates and the person's opt-in. */
  templates: WaTemplate[];
  optedIn: boolean;
  optInHow?: string | null;
  /** Other conversations with this lead on the same channel (another Page). */
  others: { accountId: string; place: string }[];
  /** WhatsApp: files, voice notes, replies and reactions, where the server
   *  takes them. */
  can?: WaConversation["can"];
  /** Earlier messages than these can be read. */
  older?: boolean;
  /** They asked us to stop, and haven't said yes since. */
  stopped?: boolean;
  /** Their stop stands until they write themselves. */
  stopFinal?: boolean;
  /** When the no was that stands now, also one that a person may still answer.
   *  Undefined: this server doesn't say. */
  noAt?: string | null;
  /** Why nothing can go from here right now, in plain words. */
  held?: { key: string; words: string } | null;
  /** WhatsApp didn't take the last message: the one way on. Missing on an
   *  older API. */
  way?: WaConversation["way"];
  fill?: WaConversation["fill"];
  quick?: WaConversation["quick"];
  /** What matters about them, in one line. */
  about?: string | null;
  /** Their WhatsApp name, while the lead is only a number. */
  profile?: string | null;
  /** Which of our numbers answers, where the server doesn't pick it itself. */
  sendFrom?: string;
  /** The template new leads get by themselves: never for somebody who wrote. */
  welcome?: string | null;
  /** Their 24 hours are open and nothing holds the chat: words cost nothing. */
  freely?: boolean;
};

function fromSocial(
  chat: SocialConversation,
  channel: ChatChannel,
  accountId?: string | null,
): ChatDetail | null {
  const mine = (chat.threads ?? []).filter(
    (thread) => thread.channel === channel,
  );
  const pick: SocialThread | undefined =
    mine.find((thread) => accountId && thread.accountId === accountId) ??
    mine[0];
  if (!pick) return null;
  return {
    channel,
    place: pick.place,
    accountId: pick.accountId,
    messages: pick.messages.map((message) => ({
      id: message.id,
      direction: message.direction,
      kind: message.kind,
      text: message.text ?? null,
      status: message.status,
      error: message.error ?? null,
      auto: message.auto ?? null,
      humanAgent: Boolean(message.humanAgent),
      at: message.at,
      by: message.by ?? null,
    })),
    windowOpen: pick.windowOpen,
    windowClosesAt: pick.windowClosesAt ?? null,
    humanAgent: pick.humanAgent,
    templates: [],
    optedIn: false,
    others: mine
      .filter((thread) => thread !== pick)
      .map((thread) => ({ accountId: thread.accountId, place: thread.place })),
  };
}

/** Why nothing can go, from what an older API says about the number. */
function heldBy(chat: WaConversation): ChatDetail["held"] {
  if ("held" in chat) return chat.held ?? null;
  const number = chat.numbers?.[0];
  if (chat.connected === false || !number)
    return {
      key: "disconnected",
      words: "This WhatsApp number isn't connected.",
    };
  const policy = number.dispatchPolicy;
  if (policy?.enforced && policy.globalStop)
    return { key: "stopped", words: "WhatsApp sending is switched off." };
  if (policy?.enforced && policy.paused)
    return { key: "paused", words: "WhatsApp sending is paused." };
  return null;
}

export function toMessage(message: WaMessage): ChatMessage {
  return {
    id: message.id,
    direction: message.direction,
    kind: message.kind,
    text: message.text ?? null,
    template: message.template ?? null,
    status: message.status,
    error: message.error ?? null,
    auto: message.auto ?? null,
    at: message.at,
    by: message.by ?? null,
    replyTo: message.replyTo ?? null,
    reactions: message.reactions ?? [],
    place: message.place ?? null,
    contacts: message.contacts ?? [],
    filename: message.filename ?? null,
    commandId: message.commandId ?? null,
    again: message.again,
    useless: Boolean(message.useless),
    edited: Boolean(message.edited),
    deleted: Boolean(message.deleted),
    what: message.what ?? null,
    played: Boolean(message.played),
    options: message.options ?? [],
    opens: message.opens ?? null,
    thing: message.thing ?? null,
    line: message.line ?? null,
  };
}

export function fromWhatsApp(
  chat: WaConversation,
  accountId?: string | null,
): ChatDetail {
  // A server that says "older" picks the number they wrote to by itself and
  // names it first; before that the chat's own number is the one that answers.
  const own =
    "older" in chat
      ? undefined
      : chat.numbers?.find((each) => each.id === accountId);
  const number = own ?? chat.numbers?.[0];
  const first = number?.autoReplies?.firstReply;
  return {
    channel: "whatsapp",
    place: number
      ? `WhatsApp · ${number.verifiedName || number.displayNumber}`
      : "WhatsApp",
    accountId: number?.id ?? null,
    messages: (chat.messages ?? []).map(toMessage),
    windowOpen: chat.windowOpen,
    windowClosesAt: chat.windowClosesAt ?? null,
    humanAgent: false,
    templates: (chat.templates ?? [])
      .filter((template) => template.status === "APPROVED")
      .map(numbered),
    optedIn: Boolean(chat.optedIn),
    optInHow: chat.optInHow ?? null,
    can: chat.can ?? [],
    others: [],
    // An older API sends the newest 200 and doesn't say whether that is all.
    older: chat.older ?? (chat.messages ?? []).length >= 200,
    stopped: askedToStop(chat),
    stopFinal: !!chat.stopFinal,
    noAt: chat.noAt,
    held: heldBy(chat),
    way: chat.way,
    fill: {
      name: chat.fill?.name ?? null,
      business:
        chat.fill?.business || chat.business || number?.verifiedName || null,
      me: chat.fill?.me ?? null,
      when: chat.fill?.when ?? null,
    },
    quick: chat.quick ?? [],
    profile: chat.profile ?? null,
    about: chat.about ?? null,
    welcome: first?.template ?? null,
    freely: Boolean(chat.freely),
    ...(own && chat.numbers.length > 1 ? { sendFrom: own.id } : {}),
  };
}

export type ThreadAddress = Pick<
  ChatThread,
  "channel" | "leadId" | "accountId" | "waId"
>;

function teamThreadPath(thread: ThreadAddress): string | null {
  const { channel, leadId, accountId, waId } = thread;
  if (channel !== "whatsapp" || leadId || !accountId || !waId) return null;
  return `/whatsapp/chats/${encodeURIComponent(accountId)}/${encodeURIComponent(waId)}`;
}

function fromTeamWhatsApp(chat: WaConversation): ChatDetail {
  return {
    ...fromWhatsApp(chat),
    held: null,
    stopped: false,
    teamChat: { connected: chat.connected && chat.configured },
  };
}

export async function sendTeamReply(
  thread: ThreadAddress,
  text: string,
  { commandId, signal }: Sending,
): Promise<ChatDetail | null> {
  const path = teamThreadPath(thread);
  if (!path) return null;
  const chat = await waCall<WaConversation>(path, {
    method: "POST",
    body: JSON.stringify({ commandId, text }),
    signal,
  });
  return fromTeamWhatsApp(chat);
}

/** Not team: this chat becomes a lead's, with everything in it. Its lead. */
export async function makeLead(
  thread: ThreadAddress,
  commandId: string,
): Promise<string> {
  const made = await waCall<{ leadId: string }>(
    `${teamThreadPath(thread)}/lead`,
    { method: "POST", body: JSON.stringify({ commandId }) },
  );
  return made.leadId;
}

/** One conversation on one channel, oldest message first. */
export async function readThread(
  thread: ThreadAddress,
  signal?: AbortSignal,
): Promise<ChatDetail | null> {
  if (!thread.leadId) {
    const path = teamThreadPath(thread);
    if (!path) return null;
    const chat = await waCall<WaConversation>(path, { signal });
    return Array.isArray(chat?.messages) ? fromTeamWhatsApp(chat) : null;
  }
  const lead = encodeURIComponent(thread.leadId);
  if (thread.channel === "whatsapp") {
    const chat = await waCall<WaConversation>(`/leads/${lead}/whatsapp`, {
      signal,
    });
    return Array.isArray(chat?.messages)
      ? fromWhatsApp(chat, thread.accountId)
      : null;
  }
  const chat = await waCall<SocialConversation>(`/leads/${lead}/social`, {
    signal,
  });
  return Array.isArray(chat?.threads)
    ? fromSocial(chat, thread.channel, thread.accountId)
    : null;
}

/** What `GET /chats/news` says; null: nothing since `mark`. */
export type ChatNews = {
  mark: string;
  /** Changes with the chat's newest messages, their words and ticks. */
  chat?: string | null;
  /** The chat's newest message. */
  last?: string | null;
  /** An answer that goes by itself is being written. */
  ai: boolean;
  /** The teammate at the keys. */
  typing?: string | null;
  /** Changes when a message came or went in any chat. */
  list?: string | null;
};

export async function readNews(of: {
  leadId?: string;
  channel?: ChatChannel;
  list: boolean;
  mark?: string;
  signal?: AbortSignal;
}): Promise<ChatNews | null> {
  const query = new URLSearchParams();
  if (of.leadId && of.channel) {
    query.set("lead", of.leadId);
    query.set("channel", of.channel);
  }
  if (of.list) query.set("list", "true");
  if (of.mark) query.set("mark", of.mark);
  const news = await waCall<ChatNews | null>(`/chats/news?${query}`, {
    signal: of.signal,
  });
  if (news === null) return null;
  // Something else answered (a page, an older server): not news.
  if (typeof news?.mark !== "string")
    throw new LeadsError("No news here.", 404);
  return news;
}

/** The messages before this one, oldest first, and whether there are more. */
export async function readEarlier(
  leadId: string,
  before: string,
): Promise<{ messages: ChatMessage[]; older: boolean }> {
  const chat = await waCall<WaConversation>(
    `/leads/${encodeURIComponent(leadId)}/whatsapp?before=${encodeURIComponent(before)}`,
  );
  return {
    messages: (chat.messages ?? []).map(toMessage),
    older: Boolean(chat.older),
  };
}

/** Each send carries its own id: the same one again never sends twice. */
export type Sending = {
  commandId: string;
  signal?: AbortSignal;
  /** The owner sends it past a hold (leads/say/). */
  asItIs?: boolean;
};

/**
 * Send a written reply on Messenger or Instagram. Meta's refusal comes back as
 * the newest message with status "failed" and its reason.
 */
export async function sendSocialText(
  thread: ThreadAddress,
  text: string,
  humanAgent: boolean,
  { commandId, signal, asItIs }: Sending,
  seen: { seenId?: string; ready?: boolean } = {},
): Promise<ChatDetail | null> {
  const channel = thread.channel as "messenger" | "instagram";
  const next = await sendSocial(
    thread.leadId ?? "",
    {
      commandId,
      channel,
      accountId: thread.accountId ?? "",
      text,
      humanAgent,
      ...seen,
    },
    signal,
    asItIs,
  );
  return fromSocial(next, channel, thread.accountId);
}

/** Send words, a template or one of the workspace's files on WhatsApp. */
export async function sendOnWhatsApp(
  thread: ThreadAddress,
  body: Omit<Parameters<typeof sendWhatsApp>[1], "commandId">,
  { commandId, signal, asItIs }: Sending,
): Promise<ChatDetail> {
  return fromWhatsApp(
    await sendWhatsApp(
      thread.leadId ?? "",
      { commandId, ...body },
      signal,
      asItIs,
    ),
    thread.accountId,
  );
}

/** One of the workspace's WhatsApp files: a price list, a brochure. */
export type WaFile = {
  id: string;
  label: string;
  kind: string;
  filename: string;
  sizeBytes: number;
};

export async function readWaFiles(signal?: AbortSignal): Promise<WaFile[]> {
  const files = await waCall<WaFile[]>("/whatsapp/media", { signal });
  return Array.isArray(files) ? files : [];
}

const MB = 1024 * 1024;
/** WhatsApp's own limits, the server's too: pictures 5 MB, the rest 16 MB. */
const PICTURE_MAX = 5 * MB;
const FILE_MAX = 16 * MB;

/** Why this file can't go, in plain words; null when it can. Asked before
 *  anything leaves the phone, so nobody waits for an upload that fails. */
export function tooBig(file: File): string | null {
  const picture = file.type.startsWith("image/");
  const most = picture ? PICTURE_MAX : FILE_MAX;
  if (file.size <= most) return null;
  const size = `${(Math.ceil((file.size / MB) * 10) / 10).toLocaleString("en-IN")} MB`;
  return picture
    ? `This picture is ${size}. WhatsApp takes pictures up to 5 MB.`
    : `This file is ${size}. You can send files up to 16 MB here.`;
}

/** Send a file from this phone to this one chat; it joins no shared list. */
export async function sendPhoneFile(
  thread: ThreadAddress,
  file: File,
  {
    text = "",
    voice = false,
    replyToId,
    numberId,
    seenId,
    offerId,
  }: {
    /** The lead's offer this file is: sent once it went out. */
    offerId?: string;
    text?: string;
    voice?: boolean;
    replyToId?: string;
    numberId?: string;
    seenId?: string;
  },
  { commandId, signal, asItIs }: Sending,
): Promise<ChatDetail> {
  const query = new URLSearchParams({
    commandId,
    filename: file.name.slice(0, 200),
    ...(voice ? { voice: "1" } : {}),
    ...(numberId ? { numberId } : {}),
    ...(replyToId ? { replyToId } : {}),
    ...(seenId ? { seenId } : {}),
    ...(asItIs ? { asItIs: "true" } : {}),
    ...(offerId ? { offerId } : {}),
  });
  return fromWhatsApp(
    await waCall<WaConversation>(
      `/leads/${encodeURIComponent(thread.leadId ?? "")}/whatsapp/file?${query}`,
      {
        method: "POST",
        body: file,
        signal,
        headers: {
          "content-type": file.type || "application/octet-stream",
          ...(text ? { "x-caption": encodeURIComponent(text) } : {}),
        },
      },
    ),
    thread.accountId,
  );
}

/** React to one message; an empty emoji takes ours back. `refused` when
 *  WhatsApp didn't take it: the chat comes back without it. */
export async function sendReaction(
  leadId: string,
  messageId: string,
  emoji: string,
): Promise<{ chat: ChatDetail; refused: boolean }> {
  const { body, refused } = await waAnswer<WaConversation>(
    `/leads/${encodeURIComponent(leadId)}/whatsapp/messages/${encodeURIComponent(messageId)}/reaction`,
    {
      method: "POST",
      body: JSON.stringify({ commandId: crypto.randomUUID(), emoji }),
    },
  );
  return { chat: fromWhatsApp(body), refused };
}

/** They said yes to WhatsApp: note how, in the seller's own words, so a
 *  template may go to them. */
export async function recordOptIn(
  leadId: string,
  how: string,
  /** The no that stood on the screen: a yes answers no other one. */
  noAt?: string | null,
): Promise<ChatDetail> {
  return fromWhatsApp(
    await waCall<WaConversation>(
      `/leads/${encodeURIComponent(leadId)}/whatsapp/opt-in`,
      {
        method: "POST",
        body: JSON.stringify({
          commandId: crypto.randomUUID(),
          agreed: true,
          how: how.trim(),
          ...(noAt === undefined ? {} : { noAt }),
        }),
      },
    ),
  );
}

/** Who can write now, and what to do when they can't, in few words. */
export function composerState(
  detail: ChatDetail,
  now: Date = new Date(),
): { canWrite: boolean; line: string; tone: "neutral" | "warn" } {
  const no = (line: string) => ({
    canWrite: false,
    line,
    tone: "neutral" as const,
  });
  const closed =
    !detail.windowOpen ||
    (!!detail.windowClosesAt && new Date(detail.windowClosesAt) <= now);
  if (detail.teamChat && !detail.teamChat.connected)
    return no("Connect this WhatsApp number again to reply.");
  if (detail.teamChat && closed)
    return no("You can answer when they write again.");
  if (detail.held || detail.stopped) return no("");
  if (!closed) {
    const closes = detail.windowClosesAt
      ? new Date(detail.windowClosesAt).getTime() - now.getTime()
      : null;
    if (closes !== null && closes < 60 * 60 * 1000)
      return {
        canWrite: true,
        line: `${Math.max(1, Math.round(closes / 60000))} min left to reply`,
        tone: "warn",
      };
    return { canWrite: true, line: "", tone: "neutral" };
  }
  // WhatsApp: the template bar, or their yes, stands where the box was.
  if (detail.channel === "whatsapp") return no("");
  if (detail.humanAgent)
    return {
      canWrite: true,
      line: "You can answer for 7 days after their message.",
      tone: "neutral",
    };
  return no("You can answer when they write again.");
}

/* ---------- Reading the list ---------- */

/* ---------- Seen marks (this browser only, ids and times) ---------- */

const SEEN_LIMIT = 300;
const seenKey = (personId: string) =>
  `sx.chats.seen:${encodeURIComponent(personId)}`;

export type SeenMarks = Record<string, string>;

export function readSeen(personId: string): SeenMarks {
  try {
    const value: unknown = JSON.parse(
      localStorage.getItem(seenKey(personId)) ?? "{}",
    );
    if (!value || typeof value !== "object") return {};
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    );
  } catch {
    return {};
  }
}

/** Remember that this person has seen the chat up to its newest message. */
export function markSeen(
  personId: string,
  marks: SeenMarks,
  thread: Pick<ChatThread, "key" | "lastAt">,
): SeenMarks {
  if (marks[thread.key] && marks[thread.key] >= thread.lastAt) return marks;
  const next = Object.fromEntries(
    Object.entries({ ...marks, [thread.key]: thread.lastAt })
      .sort((a, b) => (a[1] < b[1] ? 1 : -1))
      .slice(0, SEEN_LIMIT),
  );
  try {
    localStorage.setItem(seenKey(personId), JSON.stringify(next));
  } catch {
    /* storage off: the dot simply comes back next time */
  }
  return next;
}

/**
 * Unread: they wrote after this person last read the chat. The server's count
 * (read marks, every device) decides; a chat read here since that count, up to
 * its newest message, stays read until the next count catches up. Without the
 * server's count, this browser's marks decide.
 */
export function isUnread(thread: ChatThread, marks: SeenMarks): boolean {
  const seen = marks[thread.key];
  const readHere = !!seen && seen >= thread.lastAt;
  if (typeof thread.unread === "number") return thread.unread > 0 && !readHere;
  return thread.waiting && !readHere;
}

/**
 * How many people wait for a person: the one number on Chats, the browser's tab
 * and Home. Reading a chat takes nobody off it; an answer, AI or "No reply needed"
 * does. A chat the server says nothing about counts until it was read.
 */
export function countWaiting(threads: ChatThread[], marks: SeenMarks): number {
  return threads.filter(
    (thread) =>
      needsPerson(thread) && (thread.turn?.state || isUnread(thread, marks)),
  ).length;
}

/* ---------- Read marks on the server (every device) ---------- */

/**
 * This person read the chat up to the newest message on screen (`readTo`):
 * the server keeps it, so the phone and the computer agree. Answers the mark
 * that holds.
 */
export async function markRead(
  thread: Pick<ChatThread, "channel" | "leadId" | "accountId">,
  readTo: string,
): Promise<string | null> {
  if (!thread.leadId || !thread.accountId) return null;
  const answer = await waCall<{ readTo?: unknown }>("/chats/read", {
    method: "POST",
    body: JSON.stringify({
      channel: thread.channel,
      leadId: thread.leadId,
      accountId: thread.accountId,
      readTo,
    }),
  });
  return typeof answer?.readTo === "string" ? answer.readTo : null;
}

/* ---------- Photos, voice notes, videos and files ---------- */

const MEDIA_KINDS = new Set([
  "image",
  "sticker",
  "audio",
  "video",
  "document",
  "file",
]);

/** Why a message didn't go. One nobody can be sure about (whatsapp/inbox.py,
 *  "Not confirmed: …") is never called not sent: it may have reached them. */
export function notSentWords(error?: string | null): string {
  if (!error) return "Not sent.";
  return error.startsWith("Not confirmed") ? error : `Not sent: ${error}`;
}

/** Their number has no WhatsApp: sending the same again can't help, a call can. */
export const noWhatsApp = (error?: string | null): boolean =>
  /can't get WhatsApp|(n't|not) on WhatsApp/i.test(error ?? "");

/** The same in a row of the list, beside its red mark: a reason that fits. */
export function notSentShort(error?: string | null): string {
  return noWhatsApp(error) ? "Not on WhatsApp" : notSentWords(error);
}

/** A message whose file Sales Xray can show (fetched from Meta when opened). */
export function hasMedia(message: Pick<ChatMessage, "id" | "kind">): boolean {
  return MEDIA_KINDS.has(message.kind) && !message.id.startsWith("pending-");
}

/** Where the page reads a message's file: through Sales Xray, never Meta's link. */
export function mediaUrl(
  channel: ChatChannel,
  messageId: string,
  { preview = false }: { preview?: boolean } = {},
): string {
  const path = `/v1/lead-desk/chats/media/${channel}/${encodeURIComponent(messageId)}`;
  return preview ? `${path}?size=preview` : path;
}

export type MediaInfo = {
  kind: string;
  mime: string;
  name: string | null;
  size: number | null;
};

/** A file's type, name and size for its chip, without fetching the file. */
export async function readMediaInfo(
  channel: ChatChannel,
  messageId: string,
  signal?: AbortSignal,
): Promise<MediaInfo | null> {
  const value = await waCall<Partial<MediaInfo>>(
    `/chats/media/${channel}/${encodeURIComponent(messageId)}/info`,
    { signal },
  );
  if (!value || typeof value.mime !== "string") return null;
  return {
    kind: typeof value.kind === "string" ? value.kind : "file",
    mime: value.mime,
    name: typeof value.name === "string" && value.name ? value.name : null,
    size: typeof value.size === "number" ? value.size : null,
  };
}

/** "820 KB", "2.4 MB". */
export function fileSize(bytes: number | null): string | null {
  if (bytes === null || bytes < 0) return null;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/* ---------- Words and times ---------- */

/** "2 min", "1 h 5 min", "3 d": how long they have waited for an answer. */
export function waitedFor(since: string, now: Date = new Date()): string {
  const minutes = Math.max(
    0,
    Math.floor((now.getTime() - new Date(since).getTime()) / 60000),
  );
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24)
    return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
  return `${Math.floor(hours / 24)} d`;
}

/** Calm, then amber at half the target, then red once it has passed. */
export function waitTone(
  since: string,
  sla: Sla | null,
  now: Date = new Date(),
): "neutral" | "warn" | "bad" {
  const target = sla?.on ? sla.minutes : 30;
  const minutes = (now.getTime() - new Date(since).getTime()) / 60000;
  if (minutes >= target) return "bad";
  if (minutes >= target / 2) return "warn";
  return "neutral";
}

const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() &&
  a.getMonth() === b.getMonth() &&
  a.getDate() === b.getDate();

// Each time format is made once: a phone takes a millisecond or more to make
// one, and a long Chats list made several per row (24 Oct 2026: 150 chats
// took 0.8-2.2 s to appear at a phone's speed).
const formats = new Map<string, Intl.DateTimeFormat>();
function formatted(at: Date, options: Intl.DateTimeFormatOptions): string {
  const key = JSON.stringify(options);
  let format = formats.get(key);
  if (!format) {
    format = new Intl.DateTimeFormat("en-IN", options);
    formats.set(key, format);
  }
  return format.format(at);
}
// One clock in the whole app, "2:05 pm", whatever the device's own is
// (leads-client.ts, when); it never breaks before am or pm.
const HOUR_MINUTE: Intl.DateTimeFormatOptions = {
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
};
const timeOfDay = (at: Date) =>
  formatted(at, HOUR_MINUTE).replace(/\s(am|pm)$/i, "\u00a0$1");

/** The list's time: 2:05 pm today, Yesterday, Mon this week, else 12 Oct. */
export function listTime(iso: string, now: Date = new Date()): string {
  const at = new Date(iso);
  if (sameDay(at, now)) return timeOfDay(at);
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(at, yesterday)) return "Yesterday";
  if (now.getTime() - at.getTime() < 6 * 24 * 3600 * 1000)
    return formatted(at, { weekday: "short" });
  return formatted(at, { day: "numeric", month: "short" });
}

/** A bubble's time of day. */
export function clockTime(iso: string): string {
  return timeOfDay(new Date(iso));
}

/** A time to come: "today, 6:00 pm", else with its day and date, "Sat 26 Dec,
 *  5:00 pm". "" where it is no time. */
export function dayAndTime(iso: string, now: Date = new Date()): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  if (sameDay(at, now)) return `today, ${timeOfDay(at)}`;
  const day = [{ weekday: "short" }, { day: "numeric" }, { month: "short" }]
    .map((part) => formatted(at, part as Intl.DateTimeFormatOptions))
    .join(" ");
  return `${day}, ${timeOfDay(at)}`;
}

/** The same for a question about it now: "tomorrow, 11:00 am". */
export function nearDayAndTime(iso: string, now: Date = new Date()): string {
  const at = new Date(iso);
  const next = new Date(now);
  next.setDate(now.getDate() + 1);
  return sameDay(at, next)
    ? `tomorrow, ${timeOfDay(at)}`
    : dayAndTime(iso, now);
}

/** The day separator between messages: Today, Yesterday, Monday, 12 October. */
export function dayLabel(iso: string, now: Date = new Date()): string {
  const at = new Date(iso);
  if (sameDay(at, now)) return "Today";
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(at, yesterday)) return "Yesterday";
  if (now.getTime() - at.getTime() < 6 * 24 * 3600 * 1000)
    return formatted(at, { weekday: "long" });
  return formatted(at, {
    day: "numeric",
    month: "long",
    ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}

/** Messages in day groups, each run of one side's messages marked for tails. */
export function dayGroups(
  messages: ChatMessage[],
  now: Date = new Date(),
): {
  day: string;
  items: { message: ChatMessage; first: boolean; last: boolean }[];
}[] {
  const groups: {
    day: string;
    items: { message: ChatMessage; first: boolean; last: boolean }[];
  }[] = [];
  const RUN_MS = 5 * 60 * 1000;
  messages.forEach((message, index) => {
    const day = dayLabel(message.at, now);
    let group = groups[groups.length - 1];
    if (!group || group.day !== day) {
      group = { day, items: [] };
      groups.push(group);
    }
    const before = messages[index - 1];
    const after = messages[index + 1];
    const joins = (a?: ChatMessage, b?: ChatMessage) =>
      !!a &&
      !!b &&
      a.direction === b.direction &&
      dayLabel(a.at, now) === dayLabel(b.at, now) &&
      Math.abs(new Date(b.at).getTime() - new Date(a.at).getTime()) <= RUN_MS;
    group.items.push({
      message,
      first: !joins(before, message),
      last: !joins(message, after),
    });
  });
  return groups;
}

const ATTACHMENTS: Record<string, string> = {
  image: "Photo",
  video: "Video",
  audio: "Voice note",
  document: "Document",
  file: "File",
  sticker: "Sticker",
  location: "Location",
  share: "Shared post",
  story_reply: "Replied to your story",
  story_mention: "Mentioned you in their story",
  reaction: "Reacted",
  contacts: "Contact card",
};

/** What a message without words is, in a word or two. */
export function attachmentLabel(kind: string): string | null {
  if (["text", "comment", "template", "interactive"].includes(kind))
    return null;
  return ATTACHMENTS[kind] ?? "Something this app can't show";
}

/** The list's last line: their words or what they sent; ours start "You:". */
export function previewLine(thread: ChatThread): string {
  const words =
    thread.lastText ||
    (thread.lastKind ? attachmentLabel(thread.lastKind) : null) ||
    "A photo, file or sticker";
  return words;
}

/** Their message that waits for a person: the newest one may be ours ("the team
 *  writes to you here"). Null when only ours is known. */
export function waitingLine(thread: ChatThread): string | null {
  const { said, kind } = thread.turn ?? {};
  if (said) return said;
  const sent = kind ? attachmentLabel(kind) : null;
  if (sent) return sent;
  return thread.lastDirection === "out" ? null : previewLine(thread);
}

/** The place under the name, e.g. "Messenger · Fictional Homes". */
export function placeLine(thread: ChatThread): string {
  return thread.place || CHANNEL_LABEL[thread.channel];
}
