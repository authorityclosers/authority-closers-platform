/**
 * The Sales Xray phone app's channel, when this page runs inside the app.
 *
 * The Android app injects an origin-restricted "SXPhone" object into Sales
 * Xray pages. Through it the lead screen places the call itself, hears when
 * the call ends (connected or not, and for how long, from the phone's call
 * history) and gets the phone's own recording of that call. In a browser none
 * of this exists: Call stays a tel: link and the seller answers by hand.
 */

import { isIPhoneApp } from "../in-app";
import { isCompanyApp } from "../company-app";
import { fromPhone, rememberCapture } from "../capture-source";
import { hapticsOn } from "../ui/haptics";
import { rememberDial } from "./pending-answer";

/**
 * Is anyone heard in a recording? The phone decodes it to tell (app 0.3.80+,
 * Redmi audit #53): "silent" when nobody is, "unknown" when it can't tell.
 */
export type RecordingCheck = {
  verdict: "ok" | "silent" | "unknown";
  speechSeconds: number;
  measuredSeconds: number;
};

export type NativeRecording = {
  source: string;
  name: string;
  size: number;
  durationMs: number;
  ext: string;
  mime: string;
  supported: boolean;
  /** "dialer", "in_app" or "accessibility" (app 0.3.43+); see capture-source.ts. */
  captured?: string;
  /** When the recording was saved (ms). */
  addedMs?: number;
  check?: RecordingCheck;
};

export type NativeCallResult =
  | "answered"
  | "no_answer"
  | "busy"
  | "rejected"
  | "failed"
  /** No SIM, no service or airplane mode when the call was placed. */
  | "no_network"
  | "unknown";

export type NativeCall = {
  appCallId?: string;
  identity?: string;
  confirmation?: string;
  ringSeconds?: number | null;
  leadId: string;
  number: string;
  startedMs: number;
  endedMs: number | null;
  durationSeconds: number | null;
  connected: boolean | null;
  result: NativeCallResult;
  recording: NativeRecording | null;
  /** A native match refusal, including multiple compatible files. */
  recordingSkipped?: string;
  /** False while the phone may still be writing the recording. */
  final: boolean;
};

export type NativeStatus = {
  platform: string;
  version: string;
  /** The app can place calls and read their result. */
  calling: boolean;
  callAccess: boolean;
  audio: boolean;
  /** The app can open a provider's sign-in in the phone's browser (app-connect.ts). */
  connect: boolean;
  /** The app signs in with Apple and Facebook through the phone's browser too. */
  signIn: boolean;
  /**
   * Providers the app signs in with by itself, never the phone's browser: Android's
   * Google account sheet and the Facebook app (app builds from 23 Oct 2026).
   */
  nativeSignIn: NativeSignInProvider[];
  /** "direct" (download link) or "play" (Google Play), from app builds of 23 Oct 2026. */
  store?: "direct" | "play";
  /** The app takes the theme pick (Android's night mode follows it), from 1.0.25. */
  theme?: true;
  /** The app draws its own copy of the pages. */
  webShell?: true;
};

export type NativeSignInProvider = "google" | "facebook";
export type NativeSignInError =
  | "cancelled"
  | "no_account"
  | "unavailable"
  | "no_phone_app"
  | "failed"
  | "timeout";

/** What the phone's own sign-in gave back: a token for the server, or why not. */
export type NativeSignInOutcome =
  | { token: string }
  | { error: NativeSignInError };

type Channel = {
  postMessage: (data: string) => void;
  addEventListener: (
    type: "message",
    listener: (event: { data: unknown }) => void,
  ) => void;
};

type Reply = { id?: string; ok?: boolean; result?: unknown; error?: string };

function channel(): Channel | null {
  const found = (globalThis as { SXPhone?: Partial<Channel> }).SXPhone;
  return found &&
    typeof found.postMessage === "function" &&
    typeof found.addEventListener === "function"
    ? (found as Channel)
    : null;
}

/** True only inside the Sales Xray phone app. */
export function inPhoneApp(): boolean {
  return channel() !== null;
}

const waiting = new Map<
  string,
  { resolve: (value: unknown) => void; reject: (error: Error) => void }
>();
const callListeners = new Set<(call: NativeCall) => void>();
let listening: Channel | null = null;
let counter = 0;

function listen(target: Channel): void {
  if (listening === target) return;
  listening = target;
  target.addEventListener("message", (event) => {
    let message: Reply & { event?: string; call?: unknown };
    try {
      message = JSON.parse(String(event.data)) as typeof message;
    } catch {
      return;
    }
    if (message.event === "call") {
      const call = parseCall(message.call);
      if (call && (!call.identity || call.identity === callAccount))
        callListeners.forEach((listener) => listener(call));
      return;
    }
    const waiter = message.id ? waiting.get(message.id) : undefined;
    if (!waiter || !message.id) return;
    waiting.delete(message.id);
    if (message.ok) waiter.resolve(message.result);
    else waiter.reject(new Error(message.error ?? "phone_error"));
  });
}

function ask<T>(
  method: string,
  args: Record<string, unknown> = {},
  timeoutMs = 20_000,
): Promise<T> {
  if (
    isCompanyApp() &&
    /^(autoCapture|pickRecordingsFolder|pendingRecordings|readPhoneRecording|callRecorder|findOldRecordings|recorderOpen|recordingHandled|unknownCalls|captureHealth)/.test(
      method,
    )
  ) {
    return Promise.reject(new Error("unknown_method"));
  }
  const target = channel();
  if (!target) return Promise.reject(new Error("no_phone_app"));
  listen(target);
  const id = `w${++counter}`;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      waiting.delete(id);
      reject(new Error("phone_timeout"));
    }, timeoutMs);
    waiting.set(id, {
      resolve: (value) => {
        clearTimeout(timer);
        resolve(value as T);
      },
      reject: (error) => {
        clearTimeout(timer);
        reject(error);
      },
    });
    try {
      target.postMessage(JSON.stringify({ id, method, args }));
    } catch (error) {
      clearTimeout(timer);
      waiting.delete(id);
      reject(error);
    }
  });
}

/**
 * The Play Store's own rating card (In-App Review), after a good moment
 * (owner, 23 Oct 2026). The phone app asks Google, whose quota decides
 * whether it shows; builds without it answer nothing. Never after a bad
 * rating.
 */
export async function askStoreReview(): Promise<boolean> {
  if (!inPhoneApp()) return false;
  try {
    const raw = await ask<{ shown?: boolean }>("review", {}, 10_000);
    return raw?.shown === true;
  } catch {
    return false;
  }
}

/**
 * A picture of the app's screen taken by the phone itself, for a bug report
 * (more faithful than copying the page in the browser). Asked for before
 * the report sheet opens; null when the app build cannot (older builds) or
 * it takes longer than two seconds.
 */
