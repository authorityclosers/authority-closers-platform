"use client";

/**
 * Settings → Email: your mailboxes, the messages to send again and again, and
 * the email that goes to many. Rows like every other Settings screen: each
 * says how it stands now, and opens under itself. What can't be used yet says
 * so in one line, with nothing to fill in for nothing.
 */
import { FileText, Plus, Send } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { readLeads, type LeadRow } from "../leads/leads-client";
import { notify } from "../notice-center";
import { PhoneRowsGhost } from "../settings/phone-rows";
import { SettingRow, SettingRows } from "../settings/setting-rows";
import { BrandTile } from "../ui/brand-tile";
import { useDesk } from "../ui/desk";
import { DidntLoad } from "../ui/didnt-load";
import { Button, Skeleton } from "../ui/kit";
import {
  campaignStatus,
  editorText,
  emailCall,
  EmailError,
  messageStatus,
  textBody,
  type Campaign,
  type EmailMessage,
  type EmailSettings,
  type Mailbox,
  type Template,
} from "./email-client";
import styles from "./email-settings.module.css";

const PROVIDERS = {
  microsoft: { name: "Outlook", brand: "microsoft" },
  google: { name: "Gmail", brand: "gmail" },
} as const;

const NEW = "new";

/** What a template can fill in for each lead, the most used first. */
const FILLS: readonly (readonly [variable: string, name: string])[] = [
  ["firstName", "First name"],
  ["fullName", "Full name"],
  ["lastName", "Last name"],
  ["project", "Project"],
  ["source", "Source"],
  ["campaign", "Campaign"],
  ["status", "Stage"],
  ["phone", "Phone number"],
  ["email", "Email address"],
  ["createdAt", "Date added"],
];

/** The server's list by plain names; one it added since keeps its own. */
const fillsOf = (variables: readonly string[]) => [
  ...FILLS.filter(([variable]) => variables.includes(variable)),
  ...variables
    .filter((item) => !FILLS.some(([variable]) => variable === item))
    .map((item) => [item, item] as const),
];

type Envelope = { path: string; method: string; body: unknown };
/** One thing at a time; what goes wrong is said in the corner. */
type Run = (work: () => Promise<void>) => Promise<void>;

const problem = (message: string) =>
  notify({
    id: "email-settings",
    tone: "error",
    title: "Email needs attention",
    message,
  });
const done = (title: string, message: string) =>
  notify({ id: "email-settings", tone: "success", title, message });

/** A write whose answer was lost goes again exactly as it was. */
function useHeldWrite() {
  const held = useRef<Envelope | null>(null);
  const [waiting, setWaiting] = useState(false);
  const submit = async (path: string, method: string, body: unknown) => {
    const previous = held.current;
    const envelope = previous ?? { path, method, body };
    held.current = envelope;
    setWaiting(true);
    try {
      await emailCall(envelope.path, envelope.method, envelope.body);
      held.current = null;
      setWaiting(false);
    } catch (reason) {
      if (
        !previous &&
        reason instanceof EmailError &&
        reason.status >= 400 &&
        reason.status < 500
      ) {
        held.current = null;
        setWaiting(false);
      }
      throw reason;
    }
  };
  return { waiting, submit };
}

type Loaded = {
  settings: EmailSettings;
  templates: Template[];
  campaigns: Campaign[];
};

async function readAll(signal?: AbortSignal): Promise<Loaded> {
  const read = <T,>(path: string) =>
    emailCall<T>(path, "GET", undefined, signal);
  const settings = await read<EmailSettings>("/settings");
  if (!settings.manager) return { settings, templates: [], campaigns: [] };
  const [templates, campaigns] = await Promise.all([
    read<Template[]>("/templates"),
    read<Campaign[]>("/campaigns"),
  ]);
  return { settings, templates, campaigns };
}

