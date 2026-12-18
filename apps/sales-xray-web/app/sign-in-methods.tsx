"use client";

/**
 * Settings -> Sign-in & security -> Sign-in methods (orchestrator, 19 Oct 2026:
 * self-serve; owner, 20 Oct: "connect google account, connect facebook account
 * inside the settings"). Lists every way into the account with when it was
 * added and last used, connects Google, Apple or Facebook where this
 * environment offers them, and removes them again. The server allows a change
 * only within 10 minutes of a sign-in and never removes the last way in; it
 * emails the account and audits the change. API: docs/product/identity/
 * sign-in-methods-api.md. 18 Nov 2026 (Wise Life: one person, two Google
 * logins): each Google account is its own row with its own Remove, and
 * "Another Google account" connects one more. 20 Nov 2026 (owner, 19 Nov:
 * work and personal Gmails): each row shows the account's own email, "Add
 * another Google account" connects up to the server's limit (5). 12 Dec
 * 2026 (owner: one account, several sign-ins): extra email addresses, each
 * added with a code sent to it, sign in here too (sign-in-emails.tsx).
 */

import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { Check, KeyRound, Mail, type LucideIcon } from "lucide-react";

import { useIPhoneApp } from "./in-app-client";
import { inPhoneApp } from "./leads/native-phone";
import { notify } from "./notice-center";
import { goToProvider } from "./sign-in-connect";
import {
  parseEmailAddresses,
  SignInEmails,
  type EmailAddress,
} from "./sign-in-emails";
import {
  PhoneFold,
  PhoneRows,
  PhoneRowsGhost,
  RowIcon,
} from "./settings/phone-rows";
import { Address } from "./ui/address";
import { BrandTile } from "./ui/brand-tile";
import { useDesk } from "./ui/desk";
import { PulseTile } from "./ui/pulse-mark";
import styles from "./account-view.module.css";
import local from "./sign-in-methods.module.css";

export type MethodKind =
  | "email_code"
  | "password"
  | "google"
  | "apple"
  | "facebook"
  | "pulse";
type ProviderKind = "google" | "apple" | "facebook" | "pulse";
/** One linked account of a provider (Google may hold several). */
export type ProviderAccount = {
  id: string;
  addedAt: string | null;
  lastUsedAt: string | null;
  removable: boolean;
  /** The email the provider last gave; null until the account signs in again. */
  email: string | null;
};
export type SignInMethod = {
  kind: MethodKind;
  addedAt: string | null;
  lastUsedAt: string | null;
  removable: boolean;
  accounts: ProviderAccount[];
};
/** A provider this environment offers, and whether the account has it. */
export type ConnectOption = {
  kind: ProviderKind;
  label: string;
  connected: boolean;
  /** Connected, and one more account of it may be added (Google). */
  addAnother: boolean;
  /** No more may be added: the person has the most the server allows. */
  atLimit: boolean;
};
/** One row of the list: a way in, or one account of a provider. */
type Row = {
  key: string;
  kind: MethodKind;
  addedAt: string | null;
  lastUsedAt: string | null;
  removable: boolean;
  accountId: string | null;
  label: string;
  email: string | null;
};
type Loaded =
  | { state: "loading" }
  | { state: "failed" }
  | {
      state: "ready";
      methods: SignInMethod[];
      available: ConnectOption[];
      freshMinutes: number;
      maxAccounts: number;
      emails: EmailAddress[];
      maxEmails: number;
    };

const LABELS: Record<MethodKind, string> = {
  email_code: "Email code",
  password: "Password",
  google: "Google",
  apple: "Apple",
  facebook: "Facebook",
  pulse: "Vitals OS",
};
const KINDS = new Set<string>(Object.keys(LABELS));
// Only a provider can be connected or removed; email code and password stay.
const PROVIDERS = new Set<string>(["google", "apple", "facebook", "pulse"]);
const DATE = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
});
// Where the provider sends the person back: this section.
const RETURN_TO = "/settings/security";
// Which provider a Connect went to, for the card on the way back.
const PENDING_KEY = "sx.signInConnect";

