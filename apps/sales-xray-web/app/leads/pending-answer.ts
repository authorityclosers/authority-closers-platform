/**
 * The call this phone placed that still needs its answer (owner, 19 Nov 2026,
 * Wise Life: "After the call the pop-up doesn't ask; it should lock until
 * answered"). The phone app reports each call it placed when it ends; until
 * the seller saves how it went (outcome and next step) the app brings them
 * back to that lead's question, wherever they go (AfterCallGuard).
 *
 * Kept on this phone only, per account, ids and times only. A call older than
 * the after-call question's own freshness (FRESH_MS) no longer holds anyone,
 * and a call answered once is never asked again, even when the phone reports
 * it a second time (it does, once its recording is final).
 *
 * The question is drawn on its lead. While that lead doesn't open (no
 * internet, a line that stalls) there is nothing to answer, so the seller may
 * go on with the app; the call keeps waiting, and its question comes back once
 * its lead can be read (23 Dec 2026).
 */

import { useEffect, useState } from "react";

import { FRESH_MS } from "./after-call";
import type { NativeCall } from "./native-phone";

const KEY = "sx-after-call-pending";
/** The lead the app last dialled, until the phone reports that call ended. */
const DIAL_KEY = "sx-after-call-dialled";
/** Answered calls remembered, so a second report of one never asks again. */
const KEEP_ANSWERED = 30;
export const PENDING_ANSWER_EVENT = "sx:after-call-pending";

export type PendingAnswer = {
  appCallId?: string;
  leadId: string;
  startedMs: number;
};

/** A call whose question was put off with "Later": it waits on its lead and as
 *  one line on Home, by the lead's name, and holds nobody. */
export type LaterAnswer = PendingAnswer & { name: string };

type Store = {
  account: string;
  pending: PendingAnswer | null;
  answered: string[];
  /** When each lead's last answer was saved here, newest first, for a call the
   *  phone reports after it (also after the next lead's answer). */
  saved: { leadId: string; at: number }[];
  /** Put off with "Later", newest first. */
  later: LaterAnswer[];
};

/** A little room for the phone's clock on when the call ended. */
const REPORT_SLACK_MS = 5_000;

/** Whether a call was over when its answer was saved: the question is drawn at
 *  once on coming back, so the answer can be in before the phone's report. */
export function endedBefore(endedMs: number | null, savedAt: number): boolean {
  return endedMs !== null && endedMs <= savedAt + REPORT_SLACK_MS;
}

/** This phone's signed-in seller in this workspace: whose answer is held. */
export function answerAccount(
  context:
    | { personId?: string | null; tenantId?: string | null }
    | null
    | undefined,
): string | null {
  return context?.personId && context.tenantId
    ? `${context.tenantId}:${context.personId}`
    : null;
}

const stamp = (call: Pick<PendingAnswer, "leadId" | "startedMs">) =>
  `${call.leadId}:${call.startedMs}`;

function read(account: string): Store {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null") as Store | null;
    if (raw && raw.account === account) {
      const pending =
        raw.pending &&
        typeof raw.pending.leadId === "string" &&
        typeof raw.pending.startedMs === "number"
          ? raw.pending
          : null;
      return {
        account,
        pending,
        answered: Array.isArray(raw.answered)
          ? raw.answered.filter((item) => typeof item === "string")
          : [],
        saved: Array.isArray(raw.saved)
          ? raw.saved.filter(
              (item) =>
                typeof item?.leadId === "string" && typeof item.at === "number",
            )
          : [],
        later: Array.isArray(raw.later)
          ? raw.later.filter(
              (item) =>
                typeof item?.leadId === "string" &&
                typeof item.startedMs === "number" &&
                typeof item.name === "string",
            )
          : [],
      };
    }
  } catch {
    // Storage blocked or unreadable: nothing is held.
  }
  return { account, pending: null, answered: [], saved: [], later: [] };
}

function write(store: Store) {
  try {
    localStorage.setItem(KEY, JSON.stringify(store));
  } catch {
    // Storage blocked: the lead's own question still asks while it is open.
  }
  if (typeof window !== "undefined")
    window.dispatchEvent(new CustomEvent(PENDING_ANSWER_EVENT));
}

/** Whether this call has its answer, by what was saved on this phone. */
const isIn = (
  store: Store,
  call: Pick<NativeCall, "leadId" | "startedMs" | "endedMs">,
) =>
  store.answered.includes(stamp(call)) ||
  store.saved.some(
    (item) => item.leadId === call.leadId && endedBefore(call.endedMs, item.at),
  );

/** This call was answered on this phone, however late the phone reports it. */
export function callAnswered(
  account: string | null,
  call: Pick<NativeCall, "leadId" | "startedMs" | "endedMs">,
): boolean {
  return !!account && isIn(read(account), call);
}

