"use client";

/**
 * Settings -> Sign-in methods -> email addresses (owner, 12 Dec 2026: one
 * account, several sign-ins; Ankita signed in with her Gmail and could not see
 * the workspace her work email was in). Every address listed here signs in to
 * this account with an email code, and invites to any of them reach it. An
 * address is added only after the code sent to it is typed back; one that
 * already belongs to another account is refused. API: docs/product/identity/
 * sign-in-methods-api.md (emails/add, emails/confirm, emails/{id}/remove).
 */

import { useState, type FormEvent } from "react";
import { Mail } from "lucide-react";

import { notify } from "./notice-center";
import { PhoneFold } from "./settings/phone-rows";
import { Address } from "./ui/address";
import { BrandTile } from "./ui/brand-tile";
import styles from "./account-view.module.css";
import local from "./sign-in-methods.module.css";

export type EmailAddress = {
  id: string | null;
  email: string;
  main: boolean;
  signsIn: boolean;
  pending: boolean;
  addedAt: string | null;
  lastUsedAt: string | null;
  removable: boolean;
};

type Step =
  | { state: "closed" }
  | { state: "email" }
  | { state: "code"; email: string };

const DATE = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
});

function when(value: string | null): string | null {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : DATE.format(parsed);
}

export function parseEmailAddresses(value: unknown): EmailAddress[] {
  if (!Array.isArray(value)) return [];
  const rows: EmailAddress[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    if (typeof item.email !== "string" || !item.email.includes("@")) continue;
    rows.push({
      id: typeof item.id === "string" && item.id ? item.id : null,
      email: item.email,
      main: item.main === true,
      signsIn: item.signs_in === true,
      pending: item.pending === true,
      addedAt: typeof item.added_at === "string" ? item.added_at : null,
      lastUsedAt:
        typeof item.last_used_at === "string" ? item.last_used_at : null,
      removable: item.removable === true && item.main !== true,
    });
  }
  return rows;
}

function hintFor(row: EmailAddress): string {
  if (row.pending) return "Waiting for the code we emailed to it.";
  const parts = [
    "Signs in with an email code",
    when(row.addedAt) ? `added ${when(row.addedAt)}` : null,
    when(row.lastUsedAt) ? `last used ${when(row.lastUsedAt)}` : null,
  ].filter(Boolean);
  return parts.join(", ") + ".";
}

