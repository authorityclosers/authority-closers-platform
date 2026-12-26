/**
 * What the iPhone app does for Sales XRay's pages beyond a browser: a call
 * that says it ended, and a recorder for a conversation (sales-xray-apps,
 * PhoneTools.swift, over webkit.messageHandlers.SXTools). A tap felt in the
 * hand needs nothing here: the app fills window.SXHaptics (ui/haptics).
 *
 * Android has its own channel (native-phone.ts). A browser and an older
 * iPhone app have none: every answer is then null, and nothing shows.
 */

import { parseCall, type NativeCall } from "../leads/native-phone";

type Channel = { postMessage: (message: unknown) => Promise<unknown> };

function channel(): Channel | null {
  try {
    const found = (
      window as unknown as {
        webkit?: { messageHandlers?: { SXTools?: Partial<Channel> } };
      }
    ).webkit?.messageHandlers?.SXTools;
    return typeof found?.postMessage === "function" ? (found as Channel) : null;
  } catch {
    return null;
  }
}

/** True in an iPhone app that places calls and records conversations. */
export function hasIPhoneTools(): boolean {
  return typeof window !== "undefined" && channel() !== null;
}

/** The answer, or the app's own fixed word for why not (thrown). */
async function ask(
  method: string,
  more: Record<string, unknown> = {},
): Promise<Record<string, unknown> | null> {
  // Called on the handler itself: WebKit refuses it on anything else.
  const answer = await channel()?.postMessage({ method, ...more });
  return answer && typeof answer === "object"
    ? (answer as Record<string, unknown>)
    : null;
}

function onApp(key: "call" | "recorder", listener: (value: unknown) => void) {
  const handle = (event: Event) => {
    const detail = (event as CustomEvent<Record<string, unknown>>).detail;
    if (detail && key in detail) listener(detail[key]);
  };
  window.addEventListener("sx-iphone", handle);
  return () => window.removeEventListener("sx-iphone", handle);
}

/* ---------- A call ---------- */

/** Hands the number to the iPhone's Phone app; false when it couldn't. iOS
 *  asks "Call …?" itself. */
export async function placeIPhoneCall(
  lead: string,
  number: string,
): Promise<boolean> {
  try {
    return (await ask("call", { lead, number }))?.opened === true;
  } catch {
    return false;
  }
}

/** The last call placed from this app, if it was to this lead. */
export async function lastIPhoneCall(
  leadId: string,
): Promise<NativeCall | null> {
  try {
    const call = parseCall(await ask("lastCall"));
    return call?.leadId === leadId ? call : null;
  } catch {
    return null;
  }
}

export const forgetIPhoneCall = (lead: string) =>
  void ask("forgetCall", { lead }).catch(() => undefined);

export function onIPhoneCall(listener: (call: NativeCall) => void): () => void {
  return onApp("call", (raw) => {
    const call = parseCall(raw);
    if (call) listener(call);
  });
}

/* ---------- A conversation ---------- */

export type TalkState = {
  /** "waiting": iOS gave the microphone to a phone call; it goes on after. */
  state: "idle" | "recording" | "paused" | "waiting";
  seconds: number;
  /** 0 to 1, how loud it is now. */
  level: number;
};

export type WaitingTalk = {
  id: string;
  bytes: number;
  startedMs: number;
};

function readTalk(raw: unknown): TalkState | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  const state = (["idle", "recording", "paused", "waiting"] as const).find(
    (word) => word === value.state,
  );
  if (!state) return null;
  const number = (item: unknown) =>
    typeof item === "number" && Number.isFinite(item) ? Math.max(0, item) : 0;
  return {
    state,
    seconds: Math.floor(number(value.seconds)),
    level: Math.min(1, number(value.level)),
  };
}

export type StartedTalk =
  | { ok: true; now: TalkState }
  | { ok: false; why: "microphone" | "busy" | "failed" };

/**
 * Starts recording. Apple's own microphone question comes here, once, right
 * after the seller tapped Record: that tap is the reason it gives.
 */