export async function askScreenshot(): Promise<Blob | null> {
  if (!inPhoneApp()) return null;
  try {
    const raw = await ask<{ data?: string; type?: string }>(
      "screenshot",
      { format: "jpeg", quality: 82, maxEdge: 1600 },
      2_000,
    );
    const type = raw?.type === "image/png" ? "image/png" : "image/jpeg";
    if (typeof raw?.data !== "string" || raw.data.length < 100) return null;
    const bytes = Uint8Array.from(atob(raw.data), (c) => c.charCodeAt(0));
    return new Blob([bytes], { type });
  } catch {
    return null;
  }
}

const text = (value: unknown) => (typeof value === "string" ? value : "");
const count = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;

const VERDICTS = new Set<RecordingCheck["verdict"]>([
  "ok",
  "silent",
  "unknown",
]);

export function parseCheck(raw: unknown): RecordingCheck | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  const verdict = value.verdict as RecordingCheck["verdict"];
  if (!VERDICTS.has(verdict)) return null;
  return {
    verdict,
    speechSeconds: count(value.speechSeconds),
    measuredSeconds: count(value.measuredSeconds),
  };
}

export function parseRecording(raw: unknown): NativeRecording | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  if (!text(value.source) || !text(value.name)) return null;
  const check = parseCheck(value.check);
  return {
    source: text(value.source),
    name: text(value.name),
    size: count(value.size),
    durationMs: count(value.durationMs),
    ext: text(value.ext),
    mime: text(value.mime) || "audio/mpeg",
    supported: value.supported !== false,
    ...(text(value.captured) ? { captured: text(value.captured) } : {}),
    ...(count(value.addedMs) ? { addedMs: count(value.addedMs) } : {}),
    ...(check ? { check } : {}),
  };
}

/** The words for a recording the phone found silent; null otherwise. */
export function checkWarning(recording: NativeRecording | null): string | null {
  switch (recording?.check?.verdict) {
    case "silent":
      return "This recording is silent. Check your phone's call recording: Phone setup, Test call.";
    default:
      return null;
  }
}

const RESULTS = new Set<NativeCallResult>([
  "answered",
  "no_answer",
  "busy",
  "rejected",
  "failed",
  "no_network",
  "unknown",
]);

export function parseCall(raw: unknown): NativeCall | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  if (!text(value.leadId)) return null;
  const result = RESULTS.has(value.result as NativeCallResult)
    ? (value.result as NativeCallResult)
    : "unknown";
  const seconds =
    typeof value.durationSeconds === "number" && value.durationSeconds >= 0
      ? Math.round(value.durationSeconds)
      : null;
  return {
    ...(text(value.appCallId) ? { appCallId: text(value.appCallId) } : {}),
    ...(text(value.identity) ? { identity: text(value.identity) } : {}),
    ...(text(value.confirmation)
      ? { confirmation: text(value.confirmation) }
      : {}),
    ringSeconds:
      typeof value.ringSeconds === "number" ? value.ringSeconds : null,
    leadId: text(value.leadId),
    number: text(value.number),
    startedMs: count(value.startedMs),
    endedMs: typeof value.endedMs === "number" ? value.endedMs : null,
    durationSeconds: seconds,
    connected: typeof value.connected === "boolean" ? value.connected : null,
    result,
    recording: parseRecording(value.recording),
    ...(text(value.recordingSkipped)
      ? { recordingSkipped: text(value.recordingSkipped) }
      : {}),
    final: value.final === true,
  };
}

export async function phoneStatus(): Promise<NativeStatus | null> {
  if (!inPhoneApp()) return null;
  try {
    const raw = await ask<Record<string, unknown>>("status", {}, 5_000);
    return {
      platform: text(raw.platform),
      version: text(raw.version),
      calling: raw.calling === true,
      callAccess: raw.callAccess === true,
      audio: raw.audio === true,
      connect: raw.connect === true,
      signIn: raw.signIn === true,
      nativeSignIn: Array.isArray(raw.nativeSignIn)
        ? raw.nativeSignIn.filter(
            (provider): provider is NativeSignInProvider =>
              provider === "google" || provider === "facebook",
          )
        : [],
      ...(raw.store === "play" || raw.store === "direct"
        ? { store: raw.store }
        : {}),
      ...(typeof raw.theme === "string" ? { theme: true as const } : {}),
      ...(raw.webShell === true ? { webShell: true as const } : {}),
    };
  } catch {
    return null;
  }
}

let themeTaken: Promise<boolean> | null = null;

/**
 * Tells the phone app the theme pick (System, Light or Dark), so Android's
 * night mode, its own sheets and the ground behind the page match it from
 * the next start's first frame. Builds before 1.0.25 don't take it.
 */
export async function setPhoneTheme(
  mode: "system" | "light" | "dark",
): Promise<void> {
  if (!inPhoneApp()) return;
  themeTaken ??= phoneStatus().then((status) => status?.theme === true);
  if (!(await themeTaken)) return;
  try {
    await ask("theme", { mode }, 5_000);
  } catch {
    // The page still shows the pick; the app catches up at the next start.
  }
}

/**
 * Signs in with the phone's own Google account sheet or the Facebook app. The
 * values come from POST /v1/auth/{provider}/native/start; the token goes back to
 * the server once. The deadline also drops the waiter for a sheet that never answers.
 */
export async function signInOnPhone(request: {
  provider: NativeSignInProvider;
  nonce: string;
  clientId?: string;
  appId?: string;
  clientToken?: string;
}): Promise<NativeSignInOutcome> {
  try {
    const raw = await ask<Record<string, unknown>>(
      "nativeSignIn",
      request,
      45_000,
    );
    const token = typeof raw?.token === "string" ? raw.token : "";
    return token ? { token } : { error: "failed" };
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    if (code === "phone_timeout") return { error: "timeout" };
    if (
      code === "cancelled" ||
      code === "no_account" ||
      code === "unavailable" ||
      code === "no_phone_app"
    )
      return { error: code };
    return { error: "failed" };
  }
}

/** Asks the phone for call, call-history and recordings access in one go. */
export async function askCallAccess(): Promise<boolean> {
  const raw = await ask<Record<string, unknown>>(
    "requestCallAccess",
    {},
    120_000,
  );
  return raw.callAccess === true;
}

/** Opens the phone's own dialer, empty: the setup's test call, to anyone. */
export function openDialer(): void {
  try {
    window.location.href = "tel:";
  } catch {
    // No dialer here: the setup says to open the Phone app.
  }
}

let callAccount: string | null = null;
let callAccountGeneration = 0;

/** The shell supplies the authenticated workspace/person; no credential is kept. */
export function setCallAccount(account: string | null): void {
  if (callAccount !== account) callAccountGeneration++;
  callAccount = account;
}

/** Old apps return no queue; new apps retain every unhandled native pin. */
export async function readPendingCalls(account: string): Promise<NativeCall[]> {
  if (!inPhoneApp()) return [];
  try {
    const raw = await ask<unknown>(
      "pendingCalls",
      { identity: account },
      8_000,
    );
    return Array.isArray(raw)
      ? raw
          .map(parseCall)
          .filter(
            (call): call is NativeCall => !!call && call.identity === account,
          )
      : [];
  } catch {
    return [];
  }
}