const isProvider = (value: unknown): value is ProviderKind =>
  typeof value === "string" && PROVIDERS.has(value);

function when(value: string | null): string | null {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : DATE.format(parsed);
}

export function parseSignInMethods(value: unknown): {
  methods: SignInMethod[];
  available: ConnectOption[];
  freshMinutes: number;
  maxAccounts: number;
  emails: EmailAddress[];
  maxEmails: number;
} | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const body = value as Record<string, unknown>;
  if (!Array.isArray(body.methods)) return null;
  const methods: SignInMethod[] = [];
  for (const raw of body.methods) {
    if (!raw || typeof raw !== "object") return null;
    const item = raw as Record<string, unknown>;
    if (typeof item.kind !== "string" || !KINDS.has(item.kind)) continue;
    const accounts: ProviderAccount[] = [];
    if (PROVIDERS.has(item.kind) && Array.isArray(item.accounts)) {
      for (const one of item.accounts) {
        if (!one || typeof one !== "object") continue;
        const account = one as Record<string, unknown>;
        if (typeof account.id !== "string" || !account.id) continue;
        accounts.push({
          id: account.id,
          addedAt:
            typeof account.added_at === "string" ? account.added_at : null,
          lastUsedAt:
            typeof account.last_used_at === "string"
              ? account.last_used_at
              : null,
          removable: account.removable === true,
          email:
            typeof account.email === "string" && account.email.includes("@")
              ? account.email
              : null,
        });
      }
    }
    methods.push({
      kind: item.kind as MethodKind,
      addedAt: typeof item.added_at === "string" ? item.added_at : null,
      lastUsedAt:
        typeof item.last_used_at === "string" ? item.last_used_at : null,
      removable: item.removable === true && PROVIDERS.has(item.kind),
      accounts,
    });
  }
  const available: ConnectOption[] = [];
  for (const raw of Array.isArray(body.available) ? body.available : []) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    if (!isProvider(item.kind)) continue;
    // The account's own list wins if the two ever disagree.
    const connected =
      item.connected === true ||
      methods.some((method) => method.kind === item.kind);
    available.push({
      kind: item.kind,
      label: typeof item.label === "string" ? item.label : LABELS[item.kind],
      connected,
      addAnother: connected && item.add_another === true,
      atLimit: connected && item.at_limit === true,
    });
  }
  const minutes =
    typeof body.fresh_minutes === "number" && body.fresh_minutes > 0
      ? body.fresh_minutes
      : 10;
  const maxAccounts =
    typeof body.max_accounts === "number" && body.max_accounts > 0
      ? body.max_accounts
      : 5;
  const maxEmails =
    typeof body.max_emails === "number" && body.max_emails > 0
      ? body.max_emails
      : 5;
  return {
    methods,
    available,
    freshMinutes: minutes,
    maxAccounts,
    emails: parseEmailAddresses(body.email_addresses),
    maxEmails,
  };
}

/** A provider with several accounts shows each as its own row. */
function rowsOf(methods: SignInMethod[]): Row[] {
  return methods.flatMap((method): Row[] => {
    if (method.accounts.length < 2)
      return [
        {
          key: method.kind,
          kind: method.kind,
          addedAt: method.addedAt,
          lastUsedAt: method.lastUsedAt,
          removable: method.removable,
          accountId: null,
          label: LABELS[method.kind],
          email: method.accounts[0]?.email ?? null,
        },
      ];
    return method.accounts.map((account, index) => ({
      key: `${method.kind}:${account.id}`,
      kind: method.kind,
      addedAt: account.addedAt,
      lastUsedAt: account.lastUsedAt,
      removable: account.removable,
      accountId: account.id,
      label: `${LABELS[method.kind]} account ${index + 1}`,
      email: account.email,
    }));
  });
}