export async function startTalk(owner: string): Promise<StartedTalk> {
  try {
    const status = await ask("status");
    if (status?.recorder !== true) return { ok: false, why: "failed" };
    const allowed =
      status.microphone === "unset" ? await ask("microphone") : status;
    if (allowed?.microphone !== "on") return { ok: false, why: "microphone" };
    const now = readTalk(await ask("recordStart", { owner }));
    return now ? { ok: true, now } : { ok: false, why: "failed" };
  } catch (reason) {
    const word = String(reason instanceof Error ? reason.message : reason);
    return {
      ok: false,
      why: word.includes("busy")
        ? "busy"
        : word.includes("microphone")
          ? "microphone"
          : "failed",
    };
  }
}

const quietly = async (method: string, more?: Record<string, unknown>) => {
  try {
    return await ask(method, more);
  } catch {
    return null;
  }
};

export const talkNow = async (owner: string) =>
  readTalk(await quietly("recordState", { owner }));
export const pauseTalk = async () => readTalk(await quietly("recordPause"));
export const resumeTalk = async () => readTalk(await quietly("recordResume"));
export const stopTalk = async () => void (await quietly("recordStop"));
export const openIPhoneAppSettings = () => void quietly("openSettings");

export const onTalk = (listener: (now: TalkState) => void) =>
  onApp("recorder", (raw) => {
    const now = readTalk(raw);
    if (now) listener(now);
  });

/** The recording this person left on this phone, not sent yet. */
export async function waitingTalk(owner: string): Promise<WaitingTalk | null> {
  const raw = await quietly("recordWaiting", { owner });
  return raw && typeof raw.id === "string" && typeof raw.bytes === "number"
    ? {
        id: raw.id,
        bytes: raw.bytes,
        startedMs: typeof raw.startedMs === "number" ? raw.startedMs : 0,
      }
    : null;
}

/** Which files came from the phone's recorder, for `talkSent`. */
const fromPhone = new WeakMap<File, { owner: string; id: string }>();

/** The recording as a file, read in pieces. It stays on the phone until
 *  `talkSent` or `dropTalk`. Throws when a piece can't be read. */
export async function talkFile(
  owner: string,
  talk: WaitingTalk,
): Promise<File> {
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let offset = 0;
  for (;;) {
    const piece = await ask("recordRead", { owner, id: talk.id, offset });
    if (typeof piece?.data !== "string") throw new Error("no_piece");
    const text = atob(piece.data);
    const bytes = new Uint8Array(text.length);
    for (let at = 0; at < text.length; at++) bytes[at] = text.charCodeAt(at);
    parts.push(bytes);
    offset += bytes.length;
    if (piece.eof === true || bytes.length === 0) break;
  }
  // Never a shorter recording than the one on the phone.
  if (offset < talk.bytes) throw new Error("no_piece");
  const when = new Date(talk.startedMs || Date.now());
  const two = (value: number) => String(value).padStart(2, "0");
  const file = new File(
    parts,
    `Conversation ${when.getFullYear()}-${two(when.getMonth() + 1)}-${two(when.getDate())} ${two(when.getHours())}.${two(when.getMinutes())}.aac`,
    { type: "audio/aac" },
  );
  fromPhone.set(file, { owner, id: talk.id });
  return file;
}

/** Sales XRay has it, or the seller deleted it. */
export const dropTalk = async (owner: string, id: string) =>
  void (await quietly("recordDiscard", { owner, id }));

const SENT = "sx-talk-sent";

/** Sales XRay has this file: if it is the phone's own recording, the phone lets
 *  it go, also when New analysis was left while it went up. */
export async function talkSent(file: File): Promise<void> {
  const talk = fromPhone.get(file);
  if (!talk) return;
  fromPhone.delete(file);
  await dropTalk(talk.owner, talk.id);
  window.dispatchEvent(new Event(SENT));
}

export function onTalkSent(listener: () => void): () => void {
  window.addEventListener(SENT, listener);
  return () => window.removeEventListener(SENT, listener);
}