/** Places the call from the app; it reports back when the call ends. */
export async function startPhoneCall(lead: {
  leadId: string;
  number: string;
  name: string;
}): Promise<void> {
  // Its answer is held even if Android closes this page during the call
  // (AfterCallGuard, owner 19 Nov 2026).
  rememberDial(lead.leadId);
  // The app's own tick as it dials follows Settings, Vibration (1.0.25+).
  await ask("call", { ...lead, identity: callAccount, vibrate: hapticsOn() });
}

/** The lead's last call from this phone, when it has ended. */
export async function readLastCall(leadId: string): Promise<NativeCall | null> {
  if (!inPhoneApp()) return null;
  try {
    return parseCall(
      await ask("lastCall", { leadId, identity: callAccount }, 8_000),
    );
  } catch {
    return null;
  }
}

/** Marks the call as handled, so it isn't offered again. */
export async function forgetCall(
  leadId: string,
  appCallId?: string,
): Promise<void> {
  if (!inPhoneApp()) return;
  await ask(
    "forgetCall",
    { leadId, appCallId, identity: callAccount },
    5_000,
  ).catch(() => undefined);
}

/**
 * B03: the after-call question's picks, kept by the phone on disk before it
 * answers (app builds with afterCallKeep; older ones answer unknown_method and
 * the page's own copy is all there is). after-call-draft.ts decides what is kept.
 */
export async function keepAnswerOnPhone(
  row: Readonly<Record<string, unknown>>,
): Promise<boolean> {
  if (!inPhoneApp()) return false;
  try {
    const raw = await ask<{ kept?: unknown }>(
      "afterCallKeep",
      { ...row },
      5_000,
    );
    return raw?.kept === true;
  } catch {
    return false;
  }
}

/** This person's kept after-call picks on the phone, newest first; [] when none or an older app. */
export async function readAnswersOnPhone(identity: string): Promise<unknown[]> {
  if (!inPhoneApp()) return [];
  try {
    const raw = await ask<unknown>("afterCallRead", { identity }, 5_000);
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

/** The question was saved or skipped: the phone drops its copy (idempotent). */
export async function answerDoneOnPhone(
  identity: string,
  key: string,
): Promise<void> {
  if (!inPhoneApp()) return;
  await ask("afterCallDone", { identity, key }, 5_000).catch(() => undefined);
}

export function onPhoneCall(listener: (call: NativeCall) => void): () => void {
  const target = channel();
  if (!target) return () => undefined;
  listen(target);
  callListeners.add(listener);
  return () => {
    callListeners.delete(listener);
  };
}

function decode(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** The phone's recording as a file, read in pieces through the channel. */
export async function readPhoneRecording(
  recording: NativeRecording,
  onProgress?: (bytes: number) => void,
): Promise<File> {
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let offset = 0;
  for (;;) {
    const piece = await ask<{ data?: string; eof?: boolean }>("read", {
      source: recording.source,
      offset,
    });
    const bytes = decode(piece.data ?? "");
    parts.push(bytes);
    offset += bytes.length;
    onProgress?.(offset);
    if (piece.eof || bytes.length === 0) break;
  }
  const file = new File(parts, recording.name, { type: recording.mime });
  rememberCapture(file, fromPhone(recording.captured));
  return file;
}

/** The "Didn't get through" reason that matches what the phone saw. */
export function missedReason(result: NativeCallResult): string | null {
  switch (result) {
    case "no_answer":
      return "did_not_pick";
    case "busy":
      return "busy";
    case "rejected":
      return "disconnected";
    case "failed":
      return "not_connected";
    case "no_network":
      return "out_of_coverage";
    default:
      return null;
  }
}

/**
 * A light buzz, as an app gives on a long-press, a swipe or a save. Inside the
 * phone app the app does it (no vibration permission needed); in a phone
 * browser the page asks the browser; elsewhere nothing happens.
 */
export function buzz(kind: "tick" | "press" | "done" = "tick"): void {
  // Settings, Phone & alerts: Vibration off on this device.
  if (!hapticsOn()) return;
  if (inPhoneApp()) {
    void ask("haptic", { kind }, 2_000).catch(() => undefined);
    return;
  }
  try {
    navigator.vibrate?.(kind === "press" ? 18 : 10);
  } catch {
    // Not allowed here: no buzz.
  }
}

export type PushState = {
  /** This app build can receive lead alerts. */
  supported: boolean;
  /** The phone allows Sales Xray notifications. */
  allowed: boolean;
  /** The phone's alert address, once alerts are on. */
  token: string | null;
};

/** What the phone app says about lead alerts; null in a browser or an older app. */
export async function pushStatus(): Promise<PushState | null> {
  if (!inPhoneApp()) return null;
  try {
    const raw = await ask<Record<string, unknown>>("pushStatus", {}, 5_000);
    return {
      supported: raw.supported === true,
      allowed: raw.allowed === true,
      token: typeof raw.token === "string" && raw.token ? raw.token : null,
    };
  } catch {
    return null;
  }
}

/**
 * Turns lead alerts on: the phone asks to allow notifications (once), starts
 * Firebase with the client settings Sales Xray sent, and returns its address.
 */
export async function pushEnable(config: {
  project_id: string;
  app_id: string;
  api_key: string;
  sender_id: string;
}): Promise<PushState | null> {
  try {
    const raw = await ask<Record<string, unknown>>(
      "pushEnable",
      config,
      120_000,
    );
    return {
      supported: raw.supported === true,
      allowed: raw.allowed === true,
      token: typeof raw.token === "string" && raw.token ? raw.token : null,
    };
  } catch {
    return null;
  }
}

export type CallLogSim = { id: string; label: string };

/** A work call with a number that isn't a lead yet; it stays on the phone unless saved. */
export type UnknownCall = {
  number: string;
  lastMs: number;
  direction: "outgoing" | "incoming" | "missed";
  seconds: number;
  count: number;
};

export function parseUnknown(raw: unknown): UnknownCall[] {
  const items =
    raw && typeof raw === "object"
      ? (raw as { items?: unknown }).items
      : undefined;
  if (!Array.isArray(items)) return [];
  return items.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const value = item as Record<string, unknown>;
    const direction = text(value.direction);
    if (
      !text(value.number) ||
      !["outgoing", "incoming", "missed"].includes(direction)
    )
      return [];
    return [
      {
        number: text(value.number),
        lastMs: count(value.lastMs),
        direction: direction as UnknownCall["direction"],
        seconds: count(value.seconds),
        count: Math.max(1, count(value.count)),
      },
    ];
  });
}

/** Work calls with numbers that aren't leads, newest first; [] in a browser or older app. */
export async function unknownCalls(): Promise<UnknownCall[]> {
  if (!inPhoneApp()) return [];
  try {
    return parseUnknown(await ask("unknownCalls", {}, 5_000));
  } catch {
    return [];
  }
}

/** "Not a lead": the phone stops offering this number. */
export async function ignoreNumber(number: string): Promise<UnknownCall[]> {
  try {
    return parseUnknown(await ask("ignoreNumber", { number }, 5_000));
  } catch {
    return [];
  }
}

/** Saved as a lead: the phone drops it from the list. */
export async function forgetUnknown(number: string): Promise<void> {
  await ask("forgetUnknown", { number }, 5_000).catch(() => undefined);
}

/** Work calls the phone logs by itself (UX study item 5). */
export type CallLogStatus = {
  on: boolean;
  /** The phone lets Sales Xray read its call history. */
  access: boolean;
  /** Android's READ_CALL_LOG grant. Older apps only report combined access. */
  historyAccess?: boolean;
  sims: CallLogSim[];
  /** The work SIM; "" means every SIM. */
  sim: string;
  lastSyncMs: number | null;
  lastLogged: number;
  /**
   * How the last look went: ok, never, no_access, signed_out, offline, refused (the server does not take this app or
   * workspace) or error. Logging stays on through signed_out and refused, and goes on by itself (22 Dec 2026).
   */
  state: string;
};

export function parseCallLog(raw: unknown): CallLogStatus | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.on !== "boolean") return null;
  // The Play build of the app can't read call history (Play's call log policy, 23 Oct 2026).
  if (value.supported === false) return null;
  const sims = Array.isArray(value.sims)
    ? value.sims.flatMap((item) => {
        if (!item || typeof item !== "object") return [];
        const sim = item as Record<string, unknown>;
        return text(sim.id)
          ? [{ id: text(sim.id), label: text(sim.label) }]
          : [];
      })
    : [];
  return {
    on: value.on,
    access: value.access === true,
    ...(typeof value.historyAccess === "boolean"
      ? { historyAccess: value.historyAccess }
      : value.access === false && value.state === "no_access"
        ? { historyAccess: false }
        : {}),
    sims,
    sim: text(value.sim),
    lastSyncMs:
      typeof value.lastSyncMs === "number" && value.lastSyncMs > 0
        ? value.lastSyncMs
        : null,
    lastLogged: count(value.lastLogged),
    state: text(value.state) || "never",
  };
}

