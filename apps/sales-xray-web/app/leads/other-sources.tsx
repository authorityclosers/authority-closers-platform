"use client";

/**
 * The sources that need no sign-in, each with its own card on Leads → Sources and its own
 * state: a Google Sheet (its new rows come in by themselves), the owner's own app or CRM
 * (one address and one key) and a Google Ads lead form set up by hand.
 */

import { Check, Copy, Plus, Webhook } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

import { Badge, Button, Field } from "../ui/kit";
import {
  AppCard,
  AppCardSkeleton,
  AppLogo,
  cardStyles,
  StatusPill,
} from "./app-card";
import {
  addSource,
  ago,
  LeadsError,
  readSources,
  rotateSource,
  setSourceActive,
  syncSource,
  type SourceView,
} from "./leads-client";
import styles from "./leads.module.css";

const isGoogleAds = (source: SourceView) =>
  source.kind === "webhook" && source.label.startsWith("Google Ads");

const failure = (reason: unknown) =>
  reason instanceof LeadsError ? reason.message : "That didn't work.";

export type OtherSources = ReturnType<typeof useOtherSources>;

/** Every source of these kinds, read once for the three cards. */
export function useOtherSources(onChanged: () => void) {
  const [sources, setSources] = useState<SourceView[] | null>(null);
  const [failed, setFailed] = useState(false);
  // A key is answered once: kept here until the page is left.
  const [fresh, setFresh] = useState<Record<string, SourceView>>({});
  const load = useCallback(
    () =>
      readSources()
        .then((data) => {
          setFailed(false);
          setSources(data.sources.filter((source) => source.kind !== "meta"));
        })
        .catch(() => setFailed(true)),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);
  const keep = (next: SourceView) =>
    setFresh((now) => ({ ...now, [next.source_id]: next }));
  const all = (sources ?? []).map((source) => ({
    ...(fresh[source.source_id] ?? source),
    received: source.received,
    last_received_at: source.last_received_at,
    problem: source.problem,
  }));
  return {
    loading: sources === null && !failed,
    failed: failed && sources === null,
    load,
    sheets: all.filter((source) => source.kind === "sheet"),
    google: all.filter(isGoogleAds),
    apps: all.filter(
      (source) => source.kind === "webhook" && !isGoogleAds(source),
    ),
    changed: async (next: SourceView | null) => {
      if (next) keep(next);
      await load();
      onChanged();
    },
    add: async (source: Parameters<typeof addSource>[0]) => {
      keep(await addSource(source));
      await load();
      onChanged();
    },
  };
}

function CopyLine({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <span className={styles.copy}>
      <code>{value}</code>
      <Button
        data-sx-feature="lead_sources_copy_value"
        variant="icon"
        aria-label={`Copy ${label}`}
        onClick={() =>
          navigator.clipboard
            .writeText(value)
            .then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            })
            .catch(() => undefined)
        }
      >
        <Copy size={14} aria-hidden="true" />
      </Button>
      {copied ? <small role="status">Copied</small> : null}
    </span>
  );
}

/** Everything a developer or an AI agent needs to send leads here, in one copy. */
export function appMessage(address: string, token: string): string {
  return [
    "Send every new lead to our CRM, Sales XRay, as soon as it is made.",
    "",
    `POST ${address}`,
    `x-lead-desk-key: ${token}`,
    "Content-Type: application/json",
    "",
    '{"name": "Asha Example", "phone": "+91 90000 00000", "email": "asha@example.com", "city": "Pune", "interest": "Demo"}',
    "",
    "Name, phone or email: at least one. Any other field is kept with the lead.",
    "Send it from the server, never from a web page: the key is secret.",
    "202 means it was received. 422 says what is missing. On 429 or 5xx, try again after a minute.",
  ].join("\n");
}

function CopyForDeveloper({
  address,
  token,
}: {
  address: string;
  token: string;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      data-sx-feature="lead_sources_copy_for_developer"
      variant="primary"
      onClick={() =>
        navigator.clipboard
          .writeText(appMessage(address, token))
          .then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1800);
          })
          .catch(() => undefined)
      }
    >
      {copied ? (
        <Check size={14} aria-hidden="true" />
      ) : (
        <Copy size={14} aria-hidden="true" />
      )}
      {copied ? "Copied" : "Copy for my developer or AI"}
    </Button>
  );
}

