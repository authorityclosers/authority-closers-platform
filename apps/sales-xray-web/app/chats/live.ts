"use client";

/**
 * One small question for the whole app, "anything new?" (`GET /chats/news`),
 * asked quickly while a chat is alive and slowly while it is quiet, so that a
 * message, a tick and "AI is typing…" show at once without reading the whole
 * chat again and again:
 *
 * - the open chat: every second while something happens (a key, a tap, a new
 *   message, an answer being written) and for three minutes after; every two
 *   seconds until ten minutes; every five after that;
 * - the chats list: at most every three seconds, along with the same question;
 * - nothing while the page is hidden, and at once on coming back.
 *
 * Nothing new is an empty answer. Where the server doesn't know the question,
 * the older, slower reads go on (`liveNow` says which).
 */

import { useEffect, useRef, useState } from "react";

import { LeadsError } from "../leads/leads-client";
import { onWorkspaceChange, workspaceGeneration } from "../workspace-change";
import { readNews, type ChatChannel, type ChatNews } from "./chats-client";
import { lookAgain } from "./here";

export const QUICK_MS = 1000;
export const CALM_MS = 2000;
export const QUIET_MS = 5000;
export const LIST_MS = 3000;
const LIST_QUIET_MS = 10 * 1000;
const QUICK_FOR_MS = 3 * 60 * 1000;
const CALM_FOR_MS = 10 * 60 * 1000;
/** After a bad line: again after this. */
const AFTER_ERROR_MS = 5000;
/** A question without an answer (a phone that slept) is given up after this. */
const GIVE_UP_MS = 10 * 1000;
/** The chat didn't load: once more after this. */
const READ_AGAIN_MS = 2000;
/** An answer that old says nothing about now. */
const FRESH_MS = 15 * 1000;

type Watch = {
  leadId: string;
  channel: ChatChannel;
  /** Reads the chat again; ends once it is on the screen (true), or didn't come. */
  read: () => Promise<boolean>;
  /** Whether this message is on the screen already. */
  has: (messageId: string) => boolean;
  /** `atOnce`: what was written stands there now. */
  show: (now: Writing, atOnce?: boolean) => void;
};
/** Who writes on our side now. */
export type Writing = { ai: boolean; typing: string | null };
export const NOBODY: Writing = { ai: false, typing: null };

let chat: Watch | null = null;
/** This chat's address isn't known there (an older server, or no such chat). */
let deaf: Watch | null = null;
let list: (() => void) | null = null;
let off = false;
let timer: number | null = null;
let asking: AbortController | null = null;
let again = false;
let stirredAt = 0;
let listAt = 0;
let chatOkAt = 0;
let mark: { of: string; value: string } | null = null;
let known: { chat?: string | null; list?: string | null } = {};
let writing: Writing = NOBODY;

const seen = () => document.visibilityState === "visible";
const talk = () => (chat && chat !== deaf ? chat : null);

function pause(): number {
  const quiet = Date.now() - stirredAt;
  const busy = writing.ai || writing.typing !== null;
  if (talk())
    return busy || quiet < QUICK_FOR_MS
      ? QUICK_MS
      : quiet < CALM_FOR_MS
        ? CALM_MS
        : QUIET_MS;
  return quiet < CALM_FOR_MS ? LIST_MS : LIST_QUIET_MS;
}

function plan(after = pause()) {
  if (timer !== null) window.clearTimeout(timer);
  timer = null;
  if (off || !seen() || (!talk() && !list)) return;
  timer = window.setTimeout(() => void ask(), after);
}

async function ask() {
  if (timer !== null) window.clearTimeout(timer);
  timer = null;
  if (off || !seen()) return;
  if (asking) {
    again = true;
    return;
  }
  const open = talk();
  const forList = list !== null && Date.now() - listAt >= LIST_MS - 100;
  if (!open && !forList) return plan();
  const question = new AbortController();
  asking = question;
  const tooLong = window.setTimeout(() => question.abort(), GIVE_UP_MS);
  const generation = workspaceGeneration();
  // The mark speaks for exactly this question.
  const of = `${open?.leadId}:${open?.channel}:${forList}`;
  let next: number | undefined;
  try {
    if (forList) listAt = Date.now();
    const news = await readNews({
      leadId: open?.leadId,
      channel: open?.channel,
      list: forList,
      mark: mark?.of === of ? mark.value : undefined,
      signal: question.signal,
    });
    if (generation !== workspaceGeneration()) return;
    if (open) chatOkAt = Date.now();
    if (news) {
      mark = { of, value: news.mark };
      if (forList) heardList(news);
      if (open && open === chat) heardChat(open, news);
    }
  } catch (reason) {
    if (generation !== workspaceGeneration()) return;
    next = AFTER_ERROR_MS;
    if (
      reason instanceof LeadsError &&
      [403, 404, 405, 422].includes(reason.status)
    ) {
      if (open) deaf = open;
      else off = true;
    }
  } finally {
    window.clearTimeout(tooLong);
    asking = null;
    const now = again;
    again = false;
    plan(now ? 0 : next);
  }
}