/**
 * Holds the seller to this call's answer: any call the phone placed that
 * ended, unless the phone knows it never connected (that one is logged as
 * missed by itself). Without call-history access the phone often can't tell
 * (no talk time), and those are asked too: the question has "Didn't get
 * through".
 */
export function rememberCallToAnswer(
  account: string | null,
  call: NativeCall,
  now = Date.now(),
): boolean {
  if (!account || !call.leadId || !call.endedMs || call.connected === false)
    return false;
  if (!call.appCallId && now - call.endedMs > FRESH_MS) return false;
  const store = read(account);
  const next = {
    leadId: call.leadId,
    startedMs: call.startedMs,
    ...(call.appCallId ? { appCallId: call.appCallId } : {}),
  };
  if (isIn(store, call)) return false;
  // Put off: the phone may report it again, and it still holds nobody.
  if (store.later.some((item) => stamp(item) === stamp(call))) return false;
  if (
    store.pending?.leadId === next.leadId &&
    store.pending.startedMs === next.startedMs
  )
    return true;
  write({ ...store, pending: next });
  return true;
}

/** The call waiting for its answer on this phone, if it still counts. */
export function callToAnswer(
  account: string | null,
  now = Date.now(),
): PendingAnswer | null {
  if (!account) return null;
  const { pending } = read(account);
  if (!pending) return null;
  return !pending.appCallId && now - pending.startedMs > FRESH_MS
    ? null
    : pending;
}

/** The lead's answer is saved: nothing holds the seller for it any more. */
export function answeredCallFor(
  account: string | null,
  leadId: string,
  now = Date.now(),
) {
  if (!account) return;
  const store = read(account);
  const saved = [
    { leadId, at: now },
    ...store.saved.filter((item) => item.leadId !== leadId),
  ].slice(0, KEEP_ANSWERED);
  const mine = [store.pending, ...store.later].filter(
    (item): item is PendingAnswer => item?.leadId === leadId,
  );
  write({
    account,
    saved,
    pending: store.pending?.leadId === leadId ? null : store.pending,
    later: store.later.filter((item) => item.leadId !== leadId),
    answered: [...mine.map(stamp), ...store.answered].slice(0, KEEP_ANSWERED),
  });
}

/** "Later": this call's question waits, on its lead and on Home, and the
 *  seller is free to go on. Nothing is answered and nothing is lost. */
export function answerLater(
  account: string | null,
  call: PendingAnswer,
  name: string,
) {
  if (!account) return;
  const store = read(account);
  const put: LaterAnswer = {
    leadId: call.leadId,
    startedMs: call.startedMs,
    name,
    ...(call.appCallId ? { appCallId: call.appCallId } : {}),
  };
  write({
    ...store,
    pending:
      store.pending && stamp(store.pending) === stamp(put)
        ? null
        : store.pending,
    later: [
      put,
      ...store.later.filter((item) => stamp(item) !== stamp(put)),
    ].slice(0, KEEP_ANSWERED),
  });
}

/** An answer was taken back (Undo): this call asks again, as before it. */
export function askAgain(account: string | null, call: PendingAnswer) {
  if (!account) return;
  const store = read(account);
  write({
    ...store,
    pending: {
      leadId: call.leadId,
      startedMs: call.startedMs,
      ...(call.appCallId ? { appCallId: call.appCallId } : {}),
    },
    later: store.later.filter((item) => stamp(item) !== stamp(call)),
    answered: store.answered.filter((item) => item !== stamp(call)),
    saved: store.saved.filter((item) => item.leadId !== call.leadId),
  });
}

/** The calls put off with "Later", newest first. */
export const laterAnswers = (account: string | null): LaterAnswer[] =>
  account ? read(account).later : [];

/**
 * The held call's lead isn't on this seller's desk any more (a manager gave it
 * to someone else, or it was deleted): its question can never be answered
 * here, so nothing holds the seller for it (Wise Life, 23 Nov 2026: a lead moved
 * away minutes after its call locked the seller out of every screen). Kept as
 * answered, so the phone's second report of that call doesn't hold them again.
 */
export function releaseCallToAnswer(account: string | null, leadId: string) {
  answeredCallFor(account, leadId);
  forgetDial(leadId);
}

/** How long the held call's lead may take to open before the seller may leave. */
export const OPEN_WAIT_MS = 6_000;
/** The held call whose lead hasn't opened since it was asked for, and from when
 *  the seller may be elsewhere. Kept while the app runs, also over a page that
 *  loads anew; nothing here answers the call. */
const SHUT_KEY = "sx-after-call-shut";
type Shut = { leadId: string; startedMs: number; from: number };
let shut: Shut | null | undefined;