export function EmailSettingsPanel() {
  const desk = useDesk();
  const [page, setPage] = useState<Loaded | "loading" | "failed">("loading");
  const [busy, setBusy] = useState(false);

  const load = useCallback((signal?: AbortSignal) => {
    readAll(signal).then(
      (next) => {
        if (!signal?.aborted) setPage(next);
      },
      (reason: unknown) => {
        if (signal?.aborted) return;
        setPage("failed");
        problem(
          reason instanceof Error
            ? reason.message
            : "Email could not be loaded.",
        );
      },
    );
  }, []);
  useEffect(() => {
    const abort = new AbortController();
    load(abort.signal);
    return () => abort.abort();
  }, [load]);

  const reload = async () => setPage(await readAll());
  const run: Run = async (work) => {
    if (busy) return;
    setBusy(true);
    try {
      await work();
    } catch (reason) {
      problem(
        reason instanceof Error
          ? reason.message
          : "That did not work. Try again.",
      );
    } finally {
      setBusy(false);
    }
  };

  if (page === "failed")
    return (
      <DidntLoad
        what="Email"
        onRetry={() => {
          setPage("loading");
          load();
        }}
      />
    );
  if (page === "loading")
    return desk ? (
      <div className={styles.page} role="status" aria-label="Loading">
        <Skeleton height={106} />
        <Skeleton height={54} />
        <Skeleton height={54} />
      </div>
    ) : (
      <PhoneRowsGhost rows={[2, 1, 1]} label="Loading" />
    );

  const { settings, templates, campaigns } = page;
  const shared = { busy, run, reload };
  return (
    <div className={styles.page}>
      <SettingRows label="Your mailbox">
        {settings.providers.map(({ provider, ready }) => (
          <MailboxRow
            key={provider}
            provider={provider}
            ready={ready}
            mailbox={settings.mailboxes.find(
              (item) => item.provider === provider,
            )}
            {...shared}
          />
        ))}
      </SettingRows>
      {settings.manager ? (
        <>
          <Templates
            templates={templates}
            variables={settings.variables}
            {...shared}
          />
          <Bulk
            settings={settings}
            templates={templates.filter((item) => !item.archived)}
            campaigns={campaigns}
            {...shared}
          />
        </>
      ) : null}
    </div>
  );
}

type Shared = { busy: boolean; run: Run; reload: () => Promise<void> };

function MailboxRow({
  provider,
  ready,
  mailbox,
  busy,
  run,
  reload,
}: Shared & {
  provider: keyof typeof PROVIDERS;
  ready: boolean;
  mailbox?: Mailbox;
}) {
  const { name, brand } = PROVIDERS[provider];
  const face = <BrandTile brands={[brand]} size={30} />;
  const on = mailbox?.status === "connected";
  const held = mailbox && mailbox.status !== "disconnected" ? mailbox : null;

  const connect = (words: string, variant: "primary" | "ghost") => (
    <Button
      data-sx-feature="settings_email_main_being_set_up"
      variant={variant}
      disabled={busy}
      aria-label={`${words} ${name}`}
      onClick={() =>
        void run(async () => {
          const result = await emailCall<{ url: string }>(
            `/oauth/${provider}/start`,
            "POST",
          );
          const url = new URL(result.url);
          if (
            url.protocol !== "https:" ||
            !["login.microsoftonline.com", "accounts.google.com"].includes(
              url.hostname,
            )
          )
            throw new Error("The connection address is unavailable.");
          window.location.assign(url.href);
        })
      }
    >
      {words}
    </Button>
  );

  if (!held)
    return ready ? (
      <SettingRow
        face={face}
        title={name}
        control={connect("Connect", "primary")}
      />
    ) : (
      <SettingRow face={face} title={name} value="Being set up" />
    );
  return (
    <SettingRow
      face={face}
      title={name}
      sub={held.address}
      value={on ? "Connected" : "Connect again"}
      wants={!on}
      startsOpen={!on}
    >
      <div className={styles.actions}>
        {ready ? connect("Reconnect", on ? "ghost" : "primary") : null}
        <Button
          data-sx-feature="settings_email_main_check_replies"
          variant="ghost"
          disabled={busy || !on}
          onClick={() =>
            void run(async () => {
              const { added } = await emailCall<{ added: number }>(
                `/mailboxes/${held.id}/sync`,
                "POST",
              );
              await reload();
              done(
                "Replies checked",
                added === 1
                  ? "1 new reply is on its lead."
                  : `${added} new replies are on their leads.`,
              );
            })
          }
        >
          Check replies
        </Button>
        <Button
          data-sx-feature="settings_email_main_disconnect"
          variant="ghost"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              await emailCall(`/mailboxes/${held.id}/disconnect`, "POST");
              await reload();
              done(
                `${name} disconnected`,
                "Remove access in your email account too.",
              );
            })
          }
        >
          Disconnect
        </Button>
      </div>
      {held.synced_at ? (
        <p className={styles.words}>
          Replies checked {new Date(held.synced_at).toLocaleString("en-IN")}
        </p>
      ) : null}
    </SettingRow>
  );
}