function OtherSource({
  source,
  onChanged,
}: {
  source: SourceView;
  onChanged: (next: SourceView | null, note?: string) => void;
}) {
  const [details, setDetails] = useState(!!source.token);
  const [busy, setBusy] = useState(false);
  const act = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } catch (reason) {
      onChanged(
        null,
        reason instanceof LeadsError ? reason.message : "That didn't work.",
      );
    } finally {
      setBusy(false);
    }
  };
  const address = source.endpoint
    ? isGoogleAds(source)
      ? `${source.endpoint}/google-ads`
      : source.endpoint
    : null;
  return (
    <li className={styles.otherItem}>
      <div className={styles.otherHead}>
        <span>
          <strong>{source.label}</strong>
          {source.received
            ? ` · ${source.received.toLocaleString("en-IN")} ${source.received === 1 ? "lead" : "leads"}`
            : null}{" "}
          {source.active ? null : <Badge>Off</Badge>}
        </span>
        <span className={styles.sourceActions}>
          {source.kind === "sheet" && source.active ? (
            <Button
              data-sx-feature="lead_sources_sheet_check"
              disabled={busy}
              onClick={() =>
                act(async () => {
                  const result = await syncSource(source.source_id);
                  onChanged(
                    null,
                    result.created
                      ? `${result.created} new ${result.created === 1 ? "lead" : "leads"} from the sheet.`
                      : "No new rows in the sheet.",
                  );
                })
              }
            >
              {busy ? "Checking…" : "Check now"}
            </Button>
          ) : null}
          {address ? (
            <Button
              data-sx-feature="lead_sources_setup_details"
              variant="ghost"
              onClick={() => setDetails((value) => !value)}
            >
              {details ? "Hide details" : "Setup details"}
            </Button>
          ) : null}
          <Button
            data-sx-feature="lead_sources_switch"
            variant="ghost"
            disabled={busy}
            onClick={() =>
              act(async () =>
                onChanged(
                  await setSourceActive(source.source_id, !source.active),
                ),
              )
            }
          >
            {source.active ? "Switch off" : "Turn on"}
          </Button>
        </span>
      </div>
      {source.active && source.problem ? (
        <p className={styles.error} role="status">
          {source.problem}
        </p>
      ) : null}
      {details && address ? (
        <div className={styles.otherDetails}>
          {source.token && !isGoogleAds(source) ? (
            <CopyForDeveloper address={address} token={source.token} />
          ) : null}
          <CopyLine value={address} label="address" />
          {source.token ? (
            <span className={styles.secretOnce}>
              Key, shown once: <CopyLine value={source.token} label="key" />
            </span>
          ) : (
            <Button
              data-sx-feature="lead_sources_new_key"
              disabled={busy}
              onClick={() =>
                act(async () => onChanged(await rotateSource(source.source_id)))
              }
            >
              Make a new key
            </Button>
          )}
          <p className={styles.hint}>
            {isGoogleAds(source)
              ? "In Google Ads: lead form → Export leads → Webhook. Paste the address and key, then Send test data."
              : source.token
                ? "Each lead sent to this address with this key lands here."
                : "Lost the key? A new one stops the old one at once."}
          </p>
        </div>
      ) : null}
    </li>
  );
}

function SourceList({
  sources,
  others,
  label,
  onNote,
}: {
  sources: SourceView[];
  others: OtherSources;
  label: string;
  onNote: (note: string | null) => void;
}) {
  if (!sources.length) return null;
  return (
    <ul className={styles.otherList} aria-label={label}>
      {sources.map((source) => (
        <OtherSource
          // A new key opens its details again.
          key={`${source.source_id}:${source.token ?? ""}`}
          source={source}
          onChanged={(next, message) => {
            onNote(message ?? null);
            void others.changed(next);
          }}
        />
      ))}
    </ul>
  );
}

const Note = ({ children }: { children: string | null }) =>
  children ? (
    <p className={styles.hint} role="status">
      {children}
    </p>
  ) : null;

function Retry({ others }: { others: OtherSources }) {
  return (
    <Button
      data-sx-feature="lead_sources_retry"
      variant="ghost"
      onClick={() => void others.load()}
    >
      Try again
    </Button>
  );
}

/** When the newest of these leads came, or nothing. */
const newest = (sources: SourceView[]) =>
  sources
    .map((source) => source.last_received_at)
    .filter((at): at is string => !!at)
    .sort()
    .at(-1);