async function post(
  path: string,
  body?: Record<string, string>,
): Promise<{
  ok: boolean;
  code: string | null;
  message: string | null;
  data: Record<string, unknown> | null;
}> {
  const response = await fetch(path, {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    headers: {
      accept: "application/json",
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = (await response.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;
  const detail =
    data && typeof data.detail === "object" && data.detail
      ? (data.detail as Record<string, unknown>)
      : null;
  return {
    ok: response.ok,
    code: typeof detail?.code === "string" ? detail.code : null,
    message: typeof detail?.message === "string" ? detail.message : null,
    data,
  };
}

export function SignInEmails({
  emails,
  maxEmails,
  freshMinutes,
  onChanged,
  phone = false,
}: {
  emails: EmailAddress[];
  maxEmails: number;
  freshMinutes: number;
  onChanged: () => void;
  /** A phone's Settings draws them as its rows. */
  phone?: boolean;
}) {
  const [step, setStep] = useState<Step>({ state: "closed" });
  // A phone's row can be shut while a code is on its way, and opened again.
  const [shut, setShut] = useState(false);
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const extras = emails.filter((row) => !row.main);
  const atLimit = extras.length >= maxEmails;

  function fail(code: string | null, message: string | null, fallback: string) {
    if (code === "fresh_sign_in")
      setProblem(
        `For your safety, sign out below and sign in again, then add it within ${freshMinutes} minutes.`,
      );
    else setProblem(message ?? fallback);
  }

  async function sendCode(event?: FormEvent) {
    event?.preventDefault();
    const address = (step.state === "code" ? step.email : email).trim();
    if (!address.includes("@")) {
      setProblem("Enter the email address you want to add.");
      return;
    }
    setBusy("send");
    setProblem(null);
    try {
      const answer = await post("/v1/me/sign-in-methods/emails/add", {
        email: address,
      });
      if (answer.ok) {
        const pending =
          typeof answer.data?.pending === "string"
            ? answer.data.pending
            : address.toLowerCase();
        setStep({ state: "code", email: pending });
        setCode("");
        onChanged();
        notify({
          id: "sign-in-email",
          tone: "info",
          title: "Code sent",
          message: `We emailed a 6-digit code to ${pending}.`,
          timeout: 6000,
        });
      } else
        fail(
          answer.code,
          answer.message,
          "The code wasn’t sent. Try again in a moment.",
        );
    } catch {
      setProblem("Check your connection and try again.");
    } finally {
      setBusy(null);
    }
  }

  async function confirm(event: FormEvent) {
    event.preventDefault();
    if (step.state !== "code") return;
    if (!/^[0-9]{6}$/.test(code.trim())) {
      setProblem("Enter the 6-digit code from the email.");
      return;
    }
    setBusy("confirm");
    setProblem(null);
    try {
      const answer = await post("/v1/me/sign-in-methods/emails/confirm", {
        email: step.email,
        code: code.trim(),
      });
      if (answer.ok) {
        notify({
          id: "sign-in-email",
          tone: "success",
          title: "Email added",
          message: `${step.email} now signs you in to this account.`,
          timeout: 6000,
        });
        setStep({ state: "closed" });
        setEmail("");
        setCode("");
        onChanged();
      } else
        fail(answer.code, answer.message, "That code didn’t work. Try again.");
    } catch {
      setProblem("Check your connection and try again.");
    } finally {
      setBusy(null);
    }
  }

  async function remove(row: EmailAddress) {
    if (!row.id) return;
    const key = row.id;
    if (!row.pending && confirming !== key) {
      setConfirming(key);
      return;
    }
    setConfirming(null);
    setBusy(key);
    try {
      const answer = await post(
        `/v1/me/sign-in-methods/emails/${encodeURIComponent(key)}/remove`,
      );
      if (answer.ok) {
        if (step.state === "code" && step.email === row.email)
          setStep({ state: "closed" });
        notify({
          id: "sign-in-email",
          tone: "success",
          title: row.pending ? "Cancelled" : "Email removed",
          message: row.pending
            ? `${row.email} wasn’t added.`
            : `${row.email} no longer signs you in. We emailed you about this change.`,
          timeout: 6000,
        });
      } else
        notify({
          id: "sign-in-email",
          tone: "error",
          title: "Email wasn’t removed",
          message:
            answer.code === "fresh_sign_in"
              ? `For your safety, sign out below and sign in again, then remove it within ${freshMinutes} minutes.`
              : (answer.message ?? "Try again in a moment."),
        });
      onChanged();
    } catch {
      notify({
        id: "sign-in-email",
        tone: "error",
        title: "Email wasn’t removed",
        message: "Check your connection and try again.",
      });
    } finally {
      setBusy(null);
    }
  }

  const form = (
    <>
      {step.state === "email" ? (
        <form
          className={styles.form}
          aria-label="Add an email"
          onSubmit={(event) => void sendCode(event)}
        >
          <label>
            <span>Email address</span>
            <input
              data-sx-feature="settings_signin_emails_email"
              type="email"
              inputMode="email"
              autoComplete="email"
              maxLength={320}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              autoFocus
            />
          </label>
          {problem ? (
            <p className={styles.errorText} role="alert">
              {problem}
            </p>
          ) : null}
          <div className={styles.actions}>
            <button
              data-sx-feature="settings_signin_emails_send_code"
              data-sx-kind="submit"
              type="submit"
              className={styles.primary}
              disabled={busy !== null}
            >
              {busy === "send" ? "Sending…" : "Send code"}
            </button>
            <button
              data-sx-feature="settings_signin_emails_cancel"
              type="button"
              className={styles.secondary}
              onClick={() => {
                setProblem(null);
                setStep({ state: "closed" });
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      ) : null}
      {step.state === "code" ? (
        <form
          className={styles.form}
          aria-label="Enter the code"
          onSubmit={(event) => void confirm(event)}
        >
          <label>
            <span>
              Code sent to <Address value={step.email} />
            </span>
            <input
              data-sx-feature="settings_signin_emails_code"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]*"
              maxLength={6}
              value={code}
              onChange={(event) =>
                setCode(event.target.value.replace(/[^0-9]/g, ""))
              }
              autoFocus
            />
            <small>
              It works for 10 minutes. Check spam if you don’t see it.
            </small>
          </label>
          {problem ? (
            <p className={styles.errorText} role="alert">
              {problem}
            </p>
          ) : null}
          <div className={styles.actions}>
            <button
              data-sx-feature="settings_signin_emails_add_email"
              data-sx-kind="submit"
              type="submit"
              className={styles.primary}
              disabled={busy !== null}
            >
              {busy === "confirm" ? "Checking…" : "Add email"}
            </button>
            <button
              data-sx-feature="settings_signin_emails_send_code"
              type="button"
              className={styles.secondary}
              disabled={busy !== null}
              onClick={() => void sendCode()}
            >
              {busy === "send" ? "Sending…" : "Send a new code"}
            </button>
          </div>
        </form>
      ) : null}
    </>
  );

  if (phone)
    return (
      <>
        {extras.map((row) => (
          <PhoneFold
            key={row.id ?? row.email}
            icon={Mail}
            tone="me"
            title={row.pending ? "Waiting for its code" : "Email code"}
            // Under the name: it breaks after the "@", never inside a word.
            sub={<Address value={row.email} />}
            control={
              row.removable && row.id ? (
                <button
                  data-sx-feature="settings_signin_emails_remove"
                  type="button"
                  className={local.rowRemove}
                  disabled={busy !== null}
                  data-sure={confirming === row.id || undefined}
                  aria-label={
                    busy === row.id || row.pending
                      ? undefined
                      : confirming === row.id
                        ? `Remove ${row.email}? Tap again to remove it`
                        : `Remove ${row.email}`
                  }
                  onClick={() => void remove(row)}
                >
                  {busy === row.id
                    ? "Removing…"
                    : row.pending
                      ? "Cancel"
                      : confirming === row.id
                        ? "Remove?"
                        : "Remove"}
                </button>
              ) : null
            }
          />
        ))}
        {atLimit ? (
          <PhoneFold
            icon={Mail}
            tone="me"
            title="Another email"
            sub={`${maxEmails} is the most. Remove one first.`}
            control={null}
          />
        ) : (
          <PhoneFold
            icon={Mail}
            tone="me"
            title="Add an email"
            feature="settings_signin_emails_add"
            open={step.state !== "closed" && !shut}
            onToggle={(open) => {
              setShut(!open);
              if (open && step.state === "closed") {
                setProblem(null);
                setStep({ state: "email" });
              }
            }}
          >
            {form}
          </PhoneFold>
        )}
      </>
    );

  return (
    <>
      {extras.map((row) => (
        <div
          className={styles.row}
          key={row.id ?? row.email}
          data-email={row.email}
        >
          <div className={local.lead}>
            <BrandTile icon={Mail} size={36} tone="ink" />
            <div className={styles.rowText}>
              <span className={styles.rowLabel}>{row.email}</span>
              <span className={styles.rowHint}>{hintFor(row)}</span>
            </div>
          </div>
          {row.removable && row.id ? (
            <div className={styles.rowControl}>
              <button
                data-sx-feature="settings_signin_emails_remove"
                type="button"
                className={row.pending ? styles.secondary : styles.danger}
                disabled={busy !== null}
                onClick={() => void remove(row)}
              >
                {busy === row.id
                  ? "Removing…"
                  : row.pending
                    ? "Cancel"
                    : confirming === row.id
                      ? "Remove this email?"
                      : "Remove"}
              </button>
            </div>
          ) : null}
        </div>
      ))}
      <div className={styles.row} data-add-email="">
        <div className={local.lead}>
          <BrandTile icon={Mail} size={36} />
          <div className={styles.rowText}>
            <span className={styles.rowLabel}>Add an email</span>
            <span className={styles.rowHint}>
              {atLimit
                ? `You have ${maxEmails} extra email addresses, the most allowed. Remove one to add another.`
                : "Work and personal email? Add it here and sign in with a code sent to either one."}
            </span>
          </div>
        </div>
        {atLimit || step.state !== "closed" ? null : (
          <div className={styles.rowControl}>
            <button
              data-sx-feature="settings_signin_emails_add"
              type="button"
              className={`${styles.secondary} ${local.connect}`}
              disabled={busy !== null}
              onClick={() => {
                setProblem(null);
                setStep({ state: "email" });
              }}
            >
              Add
            </button>
          </div>
        )}
      </div>
      {form}
    </>
  );
}