/** What the phone app says about logging work calls; null in a browser or an older app. */
export async function callLogStatus(): Promise<CallLogStatus | null> {
  if (!inPhoneApp()) return null;
  try {
    return parseCallLog(await ask("callLogStatus", {}, 5_000));
  } catch {
    return null;
  }
}

/**
 * Turning call logging on or off: the phone's new state, or why it gave none.
 * organisation_required: the workspace is Personal, so the phone refused
 * before asking Android for anything (Play's Enterprise CRM exception).
 */
export type CallLogOutcome =
  | { status: CallLogStatus }
  | { error: "organisation_required" | "failed" };

/** Turns call logging on or off for a work SIM; the phone asks for call-history access once. */
export async function turnCallLog(
  on: boolean,
  sim: string,
): Promise<CallLogOutcome> {
  if (on && isCompanyApp()) return { error: "failed" };
  return changeCallLog(on, sim);
}

/** The only company start path, called by the disclosure's affirmative action. */
export function allowCompanyCallLog(): Promise<CallLogOutcome> {
  if (!isCompanyApp() || isIPhoneApp(window.navigator.userAgent, window))
    return Promise.resolve({ error: "failed" });
  return changeCallLog(true, "");
}

async function changeCallLog(
  on: boolean,
  sim: string,
): Promise<CallLogOutcome> {
  try {
    const status = parseCallLog(
      await ask("callLogSetup", { on, sim }, 120_000),
    );
    return status ? { status } : { error: "failed" };
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    return { error: code === "organisation_required" ? code : "failed" };
  }
}

/** turnCallLog's new state alone; null when the phone refused or didn't answer. */
export async function callLogSetup(
  on: boolean,
  sim: string,
): Promise<CallLogStatus | null> {
  const outcome = await turnCallLog(on, sim);
  return "status" in outcome ? outcome.status : null;
}

/**
 * Looks at the call history now (the app also does when it opens and every 15
 * minutes). With `days` (Find my old calls; app builds with sales-xray-apps
 * #38, at most 14), it reads that far back again, so lead calls it missed
 * become rows; older builds ignore it.
 */
export async function callLogSyncNow(
  days?: number,
): Promise<CallLogStatus | null> {
  try {
    return parseCallLog(await ask("callLogSync", days ? { days } : {}, 60_000));
  } catch {
    return null;
  }
}

/** The phone setup checklist as the phone sees it (UX study item 7). */
export type SetupStatus = {
  checks: Record<string, boolean>;
  /** xiaomi, samsung, vivo, oppo, realme, oneplus, huawei or other. */
  family: string;
  model: string;
  /** This brand stops apps unless Autostart is allowed. */
  autostartNeeded: boolean;
  version: string;
  /** This install's own id, the same one call logging uses. */
  device: string;
  /** Which dialer records, where it saves, and whether it's on (app 0.3.40+). */
  recorder: RecorderProfile | null;
  /**
   * MIUI and HyperOS hide their call recordings from other apps (Redmi audit
   * #49): Sales Xray sees them only with All files access (app 0.3.80+).
   */
  needsAllFiles: boolean;
  /** This app build can ask for All files access (download builds, not Play). */
  allFilesSupported: boolean;
  /**
   * Without All files access (the Play build), the seller picks the recordings
   * folder once instead (S8, app 0.3.100+); a picked folder clears needsAllFiles.
   */
  folderPickSupported: boolean;
  folderPicked: boolean;
  /** Truecaller is on this phone: its after-call screen covers "How did it go?" (#48). */
  truecaller: boolean;
  /** This app build can log work calls from the call history (not the Play build, 23 Oct 2026). */
  callLogSupported: boolean;
  /** "direct" (the download-link app) or "play" (Google Play). */
  store: "direct" | "play";
  /**
   * Permissions Android won't ask for again (denied twice, or "Don't ask
   * again"): only the app's settings can allow them now (app 1.0.25+).
   */
  blocked: {
    calls: boolean;
    notifications: boolean;
    recordings: boolean;
    microphone: boolean;
    /** App builds that ask for contacts (checks.contacts present). */
    contacts?: boolean;
  };
};

/** This phone's call recorder as the app sees it (owner, 19 Oct: check, don't ask). */
export type RecorderProfile = {
  /** "folder": the maker's dialer saves files Sales Xray reads; "private": Google's Phone app; "unknown". */
  kind: "folder" | "private" | "unknown";
  maker: string;
  dialerLabel: string;
  /** "on", "off", "unknown", or "private" (Google's Phone app). */
  recording: string;
  folders: { path: string; state: string; recordings: number }[];
  /** Another installed Phone app that saves recordings to a folder, if any. */
  switchTo: string | null;
  /** Newest readable recording file timestamp; unknown on older apps. */
  newestMs?: number | null;
  /** That recording's length, for "Test recording found ✓ 0:10" (newer apps). */
  newestDurationMs?: number | null;
  /** A recording shared from the Phone app lands in Sales X-Ray (apps PR, 3 Nov 2026). */
  shareTarget?: boolean;
};