export function SheetCard({ others }: { others: OtherSources }) {
  const [adding, setAdding] = useState(false);
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const logo = <AppLogo brands={["googlesheets"]} />;
  if (others.loading)
    return <AppCardSkeleton title="Google Sheet" logo={logo} />;
  const on = others.sheets.filter((source) => source.active);
  const connect = async () => {
    setBusy(true);
    setNote(null);
    try {
      await others.add({
        kind: "sheet",
        label: "Google Sheet",
        sheet_url: url.trim(),
      });
      setAdding(false);
      setUrl("");
    } catch (reason) {
      setNote(failure(reason));
    } finally {
      setBusy(false);
    }
  };
  return (
    <AppCard
      logo={logo}
      title="Google Sheet"
      summary="New rows become leads by themselves, every 10 minutes."
      status={
        others.failed ? (
          <StatusPill tone="warn">Didn&apos;t load</StatusPill>
        ) : on.some((source) => source.problem) ? (
          <StatusPill tone="warn">Can&apos;t be read</StatusPill>
        ) : on.length ? (
          <StatusPill tone="good">
            {on.length === 1 ? "Connected" : `${on.length} sheets connected`}
          </StatusPill>
        ) : others.sheets.length ? (
          <StatusPill tone="warn">Switched off</StatusPill>
        ) : (
          <StatusPill>Not connected</StatusPill>
        )
      }
      action={
        others.failed ? (
          <Retry others={others} />
        ) : adding ? null : (
          <Button
            data-sx-feature="lead_sources_sheet_connect"
            variant={others.sheets.length ? "secondary" : "primary"}
            onClick={() => setAdding(true)}
          >
            {others.sheets.length ? (
              <>
                <Plus size={14} aria-hidden="true" />
                Add a sheet
              </>
            ) : (
              "Connect"
            )}
          </Button>
        )
      }
    >
      {adding ? (
        <form
          className={styles.form}
          onSubmit={(event) => {
            event.preventDefault();
            void connect();
          }}
        >
          <Field
            label="Google Sheet link"
            hint='In the sheet: Share → "Anyone with the link" → Viewer.'
          >
            <input
              data-sx-feature="lead_sources_sheet_link"
              value={url}
              maxLength={500}
              inputMode="url"
              autoFocus
              placeholder="https://docs.google.com/spreadsheets/d/…"
              onChange={(event) => setUrl(event.target.value)}
            />
          </Field>
          <div className={styles.row}>
            <Button
              data-sx-feature="lead_sources_sheet_cancel"
              onClick={() => {
                setAdding(false);
                setNote(null);
              }}
            >
              Cancel
            </Button>
            <Button
              data-sx-feature="lead_sources_sheet_save"
              type="submit"
              variant="primary"
              disabled={busy || !url.trim()}
            >
              {busy ? "Connecting…" : "Connect sheet"}
            </Button>
          </div>
        </form>
      ) : null}
      <SourceList
        sources={others.sheets}
        others={others}
        label="Google Sheets"
        onNote={setNote}
      />
      <Note>{note}</Note>
    </AppCard>
  );
}

export function AppSourceCard({ others }: { others: OtherSources }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const logo = <AppLogo icon={Webhook} />;
  if (others.loading)
    return <AppCardSkeleton title="Your own app or CRM" logo={logo} />;
  const on = others.apps.filter((source) => source.active);
  const last = newest(on);
  const connect = async () => {
    setBusy(true);
    setNote(null);
    try {
      await others.add({ kind: "webhook", label: "Own app" });
    } catch (reason) {
      setNote(failure(reason));
    } finally {
      setBusy(false);
    }
  };
  return (
    <AppCard
      logo={logo}
      title="Your own app or CRM"
      summary="One address and one key. Anything that can send a lead can use it, Zapier, Make and Pabbly too."
      status={
        others.failed ? (
          <StatusPill tone="warn">Didn&apos;t load</StatusPill>
        ) : last ? (
          <StatusPill tone="good">Connected, last lead {ago(last)}</StatusPill>
        ) : on.length ? (
          <StatusPill tone="accent">Waiting for the first lead</StatusPill>
        ) : others.apps.length ? (
          <StatusPill tone="warn">Switched off</StatusPill>
        ) : (
          <StatusPill>Not connected</StatusPill>
        )
      }
      action={
        others.failed ? (
          <Retry others={others} />
        ) : (
          <Button
            data-sx-feature="lead_sources_app_connect"
            variant={others.apps.length ? "secondary" : "primary"}
            disabled={busy}
            onClick={() => void connect()}
          >
            {others.apps.length ? (
              <>
                <Plus size={14} aria-hidden="true" />
                {busy ? "Connecting…" : "Add another"}
              </>
            ) : busy ? (
              "Connecting…"
            ) : (
              "Connect"
            )}
          </Button>
        )
      }
    >
      <SourceList
        sources={others.apps}
        others={others}
        label="Your apps"
        onNote={setNote}
      />
      <Note>{note}</Note>
      <p className={styles.hint}>
        <Link
          data-sx-feature="lead_sources_app_developers"
          href="/settings/developers"
        >
          Send leads and calls to your CRM, or use our API
        </Link>
      </p>
    </AppCard>
  );
}

/** A Google Ads lead form without Google's sign-in: an address and a key to paste there. */
export function GoogleByHand({
  others,
  only,
}: {
  others: OtherSources;
  /** Signing in with Google isn't there yet: this is the way. */
  only: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  if (others.loading || others.failed) return null;
  if (!only && !others.google.length) return null;
  const add = async () => {
    setBusy(true);
    setNote(null);
    try {
      await others.add({ kind: "webhook", label: "Google Ads lead form" });
    } catch (reason) {
      setNote(failure(reason));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <SourceList
        sources={others.google}
        others={others}
        label="Google Ads lead forms"
        onNote={setNote}
      />
      {others.google.length ? null : (
        <button
          type="button"
          data-sx-feature="lead_sources_google_by_hand"
          className={cardStyles.primary}
          disabled={busy}
          onClick={() => void add()}
        >
          {busy ? "Creating…" : "Get the two values"}
        </button>
      )}
      <Note>{note}</Note>
    </>
  );
}
