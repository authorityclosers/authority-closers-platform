"use client";

/**
 * Messages on their way (24 Dec 2026): one queue for every chat, as people know
 * it from WhatsApp. A message shows the moment it is sent and goes by itself:
 * again after a bad line, after the app was closed, in the order it was written.
 * Every try carries the same id, so the server never sends it twice. A send
 * without an answer never holds the next one. What the server refuses stays in
 * the chat with its reason.
 *
 * Words wait on this device under the person and workspace that wrote them, and
 * only that person's screen ever sends them. A file waits in memory only: when
 * the app closes before it went, its bubble says so.
 */

import { useEffect, useState } from "react";

import { heldByLimits, LeadsError } from "../leads/leads-client";
import { ChatCrossed, MessageHeld } from "../leads/whatsapp-client";
import {
  noWhatsApp,
  sendOnWhatsApp,
  sendPhoneFile,
  sendSocialText,
  sendTeamReply,
  type ChatDetail,
  type ChatMessage,
  type ChatThread,
  type ThreadAddress,
} from "./chats-client";
import {
  asList,
  OPEN_WORDS,
  type Choice,
  type ProductOffer,
} from "./things-client";

export type Outgoing = {
  /** The send's own id: every try carries it. */
  id: string;
  /** The person and workspace it belongs to. */
  who: string;
  chat: string;
  to: ThreadAddress;
  at: string;
  kind: string;
  text: string;
  /** Which of our numbers, where the server doesn't pick it itself. */
  numberId?: string;
  humanAgent?: boolean;
  replyTo?: ChatMessage["replyTo"];
  template?: {
    name: string;
    language: string;
    values: string[];
    mediaId?: string;
    /** Picked because nothing else could go (`sendWhatsApp`). */
    closed?: boolean;
  };
  /** One of the workspace's own files. */
  savedId?: string;
  /** A file from this device, kept in memory (`fileOf`). */
  upload?: boolean;
  voice?: boolean;
  filename?: string;
  /** The newest message on the screen it was written on: when somebody (or AI)
   *  answered since, the server says so once instead of sending it. */
  seenId?: string;
  /** The answer that stood ready, sent as it was. */
  ready?: boolean;
  /** A thing of the shelf (things-client.ts) as it stood on the screen, with
   *  answers to tap; `text` holds the words alone, `shows` the whole message. */
  thing?: string;
  mark?: string;
  /** The product it offers, for the lead (leads/products/offer.tsx). */
  offer?: ProductOffer;
  /** The lead's offer this file is (leads/products/offer-sheet.tsx). */
  offerId?: string;
  options?: Choice[];
  shows?: string;
  place?: ChatMessage["place"];
  /** The server's failed message this sends once more, in its place. */
  again?: string;
  /** The same, where the server can't do that: its words go as a new one. */
  replaces?: string;
  /** waiting: goes by itself; ask: it waited too long, so a person decides. */
  state: "waiting" | "sending" | "ask" | "failed";
  error?: string;
  /** Tried, and the server did answer: not the line, so never called that. */
  line?: boolean;
  /** Held by the outreach limits: the lead's own page can send past them. */
  limits?: boolean;
  /** A price, day or promise in it isn't the approved one; `error` says which. */
  held?: boolean;
  /** The owner sends it past that. */
  asItIs?: boolean;
  /** Its file is gone: it can't go again. */
  lost?: boolean;
  /** Refused for what it is (a kind or size of file, no WhatsApp): the same
   *  again can't work. */
  useless?: boolean;
  tries: number;
};

export type NewOutgoing = Omit<
  Outgoing,
  | "id"
  | "who"
  | "chat"
  | "at"
  | "state"
  | "tries"
  | "error"
  | "lost"
  | "limits"
  | "held"
  | "asItIs"
  | "useless"
>;

const KEEP = "sx.chats.out:";
const RESENT = "sx.chats.resent:";
/** No answer by then: the next one goes, and this one again later. */
export const ANSWER_MS = 30 * 1000;
const FILE_ANSWER_MS = 3 * 60 * 1000;
/** "I'm at the gate" is no use an hour later: ask before sending it. */
export const STALE_MS = 60 * 60 * 1000;
const FORGET_MS = 7 * 24 * 60 * 60 * 1000;
const KEEP_PREVIEWS = 12;
const PAUSES_MS = [3_000, 8_000, 20_000, 45_000, 60_000];
/** What the server says of a thing that isn't as it was on the screen: the same
 *  message again can't go. */
const CHANGED = /Look at it again|Pick something else|on your list any more/;
/** A server that keeps breaking on one message: say so, don't try for ever. */
const MOST_TRIES = 6;