function readShut(): Shut | null {
  if (shut !== undefined) return shut;
  try {
    const raw = JSON.parse(
      sessionStorage.getItem(SHUT_KEY) ?? "null",
    ) as Shut | null;
    shut =
      raw && typeof raw.leadId === "string" && typeof raw.from === "number"
        ? raw
        : null;
  } catch {
    shut = null;
  }
  return shut;
}

function writeShut(next: Shut | null) {
  shut = next;
  try {
    if (next) sessionStorage.setItem(SHUT_KEY, JSON.stringify(next));
    else sessionStorage.removeItem(SHUT_KEY);
  } catch {
    // Storage blocked: this page still knows.
  }
}

/** Since when this call's lead stays shut, or null. */
function shutFrom(call: PendingAnswer): number | null {
  const known = readShut();
  return known?.leadId === call.leadId && known.startedMs === call.startedMs
    ? known.from
    : null;
}

const shutAt = (call: PendingAnswer, from: number) =>
  writeShut({ leadId: call.leadId, startedMs: call.startedMs, from });

/** The seller is brought to this call's lead: it has OPEN_WAIT_MS to open. */
export function leadAskedFor(call: PendingAnswer, now = Date.now()) {
  if (shutFrom(call) === null) shutAt(call, now + OPEN_WAIT_MS);
}

/** It didn't open: the seller may leave it at once. */
export function leadDidntOpen(call: PendingAnswer, now = Date.now()) {
  shutAt(call, Math.min(shutFrom(call) ?? now, now));
}

/** The lead on screen now, whatever the page's address says. */
let standing: string | null = null;
export const leadStands = (leadId: string) => standing === leadId;

/** It opens: its question holds the seller again. What this gives back says the
 *  same when they leave it. */
export function leadOpened(leadId: string): () => void {
  const opened = () => {
    if (readShut()?.leadId === leadId) writeShut(null);
  };
  opened();
  standing = leadId;
  return () => {
    if (standing === leadId) standing = null;
    opened();
  };
}

/** Whether the seller may be elsewhere, as this call's lead doesn't open. */
export function leadStaysShut(call: PendingAnswer, now = Date.now()): boolean {
  const from = shutFrom(call);
  return from !== null && now >= from;
}

/** The held call, kept current as calls end and answers are saved. */
export function useCallToAnswer(account: string | null): PendingAnswer | null {
  const [held, setHeld] = useState<PendingAnswer | null>(null);
  useEffect(() => {
    const read = () => {
      const next = callToAnswer(account);
      setHeld((current) =>
        current?.leadId === next?.leadId &&
        current?.startedMs === next?.startedMs
          ? current
          : next,
      );
    };
    read();
    window.addEventListener(PENDING_ANSWER_EVENT, read);
    return () => window.removeEventListener(PENDING_ANSWER_EVENT, read);
  }, [account]);
  return held;
}

/** The calls put off with "Later", kept current. */
export function useLaterAnswers(account: string | null): LaterAnswer[] {
  const [kept, setKept] = useState<LaterAnswer[]>([]);
  useEffect(() => {
    const look = () =>
      setKept((current) => {
        const next = laterAnswers(account);
        return JSON.stringify(next) === JSON.stringify(current)
          ? current
          : next;
      });
    look();
    window.addEventListener(PENDING_ANSWER_EVENT, look);
    return () => window.removeEventListener(PENDING_ANSWER_EVENT, look);
  }, [account]);
  return kept;
}

/**
 * The lead the app is dialling now. Android may close the app's page during a
 * long call, and then the phone's "call ended" never reaches it: on return the
 * guard asks the phone for this lead's last call instead.
 */
export function rememberDial(leadId: string, now = Date.now()) {
  try {
    localStorage.setItem(DIAL_KEY, JSON.stringify({ leadId, at: now }));
  } catch {
    // Storage blocked: the call-ended report still holds the seller.
  }
}

/** The lead dialled lately whose end isn't known yet, or null. */
export function dialledLead(now = Date.now()): string | null {
  try {
    const raw = JSON.parse(localStorage.getItem(DIAL_KEY) ?? "null") as {
      leadId?: unknown;
      at?: unknown;
    } | null;
    return raw &&
      typeof raw.leadId === "string" &&
      typeof raw.at === "number" &&
      now - raw.at <= FRESH_MS
      ? raw.leadId
      : null;
  } catch {
    return null;
  }
}

/** That call's end is known: nothing more to ask the phone about. */
export function forgetDial(leadId: string) {
  try {
    // Any age: an old dial of this lead is done with too.
    if (dialledLead(Number.NEGATIVE_INFINITY) === leadId)
      localStorage.removeItem(DIAL_KEY);
  } catch {
    // Storage blocked: nothing kept.
  }
}
