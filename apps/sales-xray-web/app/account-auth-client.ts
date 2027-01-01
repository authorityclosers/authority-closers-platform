import type {
  NativeSignInError,
  NativeSignInProvider,
} from "./leads/native-phone";
import { plainPath } from "./plain-path";
import { appVersion, noteSignIn } from "./telemetry";

export type EmailCodeConfig = {
  enabled: boolean;
  consent_version: string | null;
  google_enabled: boolean;
  /** Each provider shows only once its settings exist on the server. */
  apple_enabled: boolean;
  facebook_enabled: boolean;
  /** Sign in with Vitals OS (formerly Pulse, our work app), once set up here. */
  pulse_enabled: boolean;
  expires_in_seconds: number;
  resend_after_seconds: number;
};

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid sign-in response");
  return value as Record<string, unknown>;
}

export function parseCodeTiming(value: unknown) {
  const item = object(value);
  const expiry = item.expires_in_seconds;
  const resend = item.resend_after_seconds;
  if (
    !Number.isInteger(expiry) ||
    Number(expiry) < 1 ||
    Number(expiry) > 3600 ||
    !Number.isInteger(resend) ||
    Number(resend) < 0 ||
    Number(resend) > Number(expiry)
  )
    throw new Error("Invalid sign-in timing");
  return {
    expires_in_seconds: Number(expiry),
    resend_after_seconds: Number(resend),
  };
}

function optionalFlag(value: unknown) {
  if (value === undefined) return false;
  if (typeof value !== "boolean")
    throw new Error("Invalid sign-in configuration");
  return value;
}

export function parseEmailCodeConfig(value: unknown): EmailCodeConfig {
  const item = object(value);
  // Older servers send no Apple or Facebook flag: both stay hidden.
  const apple = optionalFlag(item.apple_enabled);
  const facebook = optionalFlag(item.facebook_enabled);
  const pulse = optionalFlag(item.pulse_enabled);
  if (
    typeof item.enabled !== "boolean" ||
    typeof item.google_enabled !== "boolean" ||
    (item.consent_version !== null &&
      (typeof item.consent_version !== "string" ||
        !item.consent_version.trim() ||
        item.consent_version.length > 64)) ||
    ((item.enabled || item.google_enabled || apple || facebook || pulse) &&
      item.consent_version === null)
  )
    throw new Error("Invalid sign-in configuration");
  return {
    ...parseCodeTiming(item),
    enabled: item.enabled,
    consent_version: item.consent_version,
    google_enabled: item.google_enabled,
    apple_enabled: apple,
    facebook_enabled: facebook,
    pulse_enabled: pulse,
  };
}

export function parseAuthenticatedAccount(value: unknown) {
  const item = object(value);
  if (
    item.authenticated !== true ||
    typeof item.person_id !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      item.person_id,
    ) ||
    typeof item.account_created !== "boolean" ||
    typeof item.profile_complete !== "boolean"
  )
    throw new Error("Sign-in was not confirmed");
  return { personId: item.person_id, profileComplete: item.profile_complete };
}