function heardList(news: ChatNews) {
  const before = known.list;
  known.list = news.list;
  if (before !== undefined && before !== news.list) list?.();
}

function heardChat(open: Watch, news: ChatNews) {
  const before = known.chat;
  known.chat = news.chat;
  const fresh =
    before === undefined
      ? // Opened just now: a message may have come between the two answers.
        Boolean(news.last) && !open.has(news.last!)
      : before !== news.chat;
  const now: Writing = { ai: news.ai, typing: news.typing ?? null };
  const ended = writing.ai && !now.ai;
  if (fresh) stirredAt = Date.now();
  writing = now;
  if (ended) lookAgain();
  if (!fresh) return open.show(now);
  // The message takes the place of the typing bubble in one step.
  if (now.ai || now.typing) open.show(now);
  const late = new Promise<false>((done) =>
    window.setTimeout(() => done(false), GIVE_UP_MS),
  );
  void Promise.race([open.read(), late]).then((came) => {
    if (chat !== open) return;
    if (!came) window.setTimeout(() => forget(open, news), READ_AGAIN_MS);
    if (writing === now) open.show(now, true);
  });
}

/** The chat didn't come after this news: it is news again, so the page reads it. */
function forget(open: Watch, news: ChatNews) {
  if (chat !== open || known.chat !== news.chat) return;
  known.chat = null;
  mark = null;
}

/** Something happens here: a key, a tap, a send. */
export function stir(): void {
  const slept = Date.now() - stirredAt > QUICK_FOR_MS;
  stirredAt = Date.now();
  if (slept && timer !== null) plan();
}

/** Whether the open chat is being told of its news, so that it needn't read all
 *  of it every few seconds. */
export const liveNow = () =>
  talk() !== null && Date.now() - chatOkAt < FRESH_MS;

const onSeen = () => {
  if (seen()) {
    stirredAt = Date.now();
    // Away for a while: a question from before is not waited for, and a server that
    // didn't know it then may know it now.
    asking?.abort();
    deaf = null;
    off = false;
    void ask();
  } else plan();
};
let watching = 0;
function begin(): () => void {
  if (!watching++) {
    document.addEventListener("visibilitychange", onSeen);
    window.addEventListener("pointerdown", stir, { passive: true });
    window.addEventListener("keydown", stir, { passive: true });
  }
  return () => {
    if (--watching) return;
    document.removeEventListener("visibilitychange", onSeen);
    window.removeEventListener("pointerdown", stir);
    window.removeEventListener("keydown", stir);
    if (timer !== null) window.clearTimeout(timer);
    timer = null;
  };
}

/** The list reads again when a message came or went in any chat. */
export function watchList(read: () => void): () => void {
  const end = begin();
  list = read;
  known.list = undefined;
  stirredAt = Date.now();
  listAt = 0;
  plan(LIST_MS);
  return () => {
    if (list === read) list = null;
    end();
  };
}

function watchChat(open: Watch): () => void {
  const end = begin();
  chat = open;
  known.chat = undefined;
  mark = null;
  writing = NOBODY;
  chatOkAt = 0;
  stirredAt = Date.now();
  plan(QUICK_MS);
  return () => {
    if (chat === open) {
      chat = null;
      writing = NOBODY;
    }
    end();
  };
}

/** After an answer that never came (it went to a person), the bubble leaves. */
const LINGER_MS = 1500;

/** The open chat, told of its news. Returns who writes on our side now. */
export function useLiveChat(
  leadId: string | null,
  channel: ChatChannel,
  on: boolean,
  acts: Pick<Watch, "read" | "has">,
): Writing {
  const [now, setNow] = useState<Writing>(NOBODY);
  const latest = useRef(acts);
  useEffect(() => {
    latest.current = acts;
  });
  useEffect(() => {
    if (!leadId || !on) return;
    let leaving: number | null = null;
    const stay = () => {
      if (leaving !== null) window.clearTimeout(leaving);
      leaving = null;
    };
    const end = watchChat({
      leadId,
      channel,
      read: () => latest.current.read(),
      has: (id) => latest.current.has(id),
      show: (next, atOnce = false) => {
        stay();
        if (next.ai || next.typing) {
          setNow((was) =>
            was.ai === next.ai && was.typing === next.typing ? was : next,
          );
          return;
        }
        if (atOnce) return setNow(NOBODY);
        // The answer is written and leaves within a moment: no gap between the
        // bubble and the message. The message itself takes it away at once.
        leaving = window.setTimeout(() => setNow(NOBODY), LINGER_MS);
      },
    });
    return () => {
      stay();
      end();
      setNow(NOBODY);
    };
  }, [leadId, channel, on]);
  return now;
}

onWorkspaceChange(() => {
  off = false;
  deaf = null;
  mark = null;
  known = {};
  writing = NOBODY;
  plan();
});

/** For tests: nothing is watched. */
export function resetLive(): void {
  if (timer !== null) window.clearTimeout(timer);
  timer = null;
  chat = deaf = list = mark = null;
  off = again = false;
  asking = null;
  stirredAt = listAt = chatOkAt = watching = 0;
  known = {};
  writing = NOBODY;
}