export function parseRecorder(raw: unknown): RecorderProfile | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  const kind = value.kind;
  if (kind !== "folder" && kind !== "private" && kind !== "unknown")
    return null;
  const folders = Array.isArray(value.folders)
    ? value.folders
        .filter(
          (row): row is Record<string, unknown> =>
            !!row && typeof row === "object",
        )
        .map((row) => ({
          path: text(row.path),
          state: text(row.state),
          recordings: typeof row.recordings === "number" ? row.recordings : 0,
        }))
        .filter((row) => row.path)
    : [];
  const others = Array.isArray(value.otherDialers) ? value.otherDialers : [];
  const maker = others.find(
    (row): row is Record<string, unknown> =>
      !!row &&
      typeof row === "object" &&
      (row as Record<string, unknown>).savesToFolder === true,
  );
  return {
    kind,
    maker: text(value.maker) || "other",
    dialerLabel: text(value.dialerLabel) || "your Phone app",
    recording: text(value.recording) || "unknown",
    folders,
    switchTo: maker ? text(maker.label) || null : null,
    ...(typeof value.newestMs === "number" &&
    Number.isFinite(value.newestMs) &&
    value.newestMs > 0
      ? { newestMs: value.newestMs }
      : {}),
    ...(typeof value.newestDurationMs === "number" &&
    Number.isFinite(value.newestDurationMs) &&
    value.newestDurationMs > 0
      ? { newestDurationMs: value.newestDurationMs }
      : {}),
    ...(value.shareTarget === true ? { shareTarget: true } : {}),
  };
}

function parseBlocked(raw: unknown): SetupStatus["blocked"] {
  const value =
    raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    calls: value.calls === true,
    notifications: value.notifications === true,
    recordings: value.recordings === true,
    microphone: value.microphone === true,
    ...(value.contacts === true ? { contacts: true } : {}),
  };
}

export function parseSetup(raw: unknown): SetupStatus | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  if (!value.checks || typeof value.checks !== "object") return null;
  const checks: Record<string, boolean> = {};
  for (const [key, on] of Object.entries(value.checks as object))
    if (typeof on === "boolean") checks[key] = on;
  return {
    checks,
    family: text(value.family) || "other",
    model: text(value.model),
    autostartNeeded: value.autostartNeeded === true,
    version: text(value.version),
    device: text(value.device),
    recorder: parseRecorder(value.recorderProfile),
    needsAllFiles: value.needsAllFiles === true,
    allFilesSupported: value.allFilesSupported === true,
    folderPickSupported: value.folderPickSupported === true,
    folderPicked: value.folderPicked === true,
    truecaller: value.truecaller === true,
    // Apps before the two builds always had call history.
    callLogSupported: value.callLogSupported !== false,
    store: value.store === "play" ? "play" : "direct",
    blocked: parseBlocked(value.blocked),
  };
}

/** The checklist; null in a browser or in an app without it. */
export async function setupStatus(): Promise<SetupStatus | null> {
  if (!inPhoneApp()) return null;
  try {
    return parseSetup(await ask("setupStatus", {}, 10_000));
  } catch {
    return null;
  }
}

/**
 * Opens the phone screen that fixes a line: battery, autostart, recorder,
 * notifications, allFiles (MIUI's hidden recordings, app 0.3.80+) or truecaller.
 */
/**
 * "Choose your recordings folder" (S8): Android's folder picker opens at the
 * phone's call recordings; the new checklist comes back once the seller has
 * picked (or backed out). Null in a browser or an older app.
 */
export async function pickRecordingsFolder(): Promise<SetupStatus | null> {
  if (!inPhoneApp()) return null;
  try {
    return parseSetup(await ask("pickRecordingsFolder", {}, 600_000));
  } catch {
    return null;
  }
}

export async function setupOpen(what: string): Promise<boolean> {
  try {
    const raw = await ask<{ opened?: boolean }>("setupOpen", { what }, 10_000);
    return raw.opened === true;
  } catch {
    return false;
  }
}

/** Opens a recorder screen: "settings" (call recording) or "defaultDialer" (choose the Phone app). */
export async function recorderOpen(
  what: "settings" | "defaultDialer",
): Promise<boolean> {
  try {
    const raw = await ask<{ opened?: boolean }>(
      "recorderOpen",
      { what },
      10_000,
    );
    return raw.opened === true;
  } catch {
    return false;
  }
}

/** The seller ticks what the phone can't tell: "recorder" or "autostart". */
export async function setupMark(
  what: string,
  done: boolean,
): Promise<SetupStatus | null> {
  try {
    return parseSetup(await ask("setupMark", { what, done }, 10_000));
  } catch {
    return null;
  }
}

/** Asks Android for notifications alone (older phones open the settings). */
export async function askNotifications(): Promise<SetupStatus | null> {
  try {
    return parseSetup(await ask("requestNotifications", {}, 120_000));
  } catch {
    return null;
  }
}

/**
 * Asks Android for contacts (owner, 30 Oct 2026: the permissions checklist).
 * Only builds that report checks.contacts have it; others answer null.
 */
export async function askContacts(): Promise<SetupStatus | null> {
  try {
    return parseSetup(await ask("requestContacts", {}, 120_000));
  } catch {
    return null;
  }
}

/** Sales Xray's own call recorder (Accessibility), in builds that have it. */
export type CallRecorderStatus = {
  /** This build has the recorder (not the Play build). */
  available: boolean;
  /** The seller turned it on in Android's Accessibility settings. */
  enabled: boolean;
};

export async function callRecorderStatus(): Promise<CallRecorderStatus | null> {
  try {
    const raw = await ask<Record<string, unknown>>(
      "callRecorderStatus",
      {},
      10_000,
    );
    return { available: raw.available === true, enabled: raw.enabled === true };
  } catch {
    return null;
  }
}

/** The seller chose to record calls: note the disclosure was shown and the wish. */
export async function callRecorderStart(): Promise<void> {
  try {
    await ask("callRecorderConsent", {}, 10_000);
    await ask("callRecorderSet", { on: true }, 10_000);
  } catch {
    // An older app: the Accessibility screen still opens below.
  }
}

/** Opens Android's Accessibility list, or App info for "Allow restricted settings". */
export async function callRecorderOpen(
  what: "accessibility" | "appInfo",
): Promise<boolean> {
  try {
    const raw = await ask<{ opened?: boolean }>(
      "callRecorderOpen",
      { what },
      10_000,
    );
    return raw.opened === true;
  } catch {
    return false;
  }
}

/**
 * A lead call the phone logged by itself (made from the phone's dialer, or
 * taken on the phone), waiting with the recording the phone found for it
 * (owner, 22 Oct 2026). Nothing is uploaded until the seller agrees to the
 * terms. App 0.3.80+.
 */
export type PendingRecording = {
  /** The call's row on the lead: the recording joins it. */
  eventId: string;
  leadId: string;
  startedMs: number;
  seconds: number;
  direction: "outgoing" | "incoming";
  recording: NativeRecording | null;
  /** No recording yet: the phone keeps looking for a few hours after the call. */
  looking: boolean;
};

export type PendingRecordings = {
  items: PendingRecording[];
  /** The phone hides its recordings until All files access is allowed (#49). */
  needsAllFiles: boolean;
  allFilesSupported: boolean;
};