export async function emailCodeRequest(
  path: "config" | "request" | "verify",
  signal: AbortSignal,
  body?: unknown,
) {
  const response = await fetch(
    `/v1/auth/email-code/${path}${path === "config" ? "?surface=sales_xray" : ""}`,
    {
      method: body === undefined ? "GET" : "POST",
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      signal,
      headers: {
        accept: "application/json",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
  );
  // Do not echo server/provider bodies, email-existence details or raw errors.
  if (!response.ok) {
    if (await isClosedAccount(response)) throw new Error(ACCOUNT_CLOSED);
    if (response.status === 429) {
      const code = await problemCode(response);
      throw new Error(
        code === CODES_USED_UP || code === CODE_TRIES_USED_UP
          ? code
          : RATE_LIMITED,
      );
    }
    throw new Error("sign-in-unavailable");
  }
  if (path === "verify") noteSignIn("email_code");
  return response.json() as Promise<unknown>;
}

/**
 * Settings -> Security -> Delete account closed this account (its deletion is
 * waiting): every sign-in answers 403 "account_closed" until it is carried out.
 */
export const ACCOUNT_CLOSED = "account-closed";
/** Facebook in the phone app with no sign-in of its own yet: never Chrome (24 Oct 2026). */
export const FACEBOOK_NOT_READY =
  "Facebook sign-in isn’t ready on this phone yet. Use Google or email.";

export const ACCOUNT_CLOSED_MESSAGE =
  "This account is closed because its deletion was asked for. If that was a mistake, write to admin@authorityclosers.com.";

/** Too many requests from here in a short time. */
export const RATE_LIMITED = "rate-limited";
/** The hour's emails for this address are sent: its newest code still works. */
export const CODES_USED_UP = "email_codes_used_up";
/** The hour's tries at this address's codes are used up. */
export const CODE_TRIES_USED_UP = "email_code_tries_used_up";

async function problemCode(response: Response) {
  const body = (await response.json().catch(() => null)) as {
    code?: unknown;
  } | null;
  return body?.code;
}

async function isClosedAccount(response: Response) {
  if (response.status !== 403) return false;
  return (await problemCode(response)) === "account_closed";
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The popup message is only a signal. The account session is read again. */
export const AUTH_COMPLETE_MESSAGE = "sales-xray-auth-complete";

export type AuthCompletionResult =
  | "success"
  | "failed"
  | "review_terms"
  | "unavailable"
  /** The email already has an account this provider may not join. */
  | "account_exists"
  /** The provider shared no (verified) email address. */
  | "no_email"
  /** Settings -> Connect: the provider is now on the signed-in account. */
  | "linked"
  /** Settings -> Connect: that provider account signs in to another account. */
  | "already_linked"
  /** Settings -> Connect: sign in again first (within 10 minutes). */
  | "fresh_sign_in"
  /** The account's deletion was asked for, which closed it. */
  | "account_closed";

const AUTH_COMPLETION_RESULTS = new Set<AuthCompletionResult>([
  "success",
  "failed",
  "review_terms",
  "unavailable",
  "account_exists",
  "no_email",
  "linked",
  "already_linked",
  "fresh_sign_in",
  "account_closed",
]);

export function parseAuthCompletionQuery(
  query: Record<string, string | string[] | undefined>,
): { flow: string; result: AuthCompletionResult } | null {
  if (Reflect.ownKeys(query).length !== 2) return null;
  const { flow, auth_result } = query;
  if (
    typeof flow !== "string" ||
    !UUID.test(flow) ||
    typeof auth_result !== "string" ||
    !AUTH_COMPLETION_RESULTS.has(auth_result as AuthCompletionResult)
  )
    return null;
  return { flow, result: auth_result as AuthCompletionResult };
}

export function isAuthCompleteMessage(
  value: unknown,
  flow: string,
): value is {
  type: typeof AUTH_COMPLETE_MESSAGE;
  flow: string;
  auth_result: AuthCompletionResult;
} {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  return (
    item.type === AUTH_COMPLETE_MESSAGE &&
    UUID.test(flow) &&
    item.flow === flow &&
    typeof item.auth_result === "string" &&
    AUTH_COMPLETION_RESULTS.has(item.auth_result as AuthCompletionResult) &&
    Reflect.ownKeys(item).length === 3 &&
    Object.hasOwn(item, "type") &&
    Object.hasOwn(item, "flow") &&
    Object.hasOwn(item, "auth_result")
  );
}

export function parseAuthCompletionUrl(
  url: string,
  origin: string,
  flow: string,
): AuthCompletionResult | null {
  try {
    const parsed = new URL(url, origin);
    if (
      parsed.origin !== origin ||
      parsed.pathname !== "/auth/complete" ||
      parsed.hash
    )
      return null;
    const keys = [...parsed.searchParams.keys()];
    if (
      keys.length !== 2 ||
      keys.some((key) => key !== "flow" && key !== "auth_result")
    )
      return null;
    const flows = parsed.searchParams.getAll("flow");
    const results = parsed.searchParams.getAll("auth_result");
    if (
      flows.length !== 1 ||
      results.length !== 1 ||
      flows[0] !== flow ||
      !UUID.test(flow)
    )
      return null;
    return AUTH_COMPLETION_RESULTS.has(results[0] as AuthCompletionResult)
      ? (results[0] as AuthCompletionResult)
      : null;
  } catch {
    return null;
  }
}

export async function readGoogleCompletion(flow: string, signal: AbortSignal) {
  if (!UUID.test(flow)) throw new Error("Google sign-in was not confirmed");
  const response = await fetch("/v1/auth/google/completion", {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    signal,
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ flow_id: flow }),
  });
  if (!response.ok) throw new Error("Google sign-in was not confirmed");
  const value = await response.json();
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Google sign-in was not confirmed");
  const item = value as Record<string, unknown>;
  if (
    item.matched !== true ||
    Reflect.ownKeys(item).length !== 1 ||
    !Object.hasOwn(item, "matched")
  )
    throw new Error("Google sign-in was not confirmed");
  return true as const;
}

export function validAuthFlow(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

export function parseCanonicalSession(value: unknown) {
  const item = object(value);
  if (
    typeof item.person_id !== "string" ||
    !UUID.test(item.person_id) ||
    typeof item.session_id !== "string" ||
    !UUID.test(item.session_id) ||
    !Array.isArray(item.workspaces) ||
    (item.selected_tenant_id !== null &&
      (typeof item.selected_tenant_id !== "string" ||
        !UUID.test(item.selected_tenant_id)))
  )
    throw new Error("Account session was not confirmed");
  return { personId: item.person_id, sessionId: item.session_id };
}

export async function readCanonicalSession(signal: AbortSignal) {
  const response = await fetch("/v1/me/workspaces", {
    method: "GET",
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    signal,
    headers: { accept: "application/json" },
  });
  if (!response.ok) throw new Error("Account session was not confirmed");
  return parseCanonicalSession(await response.json());
}

/** What the server answers for the phone's own sign-in (native/start). */
export type NativeSignInStart = {
  state: string;
  nonce: string;
  clientId?: string;
  appId?: string;
  clientToken?: string;
};

const NATIVE_STATE = /^[A-Za-z0-9_-]{32,160}$/;

export function parseNativeSignInStart(
  value: unknown,
): NativeSignInStart | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = object(value);
  const text = (key: string) =>
    typeof raw[key] === "string" && raw[key] && String(raw[key]).length <= 512
      ? String(raw[key])
      : undefined;
  const state = text("state");
  const nonce = text("nonce");
  if (!state || !NATIVE_STATE.test(state) || !nonce) return null;
  return {
    state,
    nonce,
    ...(text("client_id") ? { clientId: text("client_id") } : {}),
    ...(text("app_id") ? { appId: text("app_id") } : {}),
    ...(text("client_token") ? { clientToken: text("client_token") } : {}),
  };
}

/**
 * Starts the phone's own sign-in: the same transaction as the browser start, by
 * fetch. Null when the server could not prepare a native sign-in.
 */
export async function startNativeSignIn(
  provider: NativeSignInProvider,
  body: {
    consent_version: string;
    return_path: string;
  },
  signal: AbortSignal,
): Promise<NativeSignInStart | null> {
  let response: Response;
  try {
    response = await fetch(`/v1/auth/${provider}/native/start`, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      signal,
      headers: {
        accept: "application/json",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        action: "authenticate",
        consent: true,
        age_attested: true,
        ...body,
      }),
    });
  } catch (error) {
    if (signal.aborted) throw error;
    return null;
  }
  if (!response.ok) return null;
  return parseNativeSignInStart(await response.json().catch(() => null));
}