function hint(
  method: Pick<Row, "kind" | "addedAt" | "lastUsedAt"> & {
    email?: string | null;
  },
): string {
  if (method.kind === "email_code")
    return method.email
      ? `A one-time code to ${method.email}.`
      : "A one-time code to your email address.";
  const parts = [
    // Which account it is comes first (owner, 19 Nov 2026).
    method.email ?? null,
    when(method.addedAt) ? `Added ${when(method.addedAt)}` : null,
    when(method.lastUsedAt) ? `last used ${when(method.lastUsedAt)}` : null,
  ].filter(Boolean);
  if (method.kind === "password" && parts.length === 0)
    return "Your Authority Closers password.";
  return parts.join(", ") || "On your account.";
}

// Each way in by its logo; email code and password by an icon.
const TILES: Record<MethodKind, { brands?: string[]; icon?: LucideIcon }> = {
  email_code: { icon: Mail },
  password: { icon: KeyRound },
  google: { brands: ["google"] },
  apple: { brands: ["apple"] },
  facebook: { brands: ["facebook"] },
  pulse: {},
};

/** The corner card for the way back from a provider, or null. */
export function connectReturnNotice(
  search: string,
  pending: string | null,
): Parameters<typeof notify>[0] | null {
  const params = new URLSearchParams(search);
  const connected = params.get("connected");
  const error = params.get("connect_error");
  if (!connected && !error) return null;
  const provider = isProvider(connected)
    ? connected
    : isProvider(pending)
      ? pending
      : null;
  const name = provider ? LABELS[provider] : "That account";
  if (connected)
    return {
      id: "sign-in-connect",
      tone: "success",
      title: `${name} is connected`,
      message: provider
        ? `You can now sign in with ${name}.`
        : "You can now sign in with it.",
      timeout: 6000,
    };
  if (error === "limit")
    return {
      id: "sign-in-connect",
      tone: "info",
      title: `${name} wasn’t connected`,
      message: `You have the most ${name} accounts allowed. Remove one, then connect the new one.`,
    };
  return {
    id: "sign-in-connect",
    tone: error === "cancelled" ? "info" : "error",
    title:
      error === "in_use"
        ? `${provider ? `That ${name} account` : name} is already used by another Sales XRay account`
        : error === "cancelled"
          ? `${name} wasn’t connected`
          : `Couldn’t connect ${provider ? name : "that account"}`,
    message:
      error === "in_use"
        ? "Sign in with it to use that account, or connect a different one."
        : error === "cancelled"
          ? "You stopped before it finished. Connect again when you’re ready."
          : "Try again in a moment.",
    timeout: error === "cancelled" ? 6000 : undefined,
  };
}

const noSubscription = () => () => {};

/** The same in a phone row's few words: which account, else since when. */
function shortHint(method: Pick<Row, "kind" | "email" | "addedAt">): ReactNode {
  if (method.email) return <Address value={method.email} />;
  const added = when(method.addedAt);
  return added ? `Added ${added}` : undefined;
}

