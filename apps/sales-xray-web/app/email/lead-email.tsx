"use client";

import { ChevronDown, Mail } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  emailCall,
  EmailError,
  editorText,
  messageStatus,
  textBody,
  type EmailMessage,
  type EmailSettings,
  type History,
  type Send,
  type Template,
} from "./email-client";
import { useRoleHere } from "../leads/say/use-role-here";
import { asItIsPath } from "../leads/whatsapp-client";
import { notify } from "../notice-center";
import styles from "./email.module.css";

export function LeadEmail({ leadId }: { leadId: string }) {
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState<EmailSettings | null>(null);
  const [history, setHistory] = useState<History | null>(null);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [mailbox, setMailbox] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [error, updateError] = useState("");
  const reportError = useCallback(
    (message: string) => {
      updateError(message);
      if (message)
        notify({
          id: `lead-email-${leadId}`,
          tone: "error",
          title: "Email needs attention",
          message,
        });
    },
    [leadId],
  );
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(false);
  // The words that were held: the owner's tap counts for these, not for others.
  const [held, setHeld] = useState<string | null>(null);
  const owner = useRoleHere() === "owner";
  const words = JSON.stringify([subject, body]);
  const [evidence, setEvidence] = useState("");
  const [preview, setPreview] = useState<{
    subject: string;
    text: string;
  } | null>(null);
  const frozen = useRef<Send | null>(null);
  // The same request once more goes the way it went before.
  const past = useRef(false);
  const connected =
    settings?.mailboxes.filter(
      (item) =>
        item.status === "connected" &&
        settings.providers.some((p) => p.provider === item.provider && p.ready),
    ) ?? [];
  const path = `/leads/${encodeURIComponent(leadId)}`;

  useEffect(() => {
    if (!open) return;
    const abort = new AbortController();
    void Promise.all([
      emailCall<EmailSettings>("/settings", "GET", undefined, abort.signal),
      emailCall<History>(path, "GET", undefined, abort.signal),
      emailCall<Template[]>("/templates", "GET", undefined, abort.signal),
    ])
      .then(([next, messages, saved]) => {
        if (abort.signal.aborted) return;
        setSettings(next);
        setHistory(messages);
        setTemplates(saved.filter((t) => !t.archived));
        setMailbox(
          next.mailboxes.find((item) => item.status === "connected")?.id ?? "",
        );
        reportError("");
      })
      .catch((reason) => {
        if (!abort.signal.aborted)
          reportError(
            reason instanceof Error
              ? reason.message
              : "Email could not be loaded.",
          );
      });
    return () => abort.abort();
  }, [open, path, reportError]);

  async function refresh() {
    reportError("");
    try {
      setHistory(await emailCall<History>(path));
    } catch (reason) {
      reportError(
        reason instanceof Error ? reason.message : "Email could not be loaded.",
      );
    }
  }
  async function send(asItIs = false) {
    if (busy) return;
    const command = frozen.current ?? {
      command_id: crypto.randomUUID(),
      mailbox_id: mailbox,
      subject,
      body: textBody(body),
    };
    if (!frozen.current) past.current = asItIs;
    frozen.current = command;
    setBusy(true);
    reportError("");
    setNotice("");
    setHeld(null);
    try {
      const saved = await emailCall<EmailMessage>(
        `${path}/send${asItIsPath(past.current)}`,
        "POST",
        command,
      );
      setNotice(messageStatus(saved.status));
      frozen.current = null;
      setRetry(false);
      setBody("");
      setSubject("");
      setPreview(null);
      await refresh();
    } catch (reason) {
      if (
        !retry &&
        reason instanceof EmailError &&
        reason.status >= 400 &&
        reason.status < 500
      ) {
        frozen.current = null;
        setRetry(false);
        if (reason.held) setHeld(words);
      } else {
        setRetry(true);
      }
      reportError(
        reason instanceof Error
          ? reason.message
          : "Could not confirm that the email was queued. Retry to check the same request.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <details
      className={styles.card}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      {/* A row like the page's others (owner, live bench, 12 Dec 2026: "what
          is this exactly?"): a mail mark, what it is, what it does. */}
      <summary data-sx-feature="settings_email_lead_email_in_sales_x">
        <span className={styles.summaryMark} aria-hidden="true">
          <Mail size={18} />
        </span>
        <span className={styles.summaryWords}>
          <span>Email</span>
          <span className={styles.summaryHint}>From your own mailbox</span>
        </span>
        <ChevronDown
          size={18}
          className={styles.summaryOpen}
          aria-hidden="true"
        />
      </summary>
      {open ? (
        <div className={styles.stack}>
          {notice ? <p role="status">{notice}</p> : null}
          {!settings && !error ? <p role="status">Loading email…</p> : null}
          {settings && !connected.length ? (
            <p>
              Connect your mailbox in{" "}
              <Link
                data-sx-feature="settings_email_lead_email_settings"
                href="/settings/email"
              >
                Email settings
              </Link>
              .{" "}
              {settings.providers.some((p) => p.ready)
                ? ""
                : "Mailbox connections are being set up."}
            </p>
          ) : null}
          {settings && connected.length && history?.email ? (
            <form
              className={styles.form}
              onSubmit={(event) => {
                event.preventDefault();
                void send();
              }}
            >
              <p>
                To: <strong>{history.email}</strong>
              </p>
              <label>
                From
                <select
                  data-sx-feature="settings_email_lead_mailbox"
                  value={mailbox}
                  disabled={busy || retry}
                  onChange={(event) => setMailbox(event.target.value)}
                >
                  {connected.map((item) => (
                    <option
                      value={item.id}
                      key={item.id}
                      data-sx-value="custom"
                    >
                      {item.address}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Use a template
                <select
                  data-sx-feature="settings_email_lead_write_your_own_email"
                  defaultValue=""
                  disabled={busy || retry}
                  onChange={(event) => {
                    const chosen = templates.find(
                      (item) => item.id === event.target.value,
                    );
                    if (chosen) {
                      setSubject(chosen.subject);
                      setBody(editorText(chosen.body));
                      setPreview(null);
                    }
                  }}
                >
                  <option value="" data-sx-value="manual">
                    Write your own email
                  </option>
                  {templates.map((item) => (
                    <option
                      value={item.id}
                      key={item.id}
                      data-sx-value="custom"
                    >
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Subject
                <input
                  data-sx-feature="settings_email_lead_subject"
                  required
                  maxLength={256}
                  value={subject}
                  disabled={busy || retry}
                  onChange={(event) => {
                    setSubject(event.target.value);
                    setPreview(null);
                  }}
                />
              </label>
              <label>
                Message
                <textarea
                  data-sx-feature="settings_email_lead_enter"
                  required
                  maxLength={100000}
                  value={body}
                  disabled={busy || retry}
                  onChange={(event) => {
                    setBody(event.target.value);
                    setPreview(null);
                  }}
                />
              </label>
              <div className={styles.row}>
                <button
                  data-sx-feature="settings_email_lead_preview"
                  className={styles.button}
                  type="button"
                  disabled={busy || retry || !subject.trim() || !body.trim()}
                  onClick={() => {
                    reportError("");
                    void emailCall<{ subject: string; text: string }>(
                      `${path}/preview`,
                      "POST",
                      {
                        command_id: crypto.randomUUID(),
                        mailbox_id: mailbox,
                        subject,
                        body: textBody(body),
                      },
                    )
                      .then(setPreview)
                      .catch((reason) =>
                        reportError(
                          reason instanceof Error
                            ? reason.message
                            : "Preview unavailable.",
                        ),
                      );
                  }}
                >
                  Preview
                </button>
                <button
                  data-sx-feature="settings_email_lead_queue_email"
                  data-sx-kind="submit"
                  className={`${styles.button} ${styles.primary}`}
                  disabled={busy || !mailbox}
                  type="submit"
                >
                  {busy
                    ? "Saving…"
                    : retry
                      ? "Check this send request again"
                      : "Queue email"}
                </button>
                {owner && held === words ? (
                  <button
                    data-sx-feature="say_held_as_it_is"
                    className={styles.button}
                    type="button"
                    disabled={busy || !mailbox}
                    onClick={() => void send(true)}
                  >
                    Send as it is
                  </button>
                ) : null}
              </div>
              {preview ? (
                <div className={styles.message}>
                  <strong>{preview.subject}</strong>
                  <pre>{preview.text}</pre>
                </div>
              ) : null}
              <p className={styles.muted}>
                Queued email is checked against the current outreach limits
                before sending. Provider acceptance does not confirm delivery.
              </p>
            </form>
          ) : null}
          {history && !history.email ? (
            <p>Add an email address to this lead before composing.</p>
          ) : null}
          {history?.email ? (
            <form
              className={styles.form}
              onSubmit={(event) => {
                event.preventDefault();
                if (busy) return;
                setBusy(true);
                reportError("");
                void emailCall(`${path}/consent`, "POST", {
                  command_id: crypto.randomUUID(),
                  agreed: true,
                  evidence,
                })
                  .then(async () => {
                    setNotice("The lead’s email agreement is saved.");
                    setEvidence("");
                    await refresh();
                  })
                  .catch((reason) =>
                    reportError(
                      reason instanceof Error
                        ? reason.message
                        : "Could not save the lead’s agreement.",
                    ),
                  )
                  .finally(() => setBusy(false));
              }}
            >
              <p>
                {history.email_opt_in
                  ? "The lead agreed to receive email."
                  : "The lead must agree before getting automatic emails."}
              </p>
              <label>
                How and when did the lead agree?
                <input
                  data-sx-feature="settings_email_lead_evidence"
                  value={evidence}
                  maxLength={200}
                  required
                  onChange={(event) => setEvidence(event.target.value)}
                />
              </label>
              <button
                data-sx-feature="settings_email_lead_save_email_agreement"
                data-sx-kind="submit"
                className={styles.button}
                disabled={busy || !evidence.trim()}
                type="submit"
              >
                Save email agreement
              </button>
              <button
                data-sx-feature="settings_email_lead_record_request_to_stop"
                className={styles.button}
                disabled={busy}
                type="button"
                onClick={() => {
                  setBusy(true);
                  reportError("");
                  void emailCall(`${path}/consent`, "POST", {
                    command_id: crypto.randomUUID(),
                    agreed: false,
                    evidence: "Recorded the lead's request to stop email",
                  })
                    .then(async () => {
                      setNotice("Email stopped for this address.");
                      await refresh();
                    })
                    .catch((reason) =>
                      reportError(
                        reason instanceof Error
                          ? reason.message
                          : "Could not record the request.",
                      ),
                    )
                    .finally(() => setBusy(false));
                }}
              >
                Record request to stop email
              </button>
            </form>
          ) : null}
          {history ? (
            <>
              <div className={styles.row}>
                <h4>Email history</h4>
                <button
                  data-sx-feature="settings_email_lead_refresh_status"
                  className={styles.button}
                  type="button"
                  onClick={() => void refresh()}
                >
                  Refresh status
                </button>
              </div>
              {!history.messages.length ? (
                <p>No email yet.</p>
              ) : (
                <ul className={styles.list}>
                  {history.messages.map((message) => (
                    <li className={styles.message} key={message.id}>
                      <strong>{message.subject}</strong>
                      <p>
                        {message.direction === "inbound" ? "From" : "To"}:{" "}
                        {message.direction === "inbound"
                          ? message.from
                          : message.to}
                      </p>
                      <p role="status">{messageStatus(message.status)}</p>
                      <time dateTime={message.at}>
                        {new Date(message.at).toLocaleString("en-IN")}
                      </time>
                      <details>
                        <summary data-sx-feature="settings_email_lead_read_message">
                          Read message
                        </summary>
                        <pre>{message.text}</pre>
                      </details>
                      {message.status === "uncertain" ? (
                        <button
                          data-sx-feature="settings_email_lead_check_sent_folder"
                          className={styles.button}
                          type="button"
                          onClick={() => {
                            void emailCall(
                              `/messages/${message.id}/reconcile`,
                              "POST",
                            )
                              .then(refresh)
                              .catch((reason) =>
                                reportError(
                                  reason instanceof Error
                                    ? reason.message
                                    : "Could not check the Sent folder.",
                                ),
                              );
                          }}
                        >
                          Check Sent folder
                        </button>
                      ) : null}
                      {message.status === "queued" ? (
                        <button
                          data-sx-feature="settings_email_lead_cancel_queued_email"
                          className={styles.button}
                          type="button"
                          onClick={() => {
                            void emailCall(
                              `/messages/${message.id}/cancel`,
                              "POST",
                            )
                              .then(refresh)
                              .catch((reason) =>
                                reportError(
                                  reason instanceof Error
                                    ? reason.message
                                    : "Could not cancel.",
                                ),
                              );
                          }}
                        >
                          Cancel queued email
                        </button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
              {history.more ? (
                <button
                  data-sx-feature="settings_email_lead_older_email"
                  className={styles.button}
                  type="button"
                  onClick={() => {
                    const last = history.messages.at(-1);
                    if (last)
                      void emailCall<History>(
                        `${path}?before=${encodeURIComponent(last.at)}&before_id=${encodeURIComponent(last.id)}`,
                      )
                        .then((older) =>
                          setHistory({
                            ...older,
                            messages: [...history.messages, ...older.messages],
                          }),
                        )
                        .catch((reason) => reportError(String(reason)));
                  }}
                >
                  Older email
                </button>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}
    </details>
  );
}