/**
 * Send the phone's token to the same-origin callback and read its flow-bound result.
 */
export async function finishNativeSignIn(
  provider: NativeSignInProvider,
  state: string,
  token: string,
  flow: string,
  signal: AbortSignal,
): Promise<AuthCompletionResult> {
  const response = await fetch(`/v1/auth/${provider}/native/finish`, {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    signal,
    headers: { accept: "application/json" },
    body: new URLSearchParams({ state, token }),
  });
  if (!response.ok) return "failed";
  const url = object(await response.json()).completion_url;
  return typeof url === "string"
    ? (parseAuthCompletionUrl(url, window.location.origin, flow) ?? "failed")
    : "failed";
}

export function reportNativeSignIn(
  provider: NativeSignInProvider,
  stage: "start" | "sheet" | "finish",
  code: NativeSignInError,
) {
  const version = appVersion(navigator.userAgent) ?? "";
  void fetch("/v1/auth/native/diagnostic", {
    method: "POST",
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
    keepalive: true,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      provider,
      stage,
      code,
      app_version: /^[0-9]{1,5}(?:\.[0-9]{1,5}){1,3}$/.test(version)
        ? version
        : "unknown",
    }),
  }).catch(() => {});
}

export async function passwordLogin(
  email: string,
  password: string,
  signal: AbortSignal,
) {
  const response = await fetch("/v1/auth/password/login", {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    signal,
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (!response.ok) {
    if (await isClosedAccount(response)) throw new Error(ACCOUNT_CLOSED);
    throw new Error(
      response.status === 429
        ? RATE_LIMITED
        : "Password sign-in was not confirmed",
    );
  }
  const session = await readCanonicalSession(signal);
  noteSignIn("password");
  return session;
}

export function maskedEmail(email: string) {
  const at = email.lastIndexOf("@");
  return at > 0 ? `${email.slice(0, 1)}•••${email.slice(at)}` : "your email";
}

/**
 * Full-page sign-in, for browsers that block the sign-in window: the Claude
 * desktop pane, and Facebook's and Instagram's in-app browsers, where people
 * arrive from lead ads. The same click navigates this tab through
 * /v1/auth/<provider>/start; /auth/complete confirms the flow's receipt, keeps
 * a short "signed in" note for this tab and returns to the starting page,
 * where the sign-in screen finishes as it does after the window.
 */
export type SignInProvider = "google" | "apple" | "facebook" | "pulse";
const SIGN_IN_PROVIDERS = new Set<SignInProvider>([
  "google",
  "apple",
  "facebook",
  "pulse",
]);

export function providerLabel(provider: SignInProvider) {
  return provider === "google"
    ? "Google"
    : provider === "apple"
      ? "Apple"
      : provider === "pulse"
        ? "Vitals OS"
        : "Facebook";
}

export function providerEnabled(
  config: EmailCodeConfig | null | undefined,
  provider: SignInProvider,
) {
  if (!config?.consent_version) return false;
  return provider === "google"
    ? config.google_enabled
    : provider === "apple"
      ? config.apple_enabled
      : provider === "pulse"
        ? config.pulse_enabled
        : config.facebook_enabled;
}

const REDIRECT_KEY = "sx.signIn.redirect";
const RESULT_KEY = "sx.signIn.result";
/** As long as the server keeps the sign-in transaction. */
const REDIRECT_MAX_AGE_MS = 10 * 60 * 1000;
/** The receipt the completion page checked is good for three minutes. */
const RESULT_MAX_AGE_MS = 3 * 60 * 1000;

/** In-app browsers known to break sign-in windows. */
const POPUP_HOSTILE =
  /\bFBA[NV]\/|\bFB_IAB\b|\bFB4A\b|\bFBIOS\b|\bInstagram[ /]\d|\bLinkedInApp\b|\bBytedanceWebview\b|\bmusical_ly_|\bSnapchat\/|\bLine\/\d/i;

export function popupHostileBrowser(userAgent: string | null | undefined) {
  return POPUP_HOSTILE.test(userAgent ?? "");
}

// The settings dialog lives in the hash of any page (settings-open.ts).
const SETTINGS_HASH = /^#settings(?:\/[a-z-]{1,32})?$/;
const ID = "[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}";
// What our alerts and links open on Leads and Chats: ids only, nothing typed.
const PAGE_HASHES: Readonly<Record<string, RegExp>> = {
  "/leads": new RegExp(
    `^#(?:add=lead|fix-recording|lead=${ID}(?:(?:&paid=1)?&call=1|&paid=1|&(?:report|after_call)=${ID}|&chat=(?:whatsapp|messenger|instagram))?)$`,
    "i",
  ),
  "/chats": new RegExp(
    `^#chat=(?:whatsapp|messenger|instagram):${ID}(?::(?:${ID}|[0-9a-f]{16}))?$`,
    "i",
  ),
};

/** A same-origin page to come back to; never the completion or API paths. */
export function safeReturnPath(candidate: unknown): string {
  if (
    typeof candidate !== "string" ||
    candidate.length > 512 ||
    !candidate.startsWith("/") ||
    candidate.startsWith("//") ||
    candidate.includes("\\")
  )
    return "/";
  try {
    const url = new URL(candidate, "https://sales-xray.invalid");
    if (
      url.origin !== "https://sales-xray.invalid" ||
      url.pathname.startsWith("//") ||
      url.pathname.startsWith("/auth/complete") ||
      url.pathname.startsWith("/v1/")
    )
      return "/";
    const hash =
      SETTINGS_HASH.test(url.hash) ||
      PAGE_HASHES[plainPath(url.pathname)]?.test(url.hash)
        ? url.hash
        : "";
    return `${url.pathname}${url.search}${hash}`;
  } catch {
    return "/";
  }
}

function sessionStore(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function rememberRedirectSignIn(
  flow: string,
  provider: SignInProvider,
  returnTo: string,
) {
  if (!UUID.test(flow)) return false;
  try {
    sessionStore()?.setItem(
      REDIRECT_KEY,
      JSON.stringify({
        flow,
        provider,
        returnTo: safeReturnPath(returnTo),
        at: Date.now(),
      }),
    );
    return true;
  } catch {
    return false;
  }
}

/** The page a full-page sign-in started from, for this exact flow. */
export function readRedirectSignIn(
  flow: string,
): { provider: SignInProvider; returnTo: string } | null {
  try {
    const raw = sessionStore()?.getItem(REDIRECT_KEY);
    const kept = JSON.parse(raw ?? "null") as {
      flow?: unknown;
      provider?: unknown;
      returnTo?: unknown;
      at?: unknown;
    } | null;
    if (
      !kept ||
      kept.flow !== flow ||
      !UUID.test(flow) ||
      typeof kept.provider !== "string" ||
      !SIGN_IN_PROVIDERS.has(kept.provider as SignInProvider) ||
      typeof kept.at !== "number" ||
      Date.now() - kept.at > REDIRECT_MAX_AGE_MS
    )
      return null;
    return {
      provider: kept.provider as SignInProvider,
      returnTo: safeReturnPath(kept.returnTo),
    };
  } catch {
    return null;
  }
}

export function forgetRedirectSignIn() {
  try {
    sessionStore()?.removeItem(REDIRECT_KEY);
  } catch {
    // Nothing kept, nothing to forget.
  }
}

/** The page a full-page sign-in started from, once, for this exact flow. */
export function takeRedirectSignIn(flow: string) {
  const started = readRedirectSignIn(flow);
  forgetRedirectSignIn();
  return started;
}

export function keepSignInResult(
  result: AuthCompletionResult,
  provider: SignInProvider,
) {
  if (result === "success") noteSignIn(provider);
  try {
    sessionStore()?.setItem(
      RESULT_KEY,
      JSON.stringify({ result, provider, at: Date.now() }),
    );
  } catch {
    // Without storage the starting page simply shows the sign-in again.
  }
}

/** The outcome of a full-page sign-in this tab just came back from. */
export function readSignInResult(): {
  result: AuthCompletionResult;
  provider: SignInProvider;
} | null {
  try {
    const raw = sessionStore()?.getItem(RESULT_KEY);
    if (raw === null || raw === undefined) return null;
    const kept = JSON.parse(raw) as {
      result?: unknown;
      provider?: unknown;
      at?: unknown;
    } | null;
    if (
      !kept ||
      typeof kept.at !== "number" ||
      Date.now() - kept.at > RESULT_MAX_AGE_MS ||
      typeof kept.result !== "string" ||
      !AUTH_COMPLETION_RESULTS.has(kept.result as AuthCompletionResult) ||
      typeof kept.provider !== "string" ||
      !SIGN_IN_PROVIDERS.has(kept.provider as SignInProvider)
    )
      return null;
    return {
      result: kept.result as AuthCompletionResult,
      provider: kept.provider as SignInProvider,
    };
  } catch {
    return null;
  }
}

export function forgetSignInResult() {
  try {
    sessionStore()?.removeItem(RESULT_KEY);
  } catch {
    // Nothing kept, nothing to forget.
  }
}

/** The outcome of a full-page sign-in this tab just came back from, once. */
export function takeSignInResult() {
  const returned = readSignInResult();
  forgetSignInResult();
  return returned;
}

/**
 * Settings -> Connect (owner, 20 Oct 2026): add Google, Apple or Facebook to the
 * signed-in account by a page redirect. The server needs a sign-in in the last 10
 * minutes; the result comes back to this page as readSignInResult() ("linked",
 * "already_linked", "fresh_sign_in", "failed" or "unavailable"). Not inside the
 * phone app: its browser tab holds no Sales Xray session.
 */
export function connectProvider(provider: SignInProvider) {
  const flow = crypto.randomUUID();
  rememberRedirectSignIn(
    flow,
    provider,
    window.location.pathname + window.location.search + window.location.hash,
  );
  const parameters = new URLSearchParams({
    action: "link",
    surface: "sales_xray",
    return_path: `/auth/complete?flow=${flow}`,
  });
  window.location.assign(
    new URL(`/v1/auth/${provider}/start?${parameters}`, window.location.origin)
      .href,
  );
}

/** What Settings says after a Connect came back. */
export function connectOutcome(
  result: AuthCompletionResult,
  provider: SignInProvider,
): { tone: "success" | "error"; message: string } {
  const label = providerLabel(provider);
  if (result === "linked")
    return {
      tone: "success",
      message: `${label} is connected. You can now sign in with ${label}.`,
    };
  if (result === "already_linked")
    return {
      tone: "error",
      message: `That ${label} account is already used by another Sales XRay account.`,
    };
  if (result === "fresh_sign_in")
    return {
      tone: "error",
      message: `For your safety, sign out and sign in again, then connect ${label} within 10 minutes.`,
    };
  if (result === "unavailable")
    return {
      tone: "error",
      message: `${label} is unavailable right now. Try again in a moment.`,
    };
  return {
    tone: "error",
    message: `${label} couldn’t be connected. Try again.`,
  };
}