export function SignInMethods({
  active,
  rows = false,
}: {
  active: boolean;
  /** Inside Settings: a phone draws them as its rows. */
  rows?: boolean;
}) {
  const phone = !useDesk() && rows;
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" });
  const [attempt, setAttempt] = useState(0);
  // A row key: "google", or "google:<account id>" when Google has several.
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // "remove:google" or "connect:facebook": the change that needs a fresh sign-in.
  const [needsFreshSignIn, setNeedsFreshSignIn] = useState<string | null>(null);
  const started = useRef(false);
  const returned = useRef(false);
  // Provider pages open in the phone's browser, which has no Sales Xray session.
  const phoneApp = useSyncExternalStore(
    noSubscription,
    inPhoneApp,
    () => false,
  );
  const iPhoneApp = useIPhoneApp();

  useEffect(() => {
    if (!active && !started.current) return;
    started.current = true;
    const controller = new AbortController();
    fetch("/v1/me/sign-in-methods", {
      credentials: "same-origin",
      cache: "no-store",
      signal: controller.signal,
      headers: { accept: "application/json" },
    })
      .then(async (response) => {
        const parsed = response.ok
          ? parseSignInMethods(await response.json())
          : null;
        if (controller.signal.aborted) return;
        setLoaded(parsed ? { state: "ready", ...parsed } : { state: "failed" });
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoaded({ state: "failed" });
      });
    return () => controller.abort();
  }, [active, attempt]);

  // Back from Google, Apple or Facebook: say how it went once, then drop the
  // query so a reload does not say it again.
  useEffect(() => {
    if (!active || returned.current) return;
    returned.current = true;
    let pending: string | null = null;
    try {
      pending = window.sessionStorage.getItem(PENDING_KEY);
      window.sessionStorage.removeItem(PENDING_KEY);
    } catch {
      pending = null;
    }
    const notice = connectReturnNotice(window.location.search, pending);
    if (!notice) return;
    notify(notice);
    const params = new URLSearchParams(window.location.search);
    params.delete("connected");
    params.delete("connect_error");
    const query = params.toString();
    window.history.replaceState(
      window.history.state,
      "",
      `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`,
    );
  }, [active]);

  async function connect(kind: ProviderKind) {
    setConfirming(null);
    setNeedsFreshSignIn(null);
    setBusy(kind);
    try {
      const response = await fetch(`/v1/me/sign-in-methods/${kind}/connect`, {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
        },
        body: JSON.stringify({ return_to: RETURN_TO }),
      });
      const body = (await response.json().catch(() => null)) as {
        redirect_url?: unknown;
        detail?: unknown;
        code?: unknown;
      } | null;
      if (response.ok && typeof body?.redirect_url === "string") {
        const target = new URL(body.redirect_url, window.location.origin);
        if (
          target.protocol === "https:" ||
          target.origin === window.location.origin
        ) {
          try {
            window.sessionStorage.setItem(PENDING_KEY, kind);
          } catch {
            // Without storage the card on the way back names no provider.
          }
          goToProvider(target.href);
          return;
        }
      }
      if (body?.code === "fresh_sign_in") {
        setNeedsFreshSignIn(`connect:${kind}`);
        notify({
          id: "sign-in-connect",
          tone: "info",
          title: "Sign in again to connect",
          message: `For your safety, sign out and back in, then connect ${LABELS[kind]} within 10 minutes.`,
          timeout: 8000,
        });
        setBusy(null);
        return;
      }
      const known =
        body?.code === "already_connected" || body?.code === "account_limit";
      if (known) setAttempt((value) => value + 1);
      notify({
        id: "sign-in-connect",
        tone: known ? "info" : "error",
        title:
          body?.code === "already_connected"
            ? `${LABELS[kind]} is already connected`
            : `${LABELS[kind]} wasn’t connected`,
        message:
          typeof body?.detail === "string"
            ? body.detail
            : "Try again in a moment.",
      });
    } catch {
      notify({
        id: "sign-in-connect",
        tone: "error",
        title: `${LABELS[kind]} wasn’t connected`,
        message: "Check your connection and try again.",
      });
    }
    setBusy(null);
  }

  async function remove(row: Row) {
    const { kind } = row;
    if (confirming !== row.key) {
      setConfirming(row.key);
      setNeedsFreshSignIn(null);
      return;
    }
    setConfirming(null);
    setBusy(row.key);
    const one = row.accountId
      ? `?account_id=${encodeURIComponent(row.accountId)}`
      : "";
    try {
      const response = await fetch(
        `/v1/me/sign-in-methods/${kind}/remove${one}`,
        {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
          headers: { accept: "application/json" },
        },
      );
      if (response.ok) {
        notify({
          id: "sign-in-method-removed",
          tone: "success",
          title: `${row.label} sign-in removed`,
          message: "We emailed you about this change.",
          timeout: 6000,
        });
        setAttempt((value) => value + 1);
        return;
      }
      const body = (await response.json().catch(() => null)) as {
        detail?: { code?: unknown; message?: unknown };
      } | null;
      if (body?.detail?.code === "fresh_sign_in") {
        setNeedsFreshSignIn(`remove:${row.key}`);
        return;
      }
      notify({
        id: "sign-in-method-removed",
        tone: "error",
        title: `${row.label} sign-in wasn’t removed`,
        message:
          typeof body?.detail?.message === "string"
            ? body.detail.message
            : "Try again in a moment.",
      });
      setAttempt((value) => value + 1);
    } catch {
      notify({
        id: "sign-in-method-removed",
        tone: "error",
        title: `${row.label} sign-in wasn’t removed`,
        message: "Check your connection and try again.",
      });
    } finally {
      setBusy(null);
    }
  }

  if (loaded.state === "loading" && phone)
    return <PhoneRowsGhost rows={[5]} label="Sign-in methods" />;
  if (loaded.state === "loading")
    // The rows' own outline, so nothing moves when the list arrives.
    return (
      <section aria-label="Sign-in methods" aria-busy="true">
        {[0, 1, 2].map((index) => (
          <div className={styles.row} key={index}>
            <div className={local.lead}>
              <span className={local.placeholderTile} />
              <span className={local.placeholderText}>
                <i />
                <i />
              </span>
            </div>
          </div>
        ))}
      </section>
    );
  if (loaded.state === "failed")
    return (
      <div className={styles.row}>
        <div className={styles.rowText}>
          <span className={styles.rowLabel}>Sign-in methods</span>
          <span className={styles.rowHint}>
            Your sign-in methods couldn’t be loaded.
          </span>
        </div>
        <div className={styles.rowControl}>
          <button
            data-sx-feature="settings_signin_methods_try_again"
            type="button"
            className={styles.secondary}
            onClick={() => setAttempt((value) => value + 1)}
          >
            Try again
          </button>
        </div>
      </div>
    );
  // The sign-in page's rule (account-auth.tsx, App Store 4.8): the iPhone app
  // offers Google, Facebook and Vitals OS only beside Apple. What is already
  // connected stays, with its Remove.
  const toConnect =
    iPhoneApp && !loaded.available.some((option) => option.kind === "apple")
      ? []
      : loaded.available.filter(
          (option) => !option.connected || option.addAnother,
        );
  const full = loaded.available.filter((option) => option.atLimit);
  const main = loaded.emails.find((row) => row.main)?.email ?? null;

  if (phone) {
    const face = (kind: MethodKind) =>
      kind === "pulse" ? (
        <PulseTile size={30} />
      ) : TILES[kind].icon ? (
        <RowIcon icon={TILES[kind].icon} tone="me" />
      ) : (
        <BrandTile {...TILES[kind]} size={30} tone="ink" />
      );
    const signInAgain = (doing: string) =>
      `Sign out and in again, then ${doing} within ${loaded.freshMinutes} minutes.`;
    return (
      <PhoneRows name="Sign-in methods">
        {rowsOf(loaded.methods).map((method) => (
          <PhoneFold
            key={method.key}
            face={face(method.kind)}
            compact
            title={method.label}
            sub={
              needsFreshSignIn === `remove:${method.key}`
                ? signInAgain("remove it")
                : method.kind === "email_code"
                  ? main && <Address value={main} />
                  : shortHint(method)
            }
            control={
              method.removable ? (
                <button
                  data-sx-feature="settings_signin_methods_remove"
                  type="button"
                  className={local.rowRemove}
                  disabled={busy !== null}
                  data-sure={confirming === method.key || undefined}
                  aria-label={
                    busy === method.key
                      ? undefined
                      : confirming === method.key
                        ? `Remove ${method.label}? Tap again to remove it`
                        : `Remove ${method.label}`
                  }
                  onClick={() => void remove(method)}
                >
                  {busy === method.key
                    ? "Removing…"
                    : confirming === method.key
                      ? "Remove?"
                      : "Remove"}
                </button>
              ) : (
                <Check size={20} aria-label="On" className={local.rowOn} />
              )
            }
          />
        ))}
        <SignInEmails
          emails={loaded.emails}
          maxEmails={loaded.maxEmails}
          freshMinutes={loaded.freshMinutes}
          onChanged={() => setAttempt((value) => value + 1)}
          phone
        />
        {toConnect.map((option) => (
          <PhoneFold
            key={option.kind}
            face={face(option.kind)}
            compact
            title={option.addAnother ? `Another ${option.label}` : option.label}
            sub={
              needsFreshSignIn === `connect:${option.kind}`
                ? signInAgain("connect it")
                : phoneApp
                  ? "Connect it from a browser"
                  : undefined
            }
            control={
              phoneApp ? null : (
                <button
                  data-sx-feature="settings_signin_methods_connect"
                  type="button"
                  className={local.rowConnect}
                  disabled={busy !== null}
                  aria-label={`Connect ${option.label}`}
                  data-connect={option.kind}
                  onClick={() => void connect(option.kind)}
                >
                  {busy === option.kind ? "Opening…" : "Connect"}
                </button>
              )
            }
          />
        ))}
        {full.map((option) => (
          <PhoneFold
            key={`full:${option.kind}`}
            face={face(option.kind)}
            compact
            title={`Another ${option.label}`}
            sub={`${loaded.maxAccounts} is the most. Remove one first.`}
            control={null}
          />
        ))}
      </PhoneRows>
    );
  }

  return (
    <section aria-label="Sign-in methods">
      {rowsOf(loaded.methods).map((method) => (
        <div className={styles.row} key={method.key}>
          <div className={local.lead}>
            {method.kind === "pulse" ? (
              <PulseTile size={36} />
            ) : (
              <BrandTile {...TILES[method.kind]} size={36} tone="ink" />
            )}
            <div className={styles.rowText}>
              <span className={styles.rowLabel}>{method.label}</span>
              <span className={styles.rowHint}>
                {needsFreshSignIn === `remove:${method.key}`
                  ? `For your safety, sign out below and sign in again, then remove it within ${loaded.freshMinutes} minutes.`
                  : hint(
                      method.kind === "email_code"
                        ? { ...method, email: main }
                        : method,
                    )}
              </span>
            </div>
          </div>
          {method.removable ? (
            <div className={styles.rowControl}>
              <button
                data-sx-feature="settings_signin_methods_remove"
                type="button"
                className={styles.danger}
                disabled={busy !== null}
                onClick={() => void remove(method)}
              >
                {busy === method.key
                  ? "Removing…"
                  : confirming === method.key
                    ? `Remove ${method.label}?`
                    : "Remove"}
              </button>
            </div>
          ) : null}
        </div>
      ))}
      <SignInEmails
        emails={loaded.emails}
        maxEmails={loaded.maxEmails}
        freshMinutes={loaded.freshMinutes}
        onChanged={() => setAttempt((value) => value + 1)}
      />
      {toConnect.map((option) => (
        <div
          className={styles.row}
          key={option.kind}
          data-connect={option.kind}
        >
          <div className={local.lead}>
            {option.kind === "pulse" ? (
              <PulseTile size={36} />
            ) : (
              <BrandTile brands={[option.kind]} size={36} />
            )}
            <div className={styles.rowText}>
              <span className={styles.rowLabel}>
                {option.addAnother
                  ? `Add another ${option.label} account`
                  : option.label}
              </span>
              <span className={styles.rowHint}>
                {needsFreshSignIn === `connect:${option.kind}`
                  ? `For your safety, sign out below and sign in again, then connect it within ${loaded.freshMinutes} minutes.`
                  : phoneApp
                    ? `Connect ${option.label} from a computer or your phone’s browser.`
                    : option.addAnother
                      ? `Work and personal ${option.label} logins? Connect up to ${loaded.maxAccounts}, and each one signs you in here.`
                      : `Not connected. Sign in with your ${option.label} account too.`}
              </span>
            </div>
          </div>
          {phoneApp ? null : (
            <div className={styles.rowControl}>
              <button
                data-sx-feature="settings_signin_methods_connect"
                type="button"
                className={`${styles.secondary} ${local.connect}`}
                disabled={busy !== null}
                onClick={() => void connect(option.kind)}
              >
                {busy === option.kind ? "Opening…" : "Connect"}
              </button>
            </div>
          )}
        </div>
      ))}
      {full.map((option) => (
        <div
          className={styles.row}
          key={`full:${option.kind}`}
          data-connect-full={option.kind}
        >
          <div className={styles.rowText}>
            <span className={styles.rowHint}>
              {`You have ${loaded.maxAccounts} ${option.label} accounts, the most allowed. Remove one to add another.`}
            </span>
          </div>
        </div>
      ))}
    </section>
  );
}