let me: string | null = null;
let entries: Outgoing[] = [];
const files = new Map<string, File>();
const previews = new Map<string, string>();
const lanes = new Set<string>();
const asked = new Set<string>();
const loaded = new Set<string>();
/** Written to this device: gone from there means another tab saw to it. */
const onDevice = new Set<string>();
let misses = 0;
let timer: number | null = null;

const listeners = new Set<() => void>();
type Answered = (entry: Outgoing, chat: ChatDetail | null) => void;
const answered = new Set<Answered>();

/** Somebody answered in the meantime: the chat reads again to show it. */
type Crossed = (entry: Outgoing) => void;
const crossed = new Set<Crossed>();
export function onCrossed(listener: Crossed): () => void {
  crossed.add(listener);
  return () => {
    crossed.delete(listener);
  };
}

const emit = () => listeners.forEach((listener) => listener());

/** Which conversation this is, whichever of our numbers they wrote to. */
export function chatOf(to: ThreadAddress): string {
  if (!to.leadId) return `${to.channel}:${to.accountId}:${to.waId}`;
  return to.channel === "whatsapp"
    ? `whatsapp:${to.leadId}`
    : `${to.channel}:${to.leadId}:${to.accountId ?? ""}`;
}

function keep(entry: Outgoing) {
  try {
    localStorage.setItem(KEEP + entry.id, JSON.stringify(entry));
    onDevice.add(entry.id);
  } catch {
    /* storage full or off: it waits in this page only */
  }
}

/** Sent or taken back in another tab: this one lets go of it too. */
function goneElsewhere(id: string): boolean {
  try {
    return onDevice.has(id) && localStorage.getItem(KEEP + id) === null;
  } catch {
    return false;
  }
}

function forget(id: string) {
  onDevice.delete(id);
  try {
    localStorage.removeItem(KEEP + id);
  } catch {
    /* storage off */
  }
  files.delete(id);
  // The newest photos stay as they show here: a sent one never loads again.
  for (const old of [...previews.keys()].slice(0, -KEEP_PREVIEWS)) drop(old);
}

function drop(id: string) {
  const preview = previews.get(id);
  if (preview) URL.revokeObjectURL(preview);
  previews.delete(id);
}

function change(id: string, next: Partial<Outgoing>) {
  if (goneElsewhere(id)) return withdraw(id);
  entries = entries.map((entry) => {
    if (entry.id !== id) return entry;
    const changed = { ...entry, ...next };
    keep(changed);
    return changed;
  });
  emit();
}

function load(who: string) {
  if (loaded.has(who)) return;
  loaded.add(who);
  let keys: string[];
  try {
    keys = Object.keys(localStorage).filter((key) => key.startsWith(KEEP));
  } catch {
    return;
  }
  for (const key of keys) {
    try {
      const entry = JSON.parse(localStorage.getItem(key) ?? "") as Outgoing;
      const old = Date.now() - new Date(entry.at).getTime();
      if (!(old < FORGET_MS)) localStorage.removeItem(key);
      else if (
        entry.who === who &&
        !entries.some((each) => each.id === entry.id)
      ) {
        onDevice.add(entry.id);
        entries.push(
          entry.upload
            ? {
                ...entry,
                state: "failed",
                lost: true,
                error: "The app closed before this went. Add it again.",
              }
            : entry.state === "sending" || entry.state === "waiting"
              ? { ...entry, state: old > STALE_MS ? "ask" : "waiting" }
              : entry,
        );
      }
    } catch {
      localStorage.removeItem(key);
    }
  }
  entries = [...entries].sort((a, b) => (a.at < b.at ? -1 : 1));
}

/** Who is signed in here: only their own messages go. Null: nobody's do. */
export function startOutbox(who: string | null): void {
  if (me === who) return;
  me = who;
  if (timer !== null) window.clearTimeout(timer);
  timer = null;
  misses = 0;
  if (who === null) {
    window.removeEventListener("online", nudge);
    window.removeEventListener("focus", nudge);
    document.removeEventListener("visibilitychange", nudge);
  } else {
    load(who);
    window.addEventListener("online", nudge);
    window.addEventListener("focus", nudge);
    document.addEventListener("visibilitychange", nudge);
    nudge();
  }
  emit();
}

const mine = (entry: Outgoing) => entry.who === me;

/** Something here would be lost or cut off if the page loaded again now: a
 *  message is just going, or a file waits that only this page has. */