export function parsePending(raw: unknown): PendingRecordings | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  if (!Array.isArray(value.items)) return null;
  const items = value.items.flatMap((item): PendingRecording[] => {
    if (!item || typeof item !== "object") return [];
    const row = item as Record<string, unknown>;
    const direction = text(row.direction);
    if (
      !text(row.eventId) ||
      !text(row.leadId) ||
      (direction !== "outgoing" && direction !== "incoming")
    )
      return [];
    return [
      {
        eventId: text(row.eventId),
        leadId: text(row.leadId),
        startedMs: count(row.startedMs),
        seconds: count(row.seconds),
        direction,
        recording: parseRecording(row.recording),
        looking: row.looking === true,
      },
    ];
  });
  return {
    items,
    needsAllFiles: value.needsAllFiles === true,
    allFilesSupported: value.allFilesSupported === true,
  };
}

/** The lead calls waiting for analysis on this phone; null in a browser or an older app. */
export async function pendingRecordings(): Promise<PendingRecordings | null> {
  if (!inPhoneApp()) return null;
  try {
    return parsePending(await ask("pendingRecordings", {}, 60_000));
  } catch {
    return null;
  }
}

/** Analysed, or "not this call": the phone drops it from the list. */
export async function recordingHandled(
  eventId: string,
): Promise<PendingRecordings | null> {
  try {
    return parsePending(await ask("recordingHandled", { eventId }, 60_000));
  } catch {
    return null;
  }
}

/** Asks Android to let Sales Xray read the phone's call recordings. */
export async function askRecordingAccess(): Promise<boolean> {
  try {
    const raw = await ask<Record<string, unknown>>(
      "requestAccess",
      {},
      120_000,
    );
    return raw.audio === true;
  } catch {
    return false;
  }
}

/**
 * The app could not draw at all (global-error.tsx): the phone app counts it. A web update that fails this way twice
 * within ten minutes goes back to the copy before it by itself (sales-xray-apps LiveWeb.broke). Nothing is sent while
 * offline or in a browser; an older app does not know the word and ignores it.
 */
export function webFailed(): void {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return;
  try {
    channel()?.postMessage(
      JSON.stringify({ id: "web-failed", method: "webFailed", args: {} }),
    );
  } catch {
    // The page is failing already: nothing more to do here.
  }
}

/**
 * Signals from the phone app: "resume" when it comes back to the front,
 * "alert" when a lead alert arrives while it is open, "calls" when it logged
 * new work calls. Older apps send none; the page also listens for the
 * browser's own visibility change.
 */
export function onPhoneSignal(listener: (event: string) => void): () => void {
  const handle = (event: Event) => {
    const detail = (event as CustomEvent<{ event?: unknown }>).detail;
    if (typeof detail?.event === "string") listener(detail.event);
  };
  window.addEventListener("sx-phone", handle);
  return () => window.removeEventListener("sx-phone", handle);
}

/**
 * Opens a Facebook or Google sign-in in the phone's own browser (they refuse
 * the app's web view); the app comes back to this page when it is done.
 */
export async function openConnect(url: string): Promise<boolean> {
  try {
    const raw = await ask<{ opened?: boolean }>("openConnect", { url }, 10_000);
    return raw.opened === true;
  } catch {
    return false;
  }
}

/** One event the phone app collected (app 1.0.26+): an sx.* name and its fields. */
export type PhoneTelemetryEvent = {
  name: string;
  fields: Record<string, string | number | boolean>;
};

/**
 * Takes what the phone app collected since the last read (at most 50 events,
 * kept only in its memory; app 1.0.26+). The app never sends anything itself:
 * the page sends these under the person's usage-analytics switch.
 */
export async function drainPhoneTelemetry(): Promise<PhoneTelemetryEvent[]> {
  if (!inPhoneApp()) return [];
  try {
    const raw = await ask<{ events?: unknown }>("telemetry", {}, 3_000);
    if (!Array.isArray(raw?.events)) return [];
    return raw.events.slice(0, 50).flatMap((item: unknown) => {
      const value = item as { name?: unknown; fields?: unknown } | null;
      if (!value || typeof value.name !== "string") return [];
      const fields: Record<string, string | number | boolean> = {};
      if (value.fields && typeof value.fields === "object")
        for (const [key, field] of Object.entries(value.fields))
          if (
            typeof field === "string" ||
            typeof field === "boolean" ||
            (typeof field === "number" && Number.isFinite(field))
          )
            fields[key] = field;
      return [{ name: value.name, fields }];
    });
  } catch {
    return [];
  }
}

/**
 * Tells the phone app whether usage analytics are on for this person. Off, it
 * empties its buffer, stops collecting and stops Crashlytics (app 1.0.26+);
 * older builds don't know the call and ignore it.
 */
export async function tellPhoneTelemetry(on: boolean): Promise<void> {
  if (!inPhoneApp()) return;
  try {
    await ask("telemetryConsent", { on }, 3_000);
  } catch {
    // An older build: nothing to tell.
  }
}

export type AutoCaptureStatus = {
  supported: boolean;
  on: boolean;
  wifiOnly: boolean;
  /**
   * Why lead calls wait on the phone (app builds with autoCaptureHealth, 30 Oct 2026): "ok", "off",
   * or a hold reason such as "profile", "allowance", "signed_out", "consent", "network". Older builds
   * leave it out.
   */
  health?: string;
  /** Calls waiting for that reason. */
  healthCalls?: number;
  /** Calls on their way (waiting for the Undo window or uploading). */
  pending?: number;
  held?: Record<string, number>;
  offSinceMs?: number | null;
  /**
   * The call setup's reading only (captureForSetup): the app has automatic
   * uploads but didn't answer in time, or couldn't reach the server for its
   * phone book; on and wifiOnly are then not known.
   */
  unanswered?: boolean;
  /**
   * The upload-status screen (SX-AUTOUPLOAD, apps #40, 25 Nov 2026); older builds leave these out.
   * lastUploadAt: when this phone last sent a lead call (ms); lastUploadLead: that lead's name.
   */
  lastUploadAt?: number | null;
  lastUploadLead?: string | null;
  /** When the phone last looked for recordings (ms). */
  lastScanAt?: number | null;
  /** Held calls that won't go by themselves (Retry, or upload by hand). */
  failed?: number;
  /** The picked recordings folders, as paths ("MIUI/sound_recorder/call_rec"). */
  folders?: string[];
  /** The call history is read, so recordings named after a contact reach their lead call. */
  callLogMatch?: boolean;
  /** False: this build of the app has no call history at all, so there is nothing to allow (22 Dec 2026 and later). */
  callLogSupported?: boolean;
  /**
   * What the switch needs besides itself (apps of 22 Dec 2026 and later; older ones leave these out): upload notices
   * are allowed, and the phone's recordings can be read. health is "ok" only when both are true.
   */
  notices?: boolean;
  recordings?: boolean;
  /** Connected lead calls of the last `days` days this phone found no recording for, and how many of them came in. */
  unrecorded?: { calls: number; incoming: number; days: number };
};
export async function autoCaptureStatus(): Promise<AutoCaptureStatus | null> {
  if (!inPhoneApp()) return null;
  try {
    return await ask<AutoCaptureStatus>("autoCaptureStatus", {}, 5_000);
  } catch {
    return null;
  }
}

