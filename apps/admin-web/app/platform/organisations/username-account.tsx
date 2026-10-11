"use client";

/**
 * Username accounts (AUT-1694 API, AUT-1798 panel): create an organisation
 * member by username, or issue a new temporary password for one who hasn't
 * finished their first sign-in, and copy the password exactly once.
 *
 * The password lives only in this component's state while the panel is open;
 * closing it clears it. It is never written to storage, logs or analytics, and
 * a replayed request never shows it again (the API returns null).
 */
import { Copy, KeyRound, UserPlus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { command, newKey } from "../../lib/client-api";
import { Button, Field, kitStyles } from "../../ui/kit";
import styles from "./organisations.module.css";

export const USERNAME_PATTERN = /^[a-z0-9](?:[a-z0-9._-]{1,58}[a-z0-9])$/;

export type IssuedAccount = {
  person_id: string;
  username: string;
  email: string | null;
  display_name: string;
  expires_at: string | null;
  temporary_password: string | null;
  replayed: boolean;
};

/** Shows a just-issued temporary password once; closing clears it from memory. */
export function OneTimePassword({
  account,
  onClose,
}: {
  account: IssuedAccount;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const [secret, setSecret] = useState(account.temporary_password);
  const close = () => {
    setSecret(null);
    onClose();
  };
  useEffect(() => () => setSecret(null), []);
  return (
    <section
      className={styles.once}
      role="dialog"
      aria-label={`Temporary password for ${account.username}`}
    >
      <span className={styles.onceHead}>
        <KeyRound size={16} aria-hidden="true" />
        <strong>{account.display_name}</strong>
        <span className={kitStyles.muted}>@{account.username}</span>
      </span>
      {secret ? (
        <>
          <p className={styles.onceWarn}>
            Shown once. Copy it now and send it to {account.display_name}{" "}
            privately; it can&rsquo;t be shown again. They must choose their own
            password at first sign-in
            {account.expires_at
              ? `, before ${new Date(account.expires_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}`
              : ""}
            .
          </p>
          <span className={styles.onceSecret}>
            <code data-private="">{secret}</code>
            <Button
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(secret);
                  setCopied(true);
                } catch {
                  setCopied(false);
                }
              }}
            >
              <Copy size={14} aria-hidden="true" />
              {copied ? "Copied" : "Copy"}
            </Button>
          </span>
        </>
      ) : (
        <p className={styles.onceWarn}>
          {account.replayed
            ? "This account was already created by the same request; its password was shown then and can't be shown again. Issue a new temporary password if it was lost."
            : "No password is shown for this account."}
        </p>
      )}
      <Button variant="primary" onClick={close}>
        <X size={14} aria-hidden="true" />
        {secret ? "I've sent it, close" : "Close"}
      </Button>
    </section>
  );
}

export function CreateUsernameAccount({
  tenantId,
  onIssued,
  onCancel,
}: {
  tenantId: string;
  onIssued: (account: IssuedAccount) => void;
  onCancel: () => void;
}) {
  const key = useRef(newKey());
  const [username, setUsername] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const clean = username.trim().toLowerCase();
  const valid =
    USERNAME_PATTERN.test(clean) &&
    name.trim().length > 0 &&
    reason.trim().length >= 3 &&
    (!email.trim() || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()));
  return (
    <form
      className={styles.confirmation}
      onSubmit={async (event) => {
        event.preventDefault();
        if (!valid || saving) return;
        setSaving(true);
        setError("");
        const result = await command<IssuedAccount>(
          `/v1/platform/organisations/${tenantId}/accounts`,
          {
            username: clean,
            display_name: name.trim(),
            ...(email.trim() ? { email: email.trim() } : {}),
            reason: reason.trim(),
          },
          key.current,
        );
        setSaving(false);
        if (!result.ok) {
          setError(result.message);
          return;
        }
        key.current = newKey();
        onIssued(result.data);
      }}
    >
      <fieldset disabled={saving}>
        <legend className={kitStyles.panelTitle}>
          <UserPlus size={15} aria-hidden="true" /> Add a username account
        </legend>
        <Field
          label="Username"
          hint="3-60 lowercase letters or digits; dots, hyphens or underscores inside"
          error={
            username && !USERNAME_PATTERN.test(clean)
              ? "Use 3-60 lowercase letters or digits."
              : undefined
          }
        >
          <input
            value={username}
            autoComplete="off"
            onChange={(event) => setUsername(event.target.value)}
            maxLength={60}
          />
        </Field>
        <Field label="Name">
          <input
            value={name}
            autoComplete="off"
            onChange={(event) => setName(event.target.value)}
            maxLength={200}
          />
        </Field>
        <Field
          label="Email (optional)"
          hint="Stays unverified until they confirm it"
        >
          <input
            type="email"
            value={email}
            autoComplete="off"
            onChange={(event) => setEmail(event.target.value)}
            maxLength={320}
          />
        </Field>
        <Field
          label="Reason"
          hint="Recorded with the change, e.g. the request id"
        >
          <input
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            maxLength={200}
          />
        </Field>
        {error ? (
          <p role="alert" className={kitStyles.fieldError}>
            {error}
          </p>
        ) : null}
        <span className={styles.formActions}>
          <Button type="submit" variant="primary" disabled={!valid || saving}>
            {saving ? "Creating…" : "Create account"}
          </Button>
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        </span>
      </fieldset>
    </form>
  );
}

export function ReissuePassword({
  tenantId,
  personId,
  name,
  onIssued,
  onCancel,
}: {
  tenantId: string;
  personId: string;
  name: string;
  onIssued: (account: IssuedAccount) => void;
  onCancel: () => void;
}) {
  const key = useRef(newKey());
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  return (
    <form
      className={styles.confirmation}
      onSubmit={async (event) => {
        event.preventDefault();
        if (reason.trim().length < 3 || saving) return;
        setSaving(true);
        setError("");
        const result = await command<IssuedAccount>(
          `/v1/platform/organisations/${tenantId}/accounts/${personId}/temporary-password`,
          { reason: reason.trim() },
          key.current,
        );
        setSaving(false);
        if (!result.ok) {
          setError(result.message);
          return;
        }
        key.current = newKey();
        onIssued(result.data);
      }}
    >
      <fieldset disabled={saving}>
        <legend className={kitStyles.panelTitle}>
          New temporary password for {name}
        </legend>
        <p className={kitStyles.muted}>
          Only for a username account that hasn&rsquo;t finished its first
          sign-in. Their older sessions end; the old temporary password stops
          working.
        </p>
        <Field label="Reason">
          <input
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            maxLength={200}
          />
        </Field>
        {error ? (
          <p role="alert" className={kitStyles.fieldError}>
            {error}
          </p>
        ) : null}
        <span className={styles.formActions}>
          <Button
            type="submit"
            variant="primary"
            disabled={reason.trim().length < 3 || saving}
          >
            {saving ? "Issuing…" : "Issue new password"}
          </Button>
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        </span>
      </fieldset>
    </form>
  );
}