function Templates({
  templates,
  variables,
  busy,
  run,
  reload,
}: Shared & { templates: Template[]; variables: string[] }) {
  const { waiting, submit } = useHeldWrite();
  // The row that is open, and the one that holds the form (it closes full).
  const [open, setOpen] = useState<string | null>(null);
  const [at, setAt] = useState<string | null>(null);
  const [versions, setVersions] = useState<Template[]>([]);
  const [name, setName] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const editing = templates.find((item) => item.id === at) ?? null;
  // A fill-in goes where the person was writing: the message, or the subject.
  const writing = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  const message = useRef<HTMLTextAreaElement>(null);
  const fill = (variable: string) => {
    const field = writing.current?.isConnected
      ? writing.current
      : message.current;
    if (!field) return;
    const words = field.value;
    const from = field.selectionStart ?? words.length;
    const to = field.selectionEnd ?? from;
    const added = `{{${variable}}}`;
    const next = words.slice(0, from) + added + words.slice(to);
    if (field.maxLength > 0 && next.length > field.maxLength) return;
    if (field === message.current) setBody(next);
    else setSubject(next);
    const end = from + added.length;
    requestAnimationFrame(() => {
      field.focus();
      field.setSelectionRange(end, end);
    });
  };

  const take = (template: Template | null) => {
    setName(template?.name ?? "");
    setSubject(template?.subject ?? "");
    setBody(template ? editorText(template.body) : "");
  };
  const toggle = (id: string) => {
    if (waiting) {
      problem("Confirm the previous template save before editing another.");
      return;
    }
    if (open === id) {
      setOpen(null);
      return;
    }
    // A new one half written waits as it was left.
    if (at !== id) {
      take(templates.find((item) => item.id === id) ?? null);
      setVersions([]);
      setAt(id);
    }
    setOpen(id);
  };
  const save = (archived = false) =>
    run(async () => {
      await submit(`/templates/${editing?.id ?? crypto.randomUUID()}`, "PUT", {
        command_id: crypto.randomUUID(),
        expected_version: editing?.version ?? 0,
        name,
        subject,
        body: textBody(body),
        archived,
      });
      setOpen(null);
      setAt(null);
      setVersions([]);
      take(null);
      await reload();
      done(
        archived ? "Template archived" : "Template saved",
        "Earlier versions are kept.",
      );
    });

  const form = (
    <form
      className={styles.form}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      {waiting && !busy ? (
        <p role="status" className={styles.words} data-wants="">
          The save result is unconfirmed. Save again to check the same request.
        </p>
      ) : null}
      <fieldset className={styles.fields} disabled={busy || waiting}>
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
            onFocus={(event) => {
              writing.current = event.currentTarget;
            }}
            onChange={(event) => setSubject(event.target.value)}
          />
        </label>
        <label>
          Message
          <textarea
            ref={message}
            data-sx-feature="settings_email_main_enter"
            required
            maxLength={100000}
            value={body}
            onFocus={(event) => {
              writing.current = event.currentTarget;
            }}
            onChange={(event) => setBody(event.target.value)}
          />
        </label>
      </fieldset>
      <div
        className={styles.fills}
        role="group"
        aria-label="Fill in for each lead"
      >
        {fillsOf(variables).map(([variable, label]) => (
          <button
            key={variable}
            data-sx-feature="settings_email_main_fill_in"
            type="button"
            disabled={busy || waiting}
            onClick={() => fill(variable)}
          >
            {label}
          </button>
        ))}
      </div>
      <div className={styles.actions}>
        <Button
          data-sx-feature="settings_email_main_save_template"
          data-sx-kind="submit"
          type="submit"
          variant="primary"
          disabled={busy}
        >
          {editing?.archived ? "Save and bring back" : "Save template"}
        </Button>
        {editing ? (
          <>
            {editing.archived ? null : (
              <Button
                data-sx-feature="settings_email_main_archive"
                variant="ghost"
                disabled={busy || waiting}
                onClick={() => void save(true)}
              >
                Archive
              </Button>
            )}
            <Button
              data-sx-feature="settings_email_main_earlier_versions"
              variant="ghost"
              disabled={busy}
              onClick={() =>
                void run(async () =>
                  setVersions(
                    await emailCall<Template[]>(
                      `/templates?template_id=${editing.id}`,
                    ),
                  ),
                )
              }
            >
              Earlier versions
            </Button>
          </>
        ) : null}
      </div>
      {versions.length ? (
        <fieldset className={styles.fields} disabled={busy || waiting}>
          <label>
            Take the words of
            <select
              data-sx-feature="settings_email_main_choose_a_version_then"
              defaultValue=""
              onChange={(event) => {
                const previous = versions.find(
                  (item) => item.version === Number(event.target.value),
                );
                if (previous) take(previous);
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
        </fieldset>
      ) : null}
    </form>
  );

  return (
    <SettingRows label="Templates">
      {templates.map((template) => (
        <SettingRow
          key={template.id}
          feature="settings_email_main_edit_restore"
          icon={FileText}
          tone="company"
          title={template.name}
          sub={template.subject}
          value={template.archived ? "Archived" : `v${template.version}`}
          open={open === template.id}
          onToggle={() => toggle(template.id)}
        >
          {at === template.id ? form : <span />}
        </SettingRow>
      ))}
      <SettingRow
        feature="settings_email_main_new_template"
        icon={Plus}
        tone="leads"
        title="New template"
        open={open === NEW}
        onToggle={() => toggle(NEW)}
      >
        {at === NEW ? form : <span />}
      </SettingRow>
    </SettingRows>
  );
}

function Bulk({
  settings,
  templates,
  campaigns,
  busy,
  run,
  reload,
}: Shared & {
  settings: EmailSettings;
  templates: Template[];
  campaigns: Campaign[];
}) {
  const { waiting, submit } = useHeldWrite();
  const connected = settings.mailboxes.filter(
    (item) => item.status === "connected",
  );
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<"bulk" | "welcome">("bulk");
  const [templateId, setTemplateId] = useState("");
  const [replyTo, setReplyTo] = useState(connected[0]?.address ?? "");
  const [search, setSearch] = useState("");
  const [leads, setLeads] = useState<LeadRow[]>([]);
  const [searching, setSearching] = useState(false);
  const [chosen, setChosen] = useState<Map<string, string>>(new Map());

  const send = () =>
    run(async () => {
      const template = templates.find((item) => item.id === templateId);
      if (!template && !waiting) throw new Error("Choose an email template.");
      await submit("/campaigns", "POST", {
        command_id: crypto.randomUUID(),
        name,
        kind,
        template_id: template?.id ?? "",
        template_version: template?.version ?? 0,
        reply_to: replyTo,
        lead_ids: kind === "bulk" ? [...chosen.keys()] : [],
      });
      setChosen(new Map());
      setName("");
      setOpen(false);
      await reload();
      done(
        kind === "bulk" ? "Email on its way" : "Welcome email saved",
        kind === "bulk"
          ? "Only the leads you chose get it."
          : "New leads must agree first.",
      );
    });
  const find = async () => {
    setSearching(true);
    try {
      setLeads((await readLeads({ scope: "team", search })).leads);
    } catch (reason) {
      problem(
        reason instanceof Error ? reason.message : "Leads could not be loaded.",
      );
    } finally {
      setSearching(false);
    }
  };

  const first = !settings.bulk_ready
    ? "Being set up"
    : !connected.length
      ? "Needs a mailbox"
      : !templates.length
        ? "Needs a template"
        : null;
  return (
    <SettingRows label="Many leads at once">
      {campaigns.map((campaign) => (
        <CampaignRow
          key={campaign.id}
          campaign={campaign}
          {...{ busy, run, reload }}
        />
      ))}
      {first && !waiting ? (
        <SettingRow icon={Send} tone="me" title="Bulk email" value={first} />
      ) : (
        <SettingRow
          icon={Plus}
          tone="leads"
          title="New bulk email"
          open={open}
          onToggle={setOpen}
        >
          <form
            className={styles.form}
            onSubmit={(event) => {
              event.preventDefault();
              void send();
            }}
          >
            {waiting && !busy ? (
              <p role="status" className={styles.words} data-wants="">
                The campaign result is unconfirmed. Send again to check the same
                leads and request.
              </p>
            ) : null}
            <fieldset className={styles.fields} disabled={busy || waiting}>
              <label>
                Name
                <input
                  data-sx-feature="settings_email_main_campaign_name"
                  required
                  maxLength={120}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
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
                    Leads I choose
                  </option>
                  <option value="welcome" data-sx-value="welcome">
                    Every new lead, by itself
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
                  {templates.map((item) => (
                    <option
                      key={item.id}
                      value={item.id}
                      data-sx-value="custom"
                    >
                      {item.name}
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
                  <option value="">Choose a mailbox</option>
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
                  <div className={styles.find}>
                    <label>
                      Leads
                      <input
                        data-sx-feature="settings_email_audience_search"
                        data-sx-search=""
                        type="search"
                        value={search}
                        onChange={(event) => setSearch(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key !== "Enter") return;
                          event.preventDefault();
                          void find();
                        }}
                      />
                    </label>
                    <Button
                      data-sx-feature="settings_email_main_find"
                      variant="ghost"
                      disabled={searching}
                      onClick={() => void find()}
                    >
                      {searching ? "Finding…" : "Find"}
                    </Button>
                  </div>
                  {leads.length ? (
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
                  ) : null}
                </>
              ) : null}
            </fieldset>
            <p className={styles.words}>
              {kind === "bulk"
                ? `${chosen.size} chosen. Every one must agree to receive email first.`
                : "New leads who agree get it. Leads already here and imported lists do not."}
            </p>
            <div className={styles.actions}>
              <Button
                data-sx-feature="settings_email_main_start_welcome_rule"
                data-sx-kind="submit"
                type="submit"
                variant="primary"
                disabled={busy || (kind === "bulk" && !chosen.size && !waiting)}
              >
                {kind === "bulk" ? "Send" : "Start"}
              </Button>
            </div>
          </form>
        </SettingRow>
      )}
    </SettingRows>
  );
}

function CampaignRow({
  campaign,
  busy,
  run,
  reload,
}: Shared & { campaign: Campaign }) {
  const [log, setLog] = useState<{
    messages: EmailMessage[];
    more: boolean;
  } | null>(null);
  const counts = Object.entries(campaign.counts);
  const running = campaign.status === "running";
  const read = (after = "") =>
    emailCall<{ messages: EmailMessage[]; more: boolean }>(
      `/campaigns/${campaign.id}/messages${after}`,
    );
  const change = (status: string, words: string) => (
    <Button
      data-sx-feature="settings_email_main_end_campaign"
      variant="ghost"
      disabled={busy}
      onClick={() =>
        void run(async () => {
          await emailCall(`/campaigns/${campaign.id}/status`, "POST", {
            status,
          });
          await reload();
        })
      }
    >
      {words}
    </Button>
  );
  return (
    <SettingRow
      icon={Send}
      tone="company"
      title={campaign.name}
      value={campaignStatus(campaign.status)}
    >
      <ul className={styles.lines}>
        {counts.length ? (
          counts.map(([status, count]) => (
            <li key={status}>
              {messageStatus(status)}: {count}
            </li>
          ))
        ) : (
          <li>No messages yet</li>
        )}
      </ul>
      <div className={styles.actions}>
        {["running", "paused"].includes(campaign.status) ? (
          <>
            {change(
              running ? "paused" : "running",
              running ? "Pause" : "Resume",
            )}
            {change("cancelled", "End")}
          </>
        ) : null}
        <Button
          data-sx-feature="settings_email_main_recipient_log"
          variant="ghost"
          disabled={busy}
          onClick={() => void run(async () => setLog(await read()))}
        >
          Who got it
        </Button>
      </div>
      {log ? (
        <>
          <ul className={styles.lines}>
            {log.messages.map((message) => (
              <li key={message.id}>
                {message.to}: {messageStatus(message.status)}
              </li>
            ))}
          </ul>
          {log.more ? (
            <div className={styles.actions}>
              <Button
                data-sx-feature="settings_email_main_older_recipients"
                variant="ghost"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    const last = log.messages.at(-1);
                    if (!last) return;
                    const older = await read(
                      `?before=${encodeURIComponent(last.at)}&before_id=${last.id}`,
                    );
                    setLog({
                      ...older,
                      messages: [...log.messages, ...older.messages],
                    });
                  })
                }
              >
                Older
              </Button>
            </div>
          ) : null}
        </>
      ) : null}
    </SettingRow>
  );
}