/** How long one reading serves the call setup's next reads (Fix recording, then its sheet). */
const SETUP_READ_MS = 20_000;
let setupRead: {
  at: number;
  from: Channel;
  read: Promise<AutoCaptureStatus | null>;
} | null = null;

/**
 * Automatic uploads as the call setup reads them (owner's OnePlus, bug report
 * #164, 3 Nov 2026: "Fix recording" was slow, then said "This version can't
 * upload calls by itself. Update it from Google Play" on the app from Google
 * Play). The app answers autoCaptureStatus only after it fetches its phone
 * book from the server, on the same single worker as the checklist, so a slow
 * network ran past the 5 s wait, and a timeout read as an app too old to
 * upload. Only an app without the method ("unknown_method") is too old now; a
 * late or failed answer is an app that has uploads, state unknown. One
 * reading (or the one in flight) serves the next 20 s, so Fix recording and
 * the setup it opens wait once, not twice.
 */
export function captureForSetup(): Promise<AutoCaptureStatus | null> {
  const from = channel();
  if (!from) return Promise.resolve(null);
  const now = Date.now();
  if (
    setupRead &&
    setupRead.from === from &&
    now - setupRead.at < SETUP_READ_MS
  )
    return setupRead.read;
  const read = ask<AutoCaptureStatus>("autoCaptureStatus", {}, 5_000).catch(
    (error: unknown): AutoCaptureStatus | null =>
      error instanceof Error && error.message === "unknown_method"
        ? null
        : { supported: true, on: false, wifiOnly: true, unanswered: true },
  );
  setupRead = { at: now, from, read };
  return read;
}

/** Forget the setup's last reading (uploads switched, or a test). */
export function forgetCaptureForSetup(): void {
  setupRead = null;
}

export async function autoCaptureSetup(
  on: boolean,
  wifiOnly: boolean,
): Promise<AutoCaptureStatus> {
  forgetCaptureForSetup();
  return ask<AutoCaptureStatus>("autoCaptureSetup", { on, wifiOnly }, 120_000);
}
/** Try again on the capture-health card: held calls whose cause is gone upload now. */
export async function autoCaptureRetry(): Promise<AutoCaptureStatus | null> {
  if (!inPhoneApp()) return null;
  try {
    return await ask<AutoCaptureStatus>("autoCaptureRetry", {}, 10_000);
  } catch {
    return null;
  }
}
/** A call on the phone's upload queue; hold says why a held one waits (newer builds). */
export type AutoCaptureItem = {
  eventId: string;
  state: string;
  /**
   * Why a held call waits. hours, before_lead, no_lead, pick and refused (apps of 22 Dec 2026 and later): the server
   * did not take the recording; autoCaptureRetryOne puts it on its lead by the seller's own tap.
   */
  hold?: string;
  /** apps #40 (25 Nov 2026) and later: the job, its lead and times (ms), how it was matched. */
  id?: string;
  leadId?: string;
  leadName?: string;
  stamp?: number;
  seconds?: number;
  due?: number;
  uploadedAt?: number;
  matched?: "name" | "call_log";
  /** Native P0-3 queue metadata. Absent on older app builds. */
  recordingMs?: number;
  canCancel?: boolean;
  canAnalyse?: boolean;
};
/** Retry on one held call (the upload-status screen); null when the app can't (older builds). */
export async function autoCaptureRetryOne(
  id: string,
): Promise<AutoCaptureStatus | null> {
  if (!inPhoneApp()) return null;
  try {
    return await ask<AutoCaptureStatus>("autoCaptureRetryOne", { id }, 10_000);
  } catch {
    return null;
  }
}
/**
 * After-call controls read local metadata only, even offline. Do not reuse the
 * network-backed/coalesced status read across an account change. Older apps
 * return null; they keep their existing notification Undo.
 */
export async function afterCallCaptureStates(
  identity: string,
): Promise<AutoCaptureItem[] | null> {
  if (!inPhoneApp() || callAccount !== identity) return null;
  const generation = callAccountGeneration;
  try {
    const raw = await ask<{ items?: unknown }>(
      "autoCaptureLocalStates",
      { identity },
      5_000,
    );
    if (generation !== callAccountGeneration || !Array.isArray(raw?.items))
      return null;
    return raw.items.flatMap((item): AutoCaptureItem[] => {
      if (!item || typeof item !== "object") return [];
      const row = item as Record<string, unknown>;
      if (
        !text(row.id) ||
        !text(row.leadId) ||
        !text(row.state) ||
        count(row.stamp) <= 0
      )
        return [];
      return [
        {
          id: text(row.id),
          eventId: text(row.eventId),
          leadId: text(row.leadId),
          state: text(row.state),
          stamp: count(row.stamp),
          seconds: count(row.seconds),
          recordingMs: Math.max(0, count(row.recordingMs)),
          canCancel: row.state === "waiting" && row.canCancel === true,
        },
      ];
    });
  } catch {
    return null;
  }
}

/** True is the phone's durable acknowledgement; false means it cannot stop this job. */
export async function autoCaptureDecline(
  id: string,
  identity: string,
): Promise<boolean | null> {
  if (!inPhoneApp() || !id || callAccount !== identity) return null;
  const generation = callAccountGeneration;
  try {
    const raw = await ask<{ declined?: unknown }>(
      "autoCaptureDecline",
      { id, identity },
      5_000,
    );
    return generation === callAccountGeneration &&
      typeof raw?.declined === "boolean"
      ? raw.declined
      : null;
  } catch {
    return null;
  }
}

/** Start the exact matched recording in its native queue under existing upload consent. */
export async function autoCaptureAnalyseNow(
  id: string,
  eventId: string,
  identity: string,
): Promise<boolean> {
  if (!inPhoneApp() || !id || !eventId || callAccount !== identity)
    return false;
  const generation = callAccountGeneration;
  try {
    const raw = await ask<{ accepted?: unknown }>(
      "autoCaptureAnalyseNow",
      { id, eventId, identity },
      5_000,
    );
    return generation === callAccountGeneration && raw?.accepted === true;
  } catch {
    return false;
  }
}

let captureStatesRead: Promise<AutoCaptureItem[]> | null = null;
export async function autoCaptureStates(): Promise<AutoCaptureItem[]> {
  if (!inPhoneApp()) return [];
  if (!captureStatesRead)
    captureStatesRead = ask<{ items: AutoCaptureItem[] }>(
      "autoCaptureStates",
      {},
      30_000,
    )
      .then(
        (value) => value.items,
        () => [],
      )
      .finally(() => {
        captureStatesRead = null;
      });
  return captureStatesRead;
}

/**
 * Find my old calls (owner, 20 Nov 2026; sales-xray-apps #38): the phone
 * matches each of these lead calls with no recording to a recording in its
 * folder (the lead's number and the call's time), read-only; old-calls-rules
 * reads the answer. Older apps answer "unknown_method".
 */