export const goingNow = (): boolean =>
  outgoing().some(
    (entry) =>
      entry.state === "sending" ||
      (entry.state !== "failed" && files.has(entry.id)),
  );

/** This person's messages on their way, oldest first; in one chat, or in all. */
export function outgoing(chat?: string): Outgoing[] {
  return entries.filter(
    (entry) => mine(entry) && (!chat || entry.chat === chat),
  );
}

/** A photo sent from here, as this device has it. */
export const previewOf = (id: string) => previews.get(id);

export function onOutbox(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The chat as the server has it, right after one of them went. */
export function onAnswered(listener: Answered): () => void {
  answered.add(listener);
  return () => {
    answered.delete(listener);
  };
}

/** Send: it is in the queue, on this device, before this returns. */
export function enqueue(what: NewOutgoing, file?: File): string {
  if (me === null) startOutbox("");
  // One more tap on "Send again" while it goes adds no second one.
  const twin = entries.find(
    (entry) =>
      mine(entry) &&
      ((what.again && entry.again === what.again) ||
        (what.replaces && entry.replaces === what.replaces)),
  );
  if (twin) {
    retry(twin.id);
    return twin.id;
  }
  const entry: Outgoing = {
    ...what,
    id: crypto.randomUUID(),
    who: me ?? "",
    chat: chatOf(what.to),
    at: new Date().toISOString(),
    state: "waiting",
    tries: 0,
  };
  if (file) {
    files.set(entry.id, file);
    if (file.type.startsWith("image/"))
      previews.set(entry.id, URL.createObjectURL(file));
  }
  entries = [...entries, entry];
  keep(entry);
  emit();
  void lane(entry.chat);
  return entry.id;
}

/** One more try now, asked for by a person. */
export function retry(id: string, asItIs = false): void {
  const entry = entries.find((each) => each.id === id && mine(each));
  if (!entry || entry.lost || entry.useless) return;
  if (entry.state === "failed" || entry.state === "ask")
    change(id, {
      state: "waiting",
      error: undefined,
      held: undefined,
      ...(asItIs ? { asItIs } : {}),
      tries: 0,
      at: new Date().toISOString(),
    });
  asked.add(entry.chat);
  void lane(entry.chat);
}

/** Taken back before it went. */
export function withdraw(id: string): void {
  const entry = entries.find((each) => each.id === id);
  // A file's failed try on the server goes with it: it can't go again there.
  if (entry?.upload && entry.replaces) resent(entry.replaces);
  entries = entries.filter((entry) => entry.id !== id);
  forget(id);
  drop(id);
  emit();
}

type Corrected = (entry: Outgoing) => void;
const corrected = new Set<Corrected>();
/** A held one goes back to where it was written: its words are changed there. */
export function onCorrected(listener: Corrected): () => void {
  corrected.add(listener);
  return () => {
    corrected.delete(listener);
  };
}
export function correct(id: string): void {
  const entry = entries.find((each) => each.id === id && mine(each));
  if (!entry || !corrected.size) return;
  withdraw(id);
  corrected.forEach((listener) => listener(entry));
}

/** Everything still waiting tries now: the line is back, or they are looking. */
export function nudge(): void {
  if (document.visibilityState === "hidden") return;
  misses = 0;
  for (const entry of outgoing())
    if (entry.state === "waiting" && stale(entry))
      change(entry.id, { state: "ask" });
  for (const chat of new Set(
    outgoing()
      .filter((entry) => entry.state === "waiting")
      .map((entry) => entry.chat),
  )) {
    asked.add(chat);
    void lane(chat);
  }
}

const stale = (entry: Outgoing) =>
  Date.now() - new Date(entry.at).getTime() > STALE_MS;

function later() {
  if (timer !== null || !outgoing().some((entry) => entry.state === "waiting"))
    return;
  const pause = PAUSES_MS[Math.min(misses, PAUSES_MS.length - 1)];
  misses += 1;
  timer = window.setTimeout(() => {
    timer = null;
    for (const chat of new Set(outgoing().map((entry) => entry.chat)))
      void lane(chat);
  }, pause);
}

/** One chat's messages, one after the other, in the order they were written. */
async function lane(chat: string): Promise<void> {
  if (lanes.has(chat)) return;
  lanes.add(chat);
  const tried = new Set<string>();
  try {
    for (;;) {
      asked.delete(chat);
      const next = outgoing(chat).find(
        (entry) => entry.state === "waiting" && !tried.has(entry.id),
      );
      if (!next) break;
      tried.add(next.id);
      if (goneElsewhere(next.id)) {
        withdraw(next.id);
        continue;
      }
      // Whatever woke the queue: too old now, so a person decides.
      if (stale(next)) {
        change(next.id, { state: "ask" });
        continue;
      }
      // No line: the rest wait too, in their order.
      if ((await attempt(next)) === "offline") {
        if (!asked.has(chat)) break;
        tried.clear();
      }
    }
  } finally {
    lanes.delete(chat);
  }
  later();
}

/** Did it leave? "offline": no line, so nothing else would either. */
async function attempt(entry: Outgoing): Promise<"done" | "later" | "offline"> {
  const tries = entry.tries + 1;
  change(entry.id, { state: "sending", tries });
  const stop = new AbortController();
  const limit = window.setTimeout(
    () => stop.abort(),
    entry.upload ? FILE_ANSWER_MS : ANSWER_MS,
  );
  try {
    const chat = await go(entry, stop.signal);
    misses = 0;
    if (entry.replaces) resent(entry.replaces);
    const next = notTaken(entry, chat);
    entries = entries.flatMap((each) =>
      each.id !== entry.id ? each : (next ?? []),
    );
    // The chat first, then the bubble it replaces, in one go for the screen.
    answered.forEach((listener) => listener(entry, chat));
    forget(entry.id);
    emit();
    return "done";
  } catch (reason) {
    if (reason instanceof ChatCrossed) {
      // They read the other answer first; one more tap and it goes.
      change(entry.id, {
        state: "ask",
        error: reason.message,
        seenId: undefined,
        tries: 0,
      });
      crossed.forEach((listener) => listener(entry));
      return "later";
    }
    const status = reason instanceof LeadsError ? reason.status : 0;
    const refused =
      (status >= 400 && status < 500 && ![401, 408, 429].includes(status)) ||
      (status >= 500 && tries >= MOST_TRIES);
    if (refused) {
      change(entry.id, {
        state: "failed",
        error: (reason as LeadsError).message,
        limits: heldByLimits(reason),
        held: reason instanceof MessageHeld,
        useless:
          (!!entry.upload && [413, 415, 422].includes(status)) ||
          CHANGED.test((reason as LeadsError).message) ||
          noWhatsApp((reason as LeadsError).message),
      });
      return "later";
    }
    change(entry.id, { state: "waiting", line: status > 0 });
    return status || stop.signal.aborted ? "later" : "offline";
  } finally {
    window.clearTimeout(limit);
  }
}

/**
 * A file WhatsApp never got: the server has nothing to send again, but this
 * device still holds it. It stays here in place of the server's failed one, as
 * a try of its own (the old id would only bring back the old answer).
 */
function notTaken(entry: Outgoing, chat: ChatDetail | null): Outgoing | null {
  const file = files.get(entry.id);
  const there = chat?.messages.find((each) => each.commandId === entry.id);
  if (!file || there?.status !== "failed" || there.again !== false) return null;
  if (there.useless) return null;
  const next: Outgoing = {
    ...entry,
    id: crypto.randomUUID(),
    at: new Date().toISOString(),
    state: "failed",
    tries: 0,
    error: there.error ?? undefined,
    replaces: there.id,
  };
  files.set(next.id, file);
  const preview = previews.get(entry.id);
  if (preview) {
    previews.set(next.id, preview);
    previews.delete(entry.id);
  }
  keep(next);
  return next;
}

function go(entry: Outgoing, signal: AbortSignal): Promise<ChatDetail | null> {
  const { to, text, numberId } = entry;
  const sending = {
    commandId: entry.id,
    signal,
    ...(entry.asItIs ? { asItIs: true } : {}),
  };
  const replyToId = entry.replyTo?.id;
  const seen = {
    ...(entry.seenId ? { seenId: entry.seenId } : {}),
    ...(entry.ready ? { ready: true } : {}),
  };
  // A fetch that never answers its abort must not hold the line either.
  const gaveUp = new Promise<never>((_, reject) =>
    signal.addEventListener("abort", () => reject(new Error("No answer"))),
  );
  const send = () => {
    if (!to.leadId) return sendTeamReply(to, text, sending);
    if (to.channel !== "whatsapp")
      return sendSocialText(to, text, Boolean(entry.humanAgent), sending, seen);
    if (entry.again) return sendOnWhatsApp(to, { again: entry.again }, sending);
    const file = files.get(entry.id);
    if (entry.upload && file)
      return sendPhoneFile(
        to,
        file,
        {
          text,
          voice: entry.voice,
          replyToId,
          numberId,
          seenId: entry.seenId,
          ...(entry.offerId ? { offerId: entry.offerId } : {}),
        },
        sending,
      );
    if (entry.template) {
      const { name, language, values, mediaId, closed } = entry.template;
      return sendOnWhatsApp(
        to,
        { template: name, language, values, mediaId, numberId, closed },
        sending,
      );
    }
    if (entry.thing || entry.options?.length)
      return sendOnWhatsApp(
        to,
        {
          text,
          thing: entry.thing,
          mark: entry.mark,
          ...(entry.offer ? { offer: entry.offer } : {}),
          options: entry.options,
          opens: asList(entry.options ?? []) ? OPEN_WORDS : undefined,
          replyToId,
          numberId,
          ...seen,
        },
        sending,
      );
    return sendOnWhatsApp(
      to,
      {
        ...(text ? { text } : {}),
        mediaId: entry.savedId,
        replyToId,
        numberId,
        ...seen,
      },
      sending,
    );
  };
  return Promise.race([send(), gaveUp]);
}

/* ---------- Failed ones whose words went again as a new message ---------- */

function resentIds(): string[] {
  try {
    const kept: unknown = JSON.parse(
      localStorage.getItem(RESENT + (me ?? "")) ?? "[]",
    );
    return Array.isArray(kept) ? kept.map(String) : [];
  } catch {
    return [];
  }
}

function resent(id: string) {
  try {
    localStorage.setItem(
      RESENT + (me ?? ""),
      JSON.stringify([...resentIds(), id].slice(-200)),
    );
  } catch {
    /* storage off */
  }
}

/** The failed messages a newer one stands for: they show no more. */
export function sentAgain(): Set<string> {
  return new Set([
    ...resentIds(),
    ...outgoing().flatMap((entry) => entry.replaces ?? []),
  ]);
}

/* ---------- In the chat and in the list ---------- */

/** One as the chat shows it. */
export function asMessage(entry: Outgoing): ChatMessage {
  return {
    id: `pending-${entry.id}`,
    commandId: entry.id,
    direction: "out",
    kind: entry.kind,
    text: (entry.shows ?? entry.text) || null,
    template: entry.template?.name ?? null,
    status: entry.state === "failed" ? "failed" : "queued",
    error: entry.error ?? null,
    at: entry.at,
    replyTo: entry.replyTo ?? null,
    filename: entry.filename ?? null,
    place: entry.place ?? null,
    options: entry.options,
    opens: asList(entry.options ?? []) ? OPEN_WORDS : null,
    localUrl: previews.get(entry.id),
    local: {
      id: entry.id,
      state: entry.state,
      stuck: entry.state === "waiting" && entry.tries > 0,
      line: Boolean(entry.line),
      lost: Boolean(entry.lost),
      ...(entry.held ? { held: true } : {}),
    },
  };
}

/** The one of ours a list's row shows: the newest, unless the chat has moved on
 *  since it stopped (they wrote, or something else of ours went). */
export function rowEntry(
  thread: ChatThread,
  mine: Outgoing[],
): Outgoing | null {
  const chat = chatOf(thread);
  const entry = mine.filter((each) => each.chat === chat).at(-1);
  if (!entry) return null;
  const moving = entry.state === "waiting" || entry.state === "sending";
  const same =
    !!thread.lastId && [entry.again, entry.replaces].includes(thread.lastId);
  return moving || same || new Date(entry.at) >= new Date(thread.lastAt)
    ? entry
    : null;
}

/** A list's row with what is on its way: its words and a clock at once, or why
 *  it didn't go. */
export function withOutgoing(thread: ChatThread, mine: Outgoing[]): ChatThread {
  const entry = rowEntry(thread, mine);
  if (!entry) return thread;
  const failed = entry.state === "failed";
  return {
    ...thread,
    lastKind: entry.kind,
    lastText:
      (entry.shows ?? entry.text) || (entry.again ? thread.lastText : null),
    lastDirection: "out",
    lastStatus: failed ? "failed" : "queued",
    lastError: entry.error ?? null,
    lastAt: entry.at,
    ...(failed ? {} : { waiting: false }),
  };
}

/** Everything of this person's on its way, for a list. */
export function useOutgoing(chat?: string): Outgoing[] {
  const [mine, setMine] = useState(() => outgoing(chat));
  useEffect(() => {
    const read = () => setMine(outgoing(chat));
    read();
    return onOutbox(read);
  }, [chat]);
  return mine;
}

/** For tests: forget everything on its way. */
export function resetOutbox(): void {
  startOutbox(null);
  entries = [];
  files.clear();
  previews.clear();
  lanes.clear();
  asked.clear();
  loaded.clear();
  onDevice.clear();
}
