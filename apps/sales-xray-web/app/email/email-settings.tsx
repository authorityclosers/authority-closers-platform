"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { readLeads, type LeadRow } from "../leads/leads-client";
import {
  emailCall,
  messageStatus,
  campaignStatus,
  EmailError,
  editorText,
  textBody,
  type Campaign,
  type EmailSettings,
  type EmailMessage,
  type Template,
} from "./email-client";
import { notify } from "../notice-center";
import styles from "./email.module.css";

type PendingScope = "template" | "campaign";
type Envelope = { path: string; method: string; body: unknown };

export function EmailSettingsPanel() {
  const pending = useRef<Partial<Record<PendingScope, Envelope>>>({});
  const [pendingWrites, setPendingWrites] = useState<
    Partial<Record<PendingScope, boolean>>
  >({});
  async function submit(
    scope: PendingScope,
    path: string,
    method: string,
    body: unknown,
  ) {
    const previous = pending.current[scope];
    const envelope = previous ?? { path, method, body };
    pending.current[scope] = envelope;
    setPendingWrites((value) => ({ ...value, [scope]: true }));
    try {
      await emailCall(envelope.path, envelope.method, envelope.body);
      delete pending.current[scope];
      setPendingWrites((value) => ({ ...value, [scope]: false }));
    } catch (reason) {
      if (
        !previous &&
        reason instanceof EmailError &&
        reason.status >= 400 &&
        reason.status < 500
      ) {
        delete pending.current[scope];
        setPendingWrites((value) => ({ ...value, [scope]: false }));
      }
      throw reason;
    }
  }

  const [settings, setSettings] = useState<EmailSettings | null>(null);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [logs, setLogs] = useState<
    Record<string, { messages: EmailMessage[]; more: boolean }>
  >({});
  const [error, updateError] = useState("");
  const reportError = useCallback((message: string) => {
    updateError(message);
    if (message)
      notify({
        id: "email-settings",
        tone: "error",
        title: "Email needs attention",
        message,
      });
  }, []);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<Template | null>(null);
  const [versions, setVersions] = useState<Template[]>([]);
  const [name, setName] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [campaignName, setCampaignName] = useState("");
  const [kind, setKind] = useState<"bulk" | "welcome">("bulk");
  const [templateId, setTemplateId] = useState("");
  const [replyTo, setReplyTo] = useState("");
  const [search, setSearch] = useState("");
  const [leads, setLeads] = useState<LeadRow[]>([]);
  const [chosen, setChosen] = useState<Map<string, string>>(new Map());
  const [searching, setSearching] = useState(false);
  const active = templates.filter((item) => !item.archived);
  const connected =
    settings?.mailboxes.filter((item) => item.status === "connected") ?? [];

  async function reload(signal?: AbortSignal) {
    const next = await emailCall<EmailSettings>(
      "/settings",
      "GET",
      undefined,
      signal,
    );
    if (signal?.aborted) return;
    setSettings(next);
    setReplyTo(
      next.mailboxes.find((item) => item.status === "connected")?.address ?? "",
    );
    if (next.manager) {
      const [saved, jobs] = await Promise.all([
        emailCall<Template[]>("/templates", "GET", undefined, signal),
        emailCall<Campaign[]>("/campaigns", "GET", undefined, signal),
      ]);
      if (signal?.aborted) return;
      setTemplates(saved);
      setCampaigns(jobs);
    }
  }
  useEffect(() => {
    const abort = new AbortController();
    void emailCall<EmailSettings>("/settings", "GET", undefined, abort.signal)
      .then(async (next) => {
        if (abort.signal.aborted) return;
        setSettings(next);
        setReplyTo(
          next.mailboxes.find((item) => item.status === "connected")?.address ??
            "",
        );
        if (next.manager) {
          const [saved, jobs] = await Promise.all([
            emailCall<Template[]>("/templates", "GET", undefined, abort.signal),
            emailCall<Campaign[]>("/campaigns", "GET", undefined, abort.signal),
          ]);
          if (!abort.signal.aborted) {
            setTemplates(saved);
            setCampaigns(jobs);
          }
        }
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
  }, [reportError]);
  async function action(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    reportError("");
    setNotice("");
    try {
      await work();
    } catch (reason) {
      reportError(
        reason instanceof Error
          ? reason.message
          : "That did not work. Try again.",
      );
    } finally {
      setBusy(false);
    }
  }
  function edit(template: Template | null) {
    if (pending.current.template) {
      reportError("Confirm the previous template save before editing another.");
      return;
    }
    setEditing(template);
    setVersions([]);
    setName(template?.name ?? "");
    setSubject(template?.subject ?? "");
    setBody(template ? editorText(template.body) : "");
  }
  async function save(archived = false) {
    await action(async () => {
      await submit(
        "template",
        `/templates/${editing?.id ?? crypto.randomUUID()}`,
        "PUT",
        {
          command_id: crypto.randomUUID(),
          expected_version: editing?.version ?? 0,
          name,
          subject,
          body: textBody(body),
          archived,
        },
      );
      edit(null);
      await reload();
      setNotice(
        archived
          ? "Template archived. Earlier versions are kept."
          : "New template version saved.",
      );
    });
  }
  async function find() {
    setSearching(true);
    reportError("");
    try {
      const found = await readLeads({ scope: "team", search });
      setLeads(found.leads);
    } catch (reason) {
      reportError(
        reason instanceof Error ? reason.message : "Leads could not be loaded.",
      );
    } finally {
      setSearching(false);
    }
  }
  return (
    <div className={styles.stack}>
      {notice ? <p role="status">{notice}</p> : null}
      {!settings && !error ? (
        <p role="status">Loading email settings…</p>
      ) : null}
      {settings ? (
        <>
          <section className={styles.card}>
            <h3>Your mailbox</h3>
            <p>
              Connect Outlook or Gmail to send from your own address and keep
              replies with the lead.
            </p>
            <div className={styles.stack}>
              {settings.providers.map((provider) => {
                const mailbox = settings.mailboxes.find(
                  (item) => item.provider === provider.provider,
                );
                return (
                  <div key={provider.provider}>
                    <strong>
                      {provider.provider === "microsoft"
                        ? "Outlook / Microsoft 365"
                        : "Gmail"}
                    </strong>
                    <p>
                      {!provider.ready
                        ? "Being set up. Account setup must finish before you can connect."
                        : mailbox?.status === "connected"
                          ? `Connected: ${mailbox.address}`
                          : mailbox?.status === "reconnect"
                            ? "Reconnect to continue sending and checking replies."
                            : "No mailbox connected."}
                    </p>
                    <div className={styles.row}>
                      <button
                        data-sx-feature="settings_email_main_being_set_up"
                        type="button"
                        className={styles.button}
                        disabled={busy || !provider.ready}
                        onClick={() =>
                          void action(async () => {
                            const result = await emailCall<{ url: string }>(
                              `/oauth/${provider.provider}/start`,
                              "POST",
                            );
                            const url = new URL(result.url);
                            if (
                              url.protocol !== "https:" ||
                              ![
                                "login.microsoftonline.com",
                                "accounts.google.com",
                              ].includes(url.hostname)
                            )
                              throw new Error(
                                "The connection address is unavailable.",
                              );
                            window.location.assign(url.href);
                          })
                        }
                      >
                        {!provider.ready
                          ? "Being set up"
                          : mailbox?.status === "connected"
                            ? "Reconnect"
                            : "Connect"}
                      </button>
                      {mailbox && mailbox.status !== "disconnected" ? (
                        <>
                          <button
                            data-sx-feature="settings_email_main_disconnect"
                            type="button"
                            className={styles.button}
                            disabled={busy}
                            onClick={() =>
                              void action(async () => {
                                await emailCall(
                                  `/mailboxes/${mailbox.id}/disconnect`,
                                  "POST",
                                );
                                await reload();
                                setNotice(
                                  "Mailbox disconnected. Remove access in your email account too.",
                                );
                              })
                            }
                          >
                            Disconnect
                          </button>
                          <button
                            data-sx-feature="settings_email_main_check_replies"
                            type="button"
                            className={styles.button}
                            disabled={busy || mailbox.status !== "connected"}
                            onClick={() =>
                              void action(async () => {
                                const result = await emailCall<{
                                  added: number;
                                }>(`/mailboxes/${mailbox.id}/sync`, "POST");
                                await reload();
                                setNotice(
                                  `${result.added} new matched replies saved.`,
                                );
                              })
                            }
                          >
                            Check replies
                          </button>
                        </>
                      ) : null}
                    </div>
                    {mailbox?.synced_at ? (
                      <p className={styles.muted}>
                        Last checked:{" "}
                        {new Date(mailbox.synced_at).toLocaleString("en-IN")}
                      </p>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </section>
          {settings.manager ? (
            <>
              <section className={styles.card}>
                <h3>Email templates</h3>
                <p>
                  Use variables such as {"{{firstName}}"} and {"{{fullName}}"}.
                  Preview the message on a lead before sending.
                </p>
                <ul className={styles.list}>
                  {templates.map((template) => (
                    <li key={template.id} className={styles.row}>
                      <span>
                        {template.name} · version {template.version}
                        {template.archived ? " · Archived" : ""}
                      </span>
                      <button
                        data-sx-feature="settings_email_main_edit_restore"
                        className={styles.button}
                        type="button"
                        onClick={() => edit(template)}
                      >
                        Edit / restore
                      </button>
                    </li>
                  ))}
                </ul>
                <form
                  className={styles.form}
                  onSubmit={(event) => {
                    event.preventDefault();
                    void save();
                  }}
                >
                  <h4>{editing ? "Save the next version" : "New template"}</h4>
                  {pendingWrites.template && !busy ? (
                    <p role="status">
                      The save result is unconfirmed. Save template again to
                      check the same request.
                    </p>
                  ) : null}
                  <fieldset
                    className={styles.fields}
                    disabled={busy || pendingWrites.template}
                  >
                    <label>
                      Name
                      <input
                        data-sx-feature="settings_email_main_name"
                        required
                        maxLength={120}
                        value={name}
                        onChange={(event) => setName(event.target.value)}
                      />
                    </label>
                    <label>
                      Subject
                      <input
                        data-sx-feature="settings_email_main_subject"
                        required
                        maxLength={256}
                        value={subject}
                        onChange={(event) => setSubject(event.target.value)}
                      />
                    </label>
                    <label>
                      Message
                      <textarea
                        data-sx-feature="settings_email_main_enter"
                        required
                        maxLength={100000}
                        value={body}
                        onChange={(event) => setBody(event.target.value)}
                      />
                    </label>
                    <p className={styles.muted}>
                      Variables:{" "}
                      {settings.variables
                        .map((item) => `{{${item}}}`)
                        .join(", ")}
                    </p>
                  </fieldset>
                  <div className={styles.row}>
                    <button
                      data-sx-feature="settings_email_main_save_template"
                      data-sx-kind="submit"
                      type="submit"
                      disabled={busy}
                      className={`${styles.button} ${styles.primary}`}
                    >
                      Save template
                    </button>
                    {editing ? (
                      <>
                        <button
                          data-sx-feature="settings_email_main_new_template"
                          type="button"
                          className={styles.button}
                          onClick={() => edit(null)}
                        >
                          New template
                        </button>
                        <button
                          data-sx-feature="settings_email_main_archive"
                          type="button"
                          className={styles.button}
                          disabled={busy || pendingWrites.template}
                          onClick={() => void save(true)}
                        >
                          Archive
                        </button>
                        <button
                          data-sx-feature="settings_email_main_earlier_versions"
                          type="button"
                          className={styles.button}
                          disabled={busy}
                          onClick={() =>
                            void action(async () => {
                              setVersions(
                                await emailCall<Template[]>(
                                  `/templates?template_id=${editing.id}`,
                                ),
                              );
                            })
                          }
                        >
                          Earlier versions
                        </button>
                      </>
                    ) : null}
                  </div>
                  {versions.length ? (
                    <label>
                      Restore content from a version
                      <select
                        data-sx-feature="settings_email_main_choose_a_version_then"
                        defaultValue=""
                        disabled={busy || pendingWrites.template}
                        onChange={(event) => {
                          const previous = versions.find(
                            (item) =>
                              item.version === Number(event.target.value),
                          );
                          if (previous) {
                            setName(previous.name);
                            setSubject(previous.subject);
                            setBody(editorText(previous.body));
                          }
                        }}
                      >
                        <option value="">Choose a version, then save</option>
                        {versions.map((item) => (
                          <option
                            key={item.version}
                            value={item.version}
                            data-sx-value="custom"
                          >
                            Version {item.version}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : null}
                </form>
              </section>
              <section className={styles.card}>
                <h3>Bulk and welcome email</h3>
                <p>
                  {settings.bulk_ready
                    ? "Sends through your verified mail.salesxray.in identity. Replies return to your connected mailbox."
                    : "Bulk sending is being set up. Your sending domain must be verified before campaigns can run."}
                </p>
                <form
                  className={styles.form}
                  onSubmit={(event) => {
                    event.preventDefault();
                    void action(async () => {
                      const template = active.find(
                        (item) => item.id === templateId,
                      );
                      if (!template && !pending.current.campaign)
                        throw new Error("Choose an email template.");
                      await submit("campaign", "/campaigns", "POST", {
                        command_id: crypto.randomUUID(),
                        name: campaignName,
                        kind,
                        template_id: template?.id ?? "",
                        template_version: template?.version ?? 0,
                        reply_to: replyTo,
                        lead_ids: kind === "bulk" ? [...chosen.keys()] : [],
                      });
                      setChosen(new Map());
                      setCampaignName("");
                      await reload();
                      setNotice(
                        kind === "bulk"
                          ? "Campaign queued. Only the leads you chose will get this email."
                          : "Welcome email saved. New leads must agree first.",
                      );
                    });
                  }}
                >
                  {pendingWrites.campaign && !busy ? (
                    <p role="status">
                      The campaign result is unconfirmed. Submit again to check
                      the same audience and request.
                    </p>
                  ) : null}
                  <fieldset
                    className={styles.fields}
                    disabled={busy || pendingWrites.campaign}
                  >
                    <label>
                      Campaign name
                      <input
                        data-sx-feature="settings_email_main_campaign_name"
                        required
                        maxLength={120}
                        value={campaignName}
                        onChange={(event) =>
                          setCampaignName(event.target.value)
                        }
                      />
                    </label>
                    <label>
                      Send to
                      <select
                        data-sx-feature="settings_email_main_selected_leads"
                        value={kind}
                        onChange={(event) =>
                          setKind(event.target.value as "bulk" | "welcome")
                        }
                      >
                        <option value="bulk" data-sx-value="bulk">
                          Selected leads
                        </option>
                        <option value="welcome" data-sx-value="welcome">
                          New leads automatically
                        </option>
                      </select>
                    </label>
                    <label>
                      Template
                      <select
                        data-sx-feature="settings_email_main_choose_a_template"
                        required
                        value={templateId}
                        onChange={(event) => setTemplateId(event.target.value)}
                      >
                        <option value="">Choose a template</option>
                        {active.map((item) => (
                          <option
                            key={item.id}
                            value={item.id}
                            data-sx-value="custom"
                          >
                            {item.name} · version {item.version}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Replies to
                      <select
                        data-sx-feature="settings_email_main_connect_a_mailbox_first"
                        required
                        value={replyTo}
                        onChange={(event) => setReplyTo(event.target.value)}
                      >
                        <option value="">Connect a mailbox first</option>
                        {connected.map((item) => (
                          <option
                            key={item.id}
                            value={item.address ?? ""}
                            data-sx-value="custom"
                          >
                            {item.address}
                          </option>
                        ))}
                      </select>
                    </label>
                    {kind === "bulk" ? (
                      <>
                        <label>
                          Find leads
                          <input
                            data-sx-feature="settings_email_audience_search"
                            data-sx-search=""
                            value={search}
                            onChange={(event) => setSearch(event.target.value)}
                          />
                        </label>
                        <button
                          data-sx-feature="settings_email_main_find"
                          type="button"
                          className={styles.button}
                          disabled={searching}
                          onClick={() => void find()}
                        >
                          {searching ? "Finding…" : "Find leads"}
                        </button>
                        <div className={styles.audience}>
                          {leads.map((lead) => (
                            <label key={lead.lead_id}>
                              <input
                                data-sx-feature="settings_email_main_chosen"
                                type="checkbox"
                                checked={chosen.has(lead.lead_id)}
                                onChange={(event) =>
                                  setChosen((previous) => {
                                    const next = new Map(previous);
                                    if (event.target.checked)
                                      next.set(lead.lead_id, lead.name);
                                    else next.delete(lead.lead_id);
                                    return next;
                                  })
                                }
                              />
                              {lead.name}
                            </label>
                          ))}
                        </div>
                        <p>
                          {chosen.size} leads selected. Every selected lead must
                          agree to receive email first.
                        </p>
                      </>
                    ) : (
                      <p>
                        New leads who agree will get this welcome email. Leads
                        already here and imported lists will not get it.
                      </p>
                    )}
                  </fieldset>
                  <button
                    data-sx-feature="settings_email_main_start_welcome_rule"
                    data-sx-kind="submit"
                    className={`${styles.button} ${styles.primary}`}
                    type="submit"
                    disabled={
                      busy ||
                      !settings.bulk_ready ||
                      !connected.length ||
                      !active.length ||
                      (kind === "bulk" && !chosen.size)
                    }
                  >
                    {kind === "bulk" ? "Queue campaign" : "Start welcome rule"}
                  </button>
                </form>
                <ul className={styles.list}>
                  {campaigns.map((campaign) => (
                    <li key={campaign.id} className={styles.message}>
                      <strong>{campaign.name}</strong>
                      <button
                        data-sx-feature="settings_email_main_recipient_log"
                        className={styles.button}
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void action(async () => {
                            const result = await emailCall<{
                              messages: EmailMessage[];
                              more: boolean;
                            }>(`/campaigns/${campaign.id}/messages`);
                            setLogs((previous) => ({
                              ...previous,
                              [campaign.id]: result,
                            }));
                          })
                        }
                      >
                        Recipient log
                      </button>
                      {logs[campaign.id] ? (
                        <>
                          <ul>
                            {logs[campaign.id].messages.map((message) => (
                              <li key={message.id}>
                                {message.to}: {messageStatus(message.status)}
                              </li>
                            ))}
                          </ul>
                          {logs[campaign.id].more ? (
                            <button
                              data-sx-feature="settings_email_main_older_recipients"
                              className={styles.button}
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                void action(async () => {
                                  const last =
                                    logs[campaign.id].messages.at(-1);
                                  if (!last) return;
                                  const older = await emailCall<{
                                    messages: EmailMessage[];
                                    more: boolean;
                                  }>(
                                    `/campaigns/${campaign.id}/messages?before=${encodeURIComponent(last.at)}&before_id=${last.id}`,
                                  );
                                  setLogs((previous) => ({
                                    ...previous,
                                    [campaign.id]: {
                                      ...older,
                                      messages: [
                                        ...previous[campaign.id].messages,
                                        ...older.messages,
                                      ],
                                    },
                                  }));
                                })
                              }
                            >
                              Older recipients
                            </button>
                          ) : null}
                        </>
                      ) : null}

                      <p>
                        {campaignStatus(campaign.status)} ·{" "}
                        {Object.entries(campaign.counts)
                          .map(
                            ([status, count]) =>
                              `${messageStatus(status)}: ${count}`,
                          )
                          .join(" · ") || "No messages yet"}
                      </p>
                      {["running", "paused"].includes(campaign.status) ? (
                        <div className={styles.row}>
                          {[
                            campaign.status === "running"
                              ? "paused"
                              : "running",
                            "cancelled",
                          ].map((status) => (
                            <button
                              data-sx-feature="settings_email_main_end_campaign"
                              className={styles.button}
                              disabled={busy}
                              type="button"
                              key={status}
                              onClick={() =>
                                void action(async () => {
                                  await emailCall(
                                    `/campaigns/${campaign.id}/status`,
                                    "POST",
                                    { status },
                                  );
                                  await reload();
                                })
                              }
                            >
                              {status === "running"
                                ? "Resume"
                                : status === "paused"
                                  ? "Pause"
                                  : "End campaign"}
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </section>
            </>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