export function findOldRecordings(args: {
  calls: {
    eventId: string;
    number: string;
    startedMs: number;
    seconds: number;
  }[];
  sinceMs: number;
}): Promise<unknown> {
  return ask("findOldRecordings", args, 120_000);
}

export const CAPTURE_HEALTH_STATES = [
  "ready",
  "needs_folder",
  "not_recording",
  "switch_dialer",
  "third_party_dialer",
  "google_share",
  "no_recorder",
  "permission_lost",
  "off",
] as const;
export type RecordingHealthState = (typeof CAPTURE_HEALTH_STATES)[number];
export type RecordingHealth = {
  state: RecordingHealthState;
  cause: string;
  title: string;
  body: string;
  fix:
    | "folder"
    | "appSettings"
    | "recorder"
    | "dialer"
    | "share"
    | "uploads"
    | "setup"
    | "manual";
  consecutiveMisses: number;
  lastFoundAt: number | null;
  checkedAt: number;
};
export function parseRecordingHealth(raw: unknown): RecordingHealth | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  if (
    value.available !== true ||
    !CAPTURE_HEALTH_STATES.includes(value.state as RecordingHealthState) ||
    ![
      "folder",
      "appSettings",
      "recorder",
      "dialer",
      "share",
      "uploads",
      "setup",
      "manual",
    ].includes(String(value.fix)) ||
    typeof value.checkedAt !== "number" ||
    !Number.isFinite(value.checkedAt) ||
    !Number.isInteger(value.consecutiveMisses) ||
    Number(value.consecutiveMisses) < 0 ||
    Number(value.consecutiveMisses) > 300 ||
    !["cause", "title", "body"].every((key) => typeof value[key] === "string")
  )
    return null;
  return {
    state: value.state as RecordingHealthState,
    cause: text(value.cause),
    title: text(value.title),
    body: text(value.body),
    fix: value.fix as RecordingHealth["fix"],
    consecutiveMisses: Number(value.consecutiveMisses),
    checkedAt: value.checkedAt,
    lastFoundAt:
      typeof value.lastFoundAt === "number" &&
      Number.isFinite(value.lastFoundAt)
        ? value.lastFoundAt
        : null,
  };
}
/** Every response is guarded against account switches, including a switch away and back. */
export async function recordingHealth(
  identity: string,
  method:
    | "captureHealth"
    | "captureHealthBind"
    | "captureHealthFix"
    | "captureHealthNoRecorder" = "captureHealth",
  noRecorder?: boolean,
): Promise<RecordingHealth | null> {
  if (!inPhoneApp() || callAccount !== identity) return null;
  const generation = callAccountGeneration;
  try {
    const raw = await ask(
      method,
      { identity, ...(noRecorder === undefined ? {} : { noRecorder }) },
      method === "captureHealthBind" ? 30_000 : 5_000,
    );
    return generation === callAccountGeneration
      ? parseRecordingHealth(raw)
      : null;
  } catch {
    return null;
  }
}

/** The Android app's own copy of the pages and its updates (LiveWeb). */
export type WebShell = {
  /** The pages on screen come from the app's copy, not from the website. */
  on: boolean;
  /** The commit that copy was built from, and when. */
  sha: string | null;
  builtAt: number | null;
  live: null | {
    /** The app downloads newer copies by itself. */
    enabled: boolean;
    /** The version it draws: a release's number, or "app" for the built-in copy. */
    serving: string | null;
    /** Downloaded and checked: used from the app's next start. */
    pending: { version: string; sha: string } | null;
    checkedAt: number | null;
    /** How the app's own last check ended. */
    lastResult: string;
  };
  /** What this app can be asked to do (newer apps only). */
  can: { check: boolean; restart: boolean; store: boolean };
};

export function parseWebShell(raw: unknown): WebShell | null {
  if (!raw || typeof raw !== "object") return null;
  const shell = raw as Record<string, unknown>;
  const live =
    shell.liveWeb && typeof shell.liveWeb === "object"
      ? (shell.liveWeb as Record<string, unknown>)
      : null;
  const pending =
    live?.pending && typeof live.pending === "object"
      ? (live.pending as Record<string, unknown>)
      : null;
  const can = Array.isArray(shell.updates) ? shell.updates : [];
  return {
    on: shell.on === true,
    sha: text(shell.sha) || null,
    builtAt: count(shell.builtAtMs) || null,
    live: live && {
      enabled: live.enabled === true,
      serving: text(live.serving) || null,
      pending: pending && {
        version: text(pending.version),
        sha: text(pending.sha),
      },
      checkedAt: count(live.checkedAtMs) || null,
      lastResult: text(live.lastResult),
    },
    can: {
      check: can.includes("checkUpdate"),
      restart: can.includes("restartIntoUpdate"),
      store: can.includes("openStoreUpdate"),
    },
  };
}

/** The app's copy of the pages now; null in a browser and in older apps. */
export async function webShell(): Promise<WebShell | null> {
  if (!inPhoneApp()) return null;
  try {
    return parseWebShell(await ask("webShell", {}, 5_000));
  } catch {
    return null;
  }
}

/** Asks the app to look for new pages now and waits for its answer. */
export async function checkWebUpdate(): Promise<WebShell | null> {
  return parseWebShell(await ask("checkUpdate", {}, 60_000));
}

/** The app changes to the waiting pages at once. False: it kept these. */
export async function restartIntoWebUpdate(): Promise<boolean> {
  try {
    const raw = await ask<{ started?: boolean }>(
      "restartIntoUpdate",
      {},
      10_000,
    );
    return raw?.started === true;
  } catch {
    return false;
  }
}

/** The store's own update window, or its page. False: nothing opened. */
export async function openStoreUpdate(): Promise<boolean> {
  try {
    const raw = await ask<{ opened?: boolean }>("openStoreUpdate", {}, 10_000);
    return raw?.opened === true;
  } catch {
    return false;
  }
}

type CapacitorApp = {
  isPluginAvailable?: (name: string) => boolean;
  Plugins?: { App?: { exitApp?: () => Promise<void> } };
};

const capacitor = () =>
  (globalThis as { Capacitor?: CapacitorApp }).Capacitor ?? null;

/** This Android app can close itself: its next opening is a fresh start. */
export function closesItself(): boolean {
  const app = capacitor();
  try {
    return (
      inPhoneApp() &&
      typeof app?.Plugins?.App?.exitApp === "function" &&
      app.isPluginAvailable?.("App") !== false
    );
  } catch {
    return false;
  }
}

export async function closeApp(): Promise<void> {
  await capacitor()?.Plugins?.App?.exitApp?.();
}

/** Both the origin-bound message channel and the synchronous phone adapter. */
export async function phoneHistory(
  method: "callLogHealth" | "chooseSim" | "checkCallsNow",
  id?: string,
): Promise<unknown> {
  const phone = (
    globalThis as { SXPhone?: Record<string, (id?: string) => unknown> }
  ).SXPhone;
  if (typeof phone?.[method] === "function")
    return id === undefined ? phone[method]() : phone[method](id);
  return ask(method, id === undefined ? {} : { id }, 5000);
}
