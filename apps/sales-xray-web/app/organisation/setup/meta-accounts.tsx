"use client";

/**
 * Leads setup → Sources → Facebook & Instagram, by Facebook account (owner, 2 Nov
 * 2026: he couldn't tell which account connected which Pages or which Pages bring
 * leads, and couldn't remove a wrong account or old Pages). One line says what is
 * connected and working; each account says who and since when, with Disconnect;
 * the Pages that bring leads come first and the rest fold away; a Page's forms
 * are picked in one searchable list (search, Select all, Deselect all, only
 * active, a count; owner, 9 Dec 2026, for workspaces with hundreds of forms)
 * and saved once. Older leads come in only when asked:
 * 7, 30 or 90 days, counted first, and they wait on Cold as older enquiries.
 */

import {
  Ban,
  CopyPlus,
  History,
  ListChecks,
  Plus,
  Trash2,
  Unplug,
  UserRoundPlus,
} from "lucide-react";
import { Fragment, useEffect, useRef, useState, type MouseEvent } from "react";

import { sellersOf } from "../../leads/bulk-upload";
import { FormChecklist } from "../../leads/form-checklist";
import { ago, readTeam, type RepView } from "../../leads/leads-client";
import { displayName } from "../../display-name";
import type { MetaBackfill, MetaPage } from "../../leads/sources-view";
import { notify } from "../../notice-center";
import {
  PhoneAction,
  PhoneFold,
  PhoneLink,
  PhoneRows,
} from "../../settings/phone-rows";
import { BrandTile } from "../../ui/brand-tile";
import { useDesk } from "../../ui/desk";
import { Sheet } from "../../ui/sheet";
import { metaRequest } from "./meta-client";
import styles from "./setup.module.css";

const plural = (value: number, word: string) =>
  `${value} ${word}${value === 1 ? "" : "s"}`;
const day = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
  });
const LAST_FORM =
  "A Page needs at least one form; Remove Page turns it off instead";
/** Meta lists at most this many forms a Page (the server keeps that many picked). */
const MAX_PICKED = 500;
const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>) =>
  a.size === b.size && [...a].every((id) => b.has(id));
const failed = (error: unknown) =>
  error instanceof Error ? error.message : "Try again.";

export type AccountGroup = {
  id: string;
  name: string;
  connectedAt: string | null;
  /** Pages bringing leads, then the account's other Pages, then removed ones. */
  on: MetaPage[];
  other: MetaPage[];
  removed: MetaPage[];
};

/** The Pages under the Facebook account that shared each; accounts bringing
 *  leads first. */
export function byAccount(pages: MetaPage[]): AccountGroup[] {
  const groups = new Map<string, AccountGroup>();
  for (const page of pages) {
    const id = page.account?.id ?? "none";
    const group = groups.get(id) ?? {
      id,
      name: page.account?.name ?? "Facebook account",
      connectedAt: page.account?.connectedAt ?? null,
      on: [],
      other: [],
      removed: [],
    };
    if (page.removed) group.removed.push(page);
    else if (page.active) group.on.push(page);
    else group.other.push(page);
    groups.set(id, group);
  }
  return [...groups.values()].sort(
    (a, b) => b.on.length - a.on.length || a.name.localeCompare(b.name),
  );
}

/** What is connected and working, in one sentence. */
export function topLine(pages: MetaPage[], now: Date = new Date()): string {
  const accounts = byAccount(pages);
  const on = accounts.flatMap((group) => group.on);
  const last = on
    .map((page) => page.lastReceivedAt)
    .filter((value): value is string => !!value)
    .sort()
    .at(-1);
  return [
    plural(accounts.length, "Facebook account"),
    on.length
      ? `${plural(on.length, "Page")} bringing leads`
      : "No Page bringing leads yet",
    last ? `last lead ${ago(last, now)}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Only Meta's testing tool has sent leads so far (the owner's "Test leads only"). */
export function testOnly(pages: MetaPage[]): boolean {
  const on = pages.filter((page) => page.active && !page.removed);
  return on.length > 0 && !on.some((page) => page.realLeads);
}

const formsOn = (page: MetaPage) =>
  page.forms === "all" || !page.forms
    ? "All forms"
    : plural(page.forms.length, "form");

/** A Page's line: on or off, its forms, its last lead and how many. */
export function pageLine(page: MetaPage, now: Date = new Date()): string {
  if (!page.active)
    return ["Off", plural((page.formsOnPage ?? []).length, "form")].join(" · ");
  return ["On", formsOn(page), leadsLine(page, now)].join(" · ");
}

/** What a Page has brought: "131 leads · last lead 2 h ago", or that it waits. */
export function leadsLine(page: MetaPage, now: Date = new Date()): string {
  return (
    [
      page.lastReceivedAt ? `last lead ${ago(page.lastReceivedAt, now)}` : null,
      page.received ? plural(page.received, "lead") : null,
    ]
      .filter(Boolean)
      .join(" · ") || "no lead yet"
  );
}

/** Where a run of older leads got to. With none new, it says how many were
 *  already here, never "0 brought in · on Cold" (orchestrator, 2 Nov 2026). */
export function runLine(run: MetaBackfill): string {
  if (run.state === "running")
    return `Bringing in older leads… ${run.created} so far`;
  if (run.state === "blocked") return "Older leads stopped: see above";
  if (run.created)
    return `${plural(run.created, "older lead")} brought in · on Cold`;
  const here = (run.linked ?? 0) + (run.repeat ?? 0) + (run.known ?? 0);
  return here
    ? `${plural(here, "older lead")} already here`
    : "No older leads in those days";
}

/** What disconnecting an account stops, said before it does. */
export function stopWords(group: AccountGroup): string {
  const pages = group.on.length + group.other.length + group.removed.length;
  const forms = group.on.reduce(
    (sum, page) => sum + (page.formsCovered ?? []).length,
    0,
  );
  const one = pages === 1 && !forms;
  return `${plural(pages, "Page")}${forms ? ` and ${plural(forms, "form")}` : ""} ${
    one ? "stops" : "stop"
  } bringing leads. Leads already here stay.`;
}

/** Meta's sign-in, started in place (the Sales Xray app hands it to the phone's browser). */
type Connect = (event: MouseEvent<HTMLAnchorElement>) => void;

export function MetaAccounts({
  pages,
  onChanged,
  onAdd,
  onAnother,
}: {
  pages: MetaPage[];
  onChanged: () => void;
  /** Add Pages: Meta's dialog for the account signed in now. */
  onAdd: Connect;
  /** Another Facebook account: Meta asks who signs in. */
  onAnother: Connect;
}) {
  const groups = byAccount(pages);
  // The sellers, for each Page's "Who gets these leads?" (owner, 2 Nov 2026).
  const [sellers, setSellers] = useState<RepView[]>([]);
  const any = pages.length > 0;
  useEffect(() => {
    if (!any) return;
    const controller = new AbortController();
    readTeam(controller.signal).then(
      (team) => setSellers(sellersOf(team.reps)),
      () => undefined,
    );
    return () => controller.abort();
  }, [any]);
  const desk = useDesk();
  if (!desk)
    return groups.length ? (
      <PhoneAccounts
        groups={groups}
        sellers={sellers}
        onChanged={onChanged}
        onAdd={onAdd}
        onAnother={onAnother}
      />
    ) : null;
  return (
    <>
      {groups.map((group) => (
        <AccountCard
          key={group.id}
          group={group}
          sellers={sellers}
          onChanged={onChanged}
          onAdd={onAdd}
        />
      ))}
      {groups.length ? (
        <a
          data-sx-feature="org_setup_meta_accounts_connect_another_facebook"
          className={styles.quietRow}
          href="/v1/lead-desk/meta/connect-another"
          onClick={onAnother}
        >
          <Plus size={18} aria-hidden="true" />
          Connect another Facebook account
        </a>
      ) : null}
      {groups.length ? <DisconnectFacebook onChanged={onChanged} /> : null}
    </>
  );
}

/**
 * The same on a phone, as the rows every Settings screen is made of: a Page is
 * one card (its forms, who gets its leads, older leads, remove), each row
 * opening under itself; the accounts' own rows come last, once.
 */
function PhoneAccounts({
  groups,
  sellers,
  onChanged,
  onAdd,
  onAnother,
}: {
  groups: AccountGroup[];
  sellers: RepView[];
  onChanged: () => void;
  onAdd: Connect;
  onAnother: Connect;
}) {
  const several = groups.length > 1;
  const other = groups.flatMap((group) => group.other);
  const removed = groups.flatMap((group) => group.removed);
  return (
    <>
      {groups.map((group) =>
        group.on.length || several ? (
          <section
            key={group.id}
            className={styles.phoneGroup}
            aria-label={`Facebook account ${group.name}`}
          >
            {/* Whose Pages these are, only where there is a choice to make. */}
            {several ? <h3>{group.name}</h3> : null}
            {group.on.map((page) => (
              <PhonePage
                key={page.pageId}
                page={page}
                sellers={sellers}
                onChanged={onChanged}
                onSignIn={onAdd}
              />
            ))}
            {several ? (
              <PhoneRows name={group.name}>
                <DisconnectAccount group={group} onChanged={onChanged} />
              </PhoneRows>
            ) : null}
          </section>
        ) : null,
      )}
      {other.length || removed.length ? (
        <PhoneRows name="Pages that are off">
          {other.length ? (
            <PhoneFold
              icon={Ban}
              title="Pages that are off"
              value={String(other.length)}
              feature="org_setup_meta_accounts_other_pages_from_this"
            >
              <ul className={styles.plainRows}>
                {other.map((page) => (
                  <OtherPage
                    key={page.pageId}
                    page={page}
                    onChanged={onChanged}
                  />
                ))}
              </ul>
            </PhoneFold>
          ) : null}
          {removed.length ? (
            <PhoneFold
              icon={Trash2}
              title="Removed Pages"
              value={String(removed.length)}
              feature="org_setup_meta_accounts_removed_pages"
            >
              <ul className={styles.plainRows}>
                {removed.map((page) => (
                  <li key={page.pageId} className={styles.pageRow}>
                    <span className={styles.pickCopy}>
                      <strong>{page.name}</strong>
                    </span>
                    <PageAction
                      page={page}
                      path="restore"
                      label="Put back"
                      done={`${page.name} is back, off`}
                      onChanged={onChanged}
                    />
                  </li>
                ))}
              </ul>
            </PhoneFold>
          ) : null}
        </PhoneRows>
      ) : null}
      <PhoneRows name="Facebook account">
        <PhoneLink
          icon={Plus}
          tone="leads"
          title="Add Pages"
          href="/v1/lead-desk/meta/connect-sources"
          away
          onOpen={onAdd}
          feature="org_setup_meta_accounts_add_pages"
        />
        <PhoneLink
          icon={CopyPlus}
          tone="leads"
          title="Connect another account"
          href="/v1/lead-desk/meta/connect-another"
          away
          onOpen={onAnother}
          feature="org_setup_meta_accounts_connect_another_facebook"
        />
        <DisconnectFacebook onChanged={onChanged} />
      </PhoneRows>
    </>
  );
}

/** One account's own Disconnect, asked in place under its row. */
function DisconnectAccount({
  group,
  onChanged,
}: {
  group: AccountGroup;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  return (
    <PhoneFold
      icon={Unplug}
      title={`Disconnect ${group.name}`}
      open={asking}
      onToggle={setAsking}
      feature="org_meta_disconnect_open"
    >
      <div className={styles.phoneAsk}>
        <p>{stopWords(group)}</p>
        <button
          data-sx-feature="org_meta_disconnect_confirm"
          type="button"
          className={styles.danger}
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void disconnectAccount(group, onChanged).finally(() =>
              setBusy(false),
            );
          }}
        >
          {busy ? "Disconnecting…" : "Disconnect"}
        </button>
      </div>
    </PhoneFold>
  );
}

async function disconnectAccount(group: AccountGroup, onChanged: () => void) {
  try {
    await metaRequest(
      `/accounts/${encodeURIComponent(group.id)}/disconnect`,
      {},
    );
    notify({
      id: "meta-account",
      tone: "success",
      title: `${group.name} disconnected`,
      message: "Leads already here stay.",
    });
    onChanged();
  } catch (error) {
    notify({
      id: "meta-account",
      tone: "error",
      title: "Not disconnected",
      message: failed(error),
    });
  }
}

/** The one step that brings a stopped Page back, when there is one to take. */
export function problemFix(
  page: MetaPage,
): { words: string; text: string; href: string; signIn: boolean } | null {
  switch (page.problem?.kind) {
    case "token":
    case "permission":
      return {
        words: "Sign in",
        text: "Sign in to Facebook again to bring its leads",
        href: "/v1/lead-desk/meta/connect-sources",
        signIn: true,
      };
    case "lead_access":
      return {
        words: "Allow",
        text: "Allow Sales XRay in Meta's Leads Access Manager",
        href: "https://business.facebook.com/settings/leads-accesses",
        signIn: false,
      };
    default:
      return null;
  }
}

/** Who gets a Page's new leads, in the words that fit a row's end. */
function whoShort(page: MetaPage, sellers: RepView[]): string {
  const mode = page.assign?.mode ?? "share";
  if (mode === "none") return "You choose";
  if (mode === "share") return "Shared";
  const seller = sellers.find((rep) => rep.person_id === page.assign?.personId);
  return seller ? displayName(seller.name).split(/\s+/)[0] : "One seller";
}

/** One Page that brings leads, on a phone. */
function PhonePage({
  page,
  sellers,
  onChanged,
  onSignIn,
}: {
  page: MetaPage;
  sellers: RepView[];
  onChanged: () => void;
  onSignIn: Connect;
}) {
  const fix = problemFix(page);
  const pick = useFormPick(page, onChanged);
  const [who, setWho] = useState(false);
  const [older, setOlder] = useState(false);
  const [removing, setRemoving] = useState(false);
  const run = page.backfill;
  const count = pick.saved.size;
  return (
    <PhoneRows name={`Page ${page.name}`}>
      <PhoneLink
        face={<BrandTile brands={["facebook"]} size={36} />}
        title={page.name}
        sub={fix?.text ?? page.problem?.text ?? capital(leadsLine(page))}
        value={fix?.words}
        wants={!!fix}
        href={fix?.href}
        away
        onOpen={fix?.signIn ? onSignIn : undefined}
        feature="org_setup_meta_accounts_fix_page"
      />
      <PhoneFold
        icon={ListChecks}
        tone="leads"
        title="Forms"
        value={
          pick.all
            ? "All"
            : pick.forms.length
              ? `${count} of ${pick.forms.length}`
              : String(count)
        }
        feature="org_meta_forms_open"
      >
        <FormPick page={page} pick={pick} />
      </PhoneFold>
      <PhoneFold
        icon={UserRoundPlus}
        tone="leads"
        title="Who gets its leads"
        value={whoShort(page, sellers)}
        open={who}
        onToggle={setWho}
        feature="org_setup_meta_accounts_change"
      >
        <WhoGets
          page={page}
          sellers={sellers}
          onClose={() => setWho(false)}
          onChanged={onChanged}
        />
      </PhoneFold>
      <PhoneFold
        icon={History}
        title="Older leads"
        value={
          run?.state === "running"
            ? `${run.created} so far`
            : run?.created
              ? `${run.created} brought in`
              : "Bring in"
        }
        adds={!run}
        open={older}
        onToggle={setOlder}
        feature="org_setup_meta_accounts_bring_in_older_leads"
      >
        {run ? (
          <p className={styles.rowNote} role="status">
            {runLine(run)}
          </p>
        ) : null}
        {run?.state === "running" ? null : (
          <OlderLeads
            page={page}
            onClose={() => setOlder(false)}
            onChanged={onChanged}
          />
        )}
      </PhoneFold>
      <PhoneFold
        icon={Trash2}
        title="Remove this Page"
        open={removing}
        onToggle={setRemoving}
        feature="org_setup_meta_accounts_remove_page"
      >
        <div className={styles.phoneAsk}>
          <p>Its new leads stop. Leads already here stay.</p>
          <PageAction
            page={page}
            path="remove"
            label="Remove"
            done={`${page.name} removed: no more leads from it`}
            danger
            onChanged={onChanged}
          />
        </div>
      </PhoneFold>
    </PhoneRows>
  );
}

const capital = (words: string) =>
  words.charAt(0).toUpperCase() + words.slice(1);

/** What disconnecting Facebook stops (asked first) or stopped (POST /meta/disconnect). */
export type MetaDisconnected = {
  done: boolean;
  accounts: number;
  pages: number;
  pagesOn: number;
  formsOn: number;
  leadsKept: number;
  revoked: boolean;
};

/** The confirm sheet's words, from the server's own count. */
export function disconnectWords(count: MetaDisconnected): string {
  const bringing = count.pagesOn
    ? `This stops ${plural(count.pagesOn, "Page")}${
        count.formsOn ? ` and ${plural(count.formsOn, "form")}` : ""
      } bringing leads`
    : "No Page brings leads now";
  const all =
    count.pages > count.pagesOn
      ? `, and ${plural(count.pages, "connected Page")} in all go`
      : "";
  const kept = count.leadsKept
    ? `${plural(count.leadsKept, "lead")} from Facebook already in Sales XRay stay, with their history.`
    : "Leads already in Sales XRay stay.";
  return `${bringing}${all}. ${kept}`;
}

/**
 * Disconnect Facebook entirely (owner bug reports 111 and 112, 29 Oct 2026:
 * "an option to remove the connected entire facebook account"; the server half
 * landed 20 Nov 2026). The sheet first asks the server what would stop (it
 * changes nothing), says so, and only Disconnect does it: every Facebook
 * account's Pages stop, Meta takes back the sign-in, leads already here stay.
 */
export function DisconnectFacebook({ onChanged }: { onChanged: () => void }) {
  const desk = useDesk();
  const [open, setOpen] = useState(false);
  const [count, setCount] = useState<MetaDisconnected | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ask = async () => {
    setOpen(true);
    setCount(null);
    setProblem(null);
    try {
      setCount(
        await metaRequest<MetaDisconnected>("/disconnect", { confirm: false }),
      );
    } catch (error) {
      setProblem(failed(error));
    }
  };
  const disconnect = async () => {
    setBusy(true);
    try {
      const done = await metaRequest<MetaDisconnected>("/disconnect", {
        confirm: true,
      });
      notify({
        id: "meta-account",
        tone: "success",
        title: "Facebook disconnected",
        message: `${plural(done.pages, "Page")} stopped. Leads already here stay.`,
      });
      setOpen(false);
      onChanged();
    } catch (error) {
      notify({
        id: "meta-account",
        tone: "error",
        title: "Not disconnected",
        message: failed(error),
      });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {desk ? (
        <button
          type="button"
          className={`${styles.quietRow} ${styles.disconnectAll}`}
          data-sx-feature="meta_disconnect_all"
          onClick={() => void ask()}
        >
          Disconnect Facebook account
        </button>
      ) : (
        <PhoneAction
          icon={Unplug}
          title="Disconnect Facebook"
          danger
          opens
          feature="meta_disconnect_all"
          onTap={() => void ask()}
        />
      )}
      <Sheet
        data-sx-feature="org_setup_meta_accounts_disconnect_facebook"
        open={open}
        onClose={() => (busy ? undefined : setOpen(false))}
        title="Disconnect Facebook?"
        wide="center"
        footer={
          <div className={styles.chips}>
            <button
              type="button"
              className={styles.danger}
              disabled={busy || !count}
              data-sx-feature="meta_disconnect_all_confirm"
              onClick={() => void disconnect()}
            >
              {busy ? "Disconnecting…" : "Disconnect"}
            </button>
            <button
              data-sx-feature="org_setup_meta_accounts_keep"
              type="button"
              className={styles.chip}
              disabled={busy}
              onClick={() => setOpen(false)}
            >
              Keep
            </button>
          </div>
        }
      >
        <div className={styles.disconnectBody} aria-live="polite">
          {problem ? (
            <p>{problem}</p>
          ) : count ? (
            <>
              <p>{disconnectWords(count)}</p>
              <p className={styles.disconnectNote}>
                {count.accounts > 1
                  ? `All ${count.accounts} Facebook accounts are disconnected and Meta takes back Sales XRay's access.`
                  : "The Facebook account is disconnected and Meta takes back Sales XRay's access."}{" "}
                Connecting again brings the Pages back, off.
              </p>
            </>
          ) : (
            <p>Counting what would stop…</p>
          )}
        </div>
      </Sheet>
    </>
  );
}

function AccountCard({
  group,
  sellers,
  onChanged,
  onAdd,
}: {
  group: AccountGroup;
  sellers: RepView[];
  onChanged: () => void;
  onAdd: Connect;
}) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const pages = group.on.length + group.other.length;
  const disconnect = async () => {
    setBusy(true);
    await disconnectAccount(group, onChanged);
    setBusy(false);
    setAsking(false);
  };
  return (
    <section
      className={styles.group}
      aria-label={`Facebook account ${group.name}`}
    >
      <header className={styles.groupHead}>
        <div className={styles.groupTitle}>
          <h3>{group.name}</h3>
          <small>
            {[
              group.connectedAt ? `Connected ${day(group.connectedAt)}` : null,
              plural(pages, "Page"),
            ]
              .filter(Boolean)
              .join(" · ")}
          </small>
        </div>
        {asking ? null : (
          // Plain ink, never the accent: it isn't the account's main action (ux-audit).
          <button
            data-sx-feature="org_meta_disconnect_open"
            className={styles.quietButton}
            disabled={busy}
            onClick={() => setAsking(true)}
          >
            Disconnect
          </button>
        )}
      </header>
      {asking ? (
        <div
          data-sx-feature="org_setup_meta_accounts_confirm_dialog"
          className={styles.confirm}
          role="alertdialog"
          aria-live="polite"
        >
          <p>
            Disconnect {group.name}? {stopWords(group)}
          </p>
          <div className={styles.chips}>
            <button
              data-sx-feature="org_meta_disconnect_confirm"
              className={styles.danger}
              disabled={busy}
              onClick={() => void disconnect()}
            >
              {busy ? "Disconnecting…" : "Disconnect"}
            </button>
            <button
              data-sx-feature="org_setup_meta_accounts_keep"
              className={styles.chip}
              disabled={busy}
              onClick={() => setAsking(false)}
            >
              Keep
            </button>
          </div>
        </div>
      ) : null}
      {group.on.map((page) => (
        <PageCard
          key={page.pageId}
          page={page}
          sellers={sellers}
          onChanged={onChanged}
          onSignIn={onAdd}
        />
      ))}
      {group.other.length ? (
        <details className={styles.details}>
          <summary data-sx-feature="org_setup_meta_accounts_other_pages_from_this">
            Other Pages from this account ({group.other.length})
          </summary>
          <ul className={styles.rows}>
            {group.other.map((page) => (
              <OtherPage key={page.pageId} page={page} onChanged={onChanged} />
            ))}
          </ul>
        </details>
      ) : null}
      {group.removed.length ? (
        <details className={styles.details}>
          <summary data-sx-feature="org_setup_meta_accounts_removed_pages">
            Removed Pages ({group.removed.length})
          </summary>
          <ul className={styles.rows}>
            {group.removed.map((page) => (
              <li key={page.pageId} className={styles.pageRow}>
                <span className={styles.pickCopy}>
                  <strong>{page.name}</strong>
                </span>
                <PageAction
                  page={page}
                  path="restore"
                  label="Put back"
                  done={`${page.name} is back, off`}
                  onChanged={onChanged}
                />
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      <a
        data-sx-feature="org_setup_meta_accounts_add_pages"
        className={styles.quietRow}
        href="/v1/lead-desk/meta/connect-sources"
        onClick={onAdd}
      >
        <Plus size={18} aria-hidden="true" />
        Add Pages
      </a>
    </section>
  );
}

/** One button that posts to the Page and reads the list again. */
function PageAction({
  page,
  path,
  label,
  done,
  body = {},
  quiet = false,
  danger = false,
  onChanged,
}: {
  page: MetaPage;
  path: string;
  label: string;
  done: string;
  body?: unknown;
  /** Plain ink for a destructive action, never the accent (ux-audit). */
  quiet?: boolean;
  /** The one that ends it, asked for already: the red button. */
  danger?: boolean;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      await metaRequest(
        `/pages/${encodeURIComponent(page.pageId)}${path ? `/${path}` : ""}`,
        body,
      );
      notify({ id: "meta-page", tone: "success", title: done });
      onChanged();
    } catch (error) {
      notify({
        id: "meta-page",
        tone: "error",
        title: `${label}: that didn't work`,
        message: failed(error),
      });
    } finally {
      setBusy(false);
    }
  };
  return (
    <button
      data-sx-feature="org_setup_meta_accounts_run"
      className={
        danger ? styles.danger : quiet ? styles.quietButton : styles.textButton
      }
      disabled={busy}
      onClick={() => void run()}
    >
      {label}
    </button>
  );
}

function OtherPage({
  page,
  onChanged,
}: {
  page: MetaPage;
  onChanged: () => void;
}) {
  return (
    <li className={styles.pageRow}>
      <span className={styles.pickCopy}>
        <strong>{page.name}</strong>
        <small>{pageLine(page)}</small>
      </span>
      <PageAction
        page={page}
        path=""
        label="Turn on"
        body={{ forms: "all" }}
        done={`${page.name} is on: new leads come in from now on`}
        onChanged={onChanged}
      />
      <PageAction
        page={page}
        path="remove"
        label="Remove"
        done={`${page.name} removed`}
        quiet
        onChanged={onChanged}
      />
    </li>
  );
}

/** A Page's forms: what is saved, what is being picked, and saving it. */
function useFormPick(page: MetaPage, onChanged: () => void) {
  const [busy, setBusy] = useState(false);
  // The forms being picked, not saved until Save forms; null: what is saved.
  const [draft, setDraft] = useState<Set<string> | null>(null);
  const all = page.forms === "all" || !page.forms;
  const forms = page.formsOnPage ?? [];
  const saved = new Set(
    all ? forms.map((form) => form.id) : (page.forms as string[]),
  );
  const picked = draft ?? saved;
  const changed = draft !== null && !sameSet(draft, saved);
  const save = async (next: "all" | string[]) => {
    setBusy(true);
    try {
      await metaRequest(`/pages/${encodeURIComponent(page.pageId)}`, {
        forms: next,
      });
      setDraft(null);
      onChanged();
    } catch (error) {
      notify({
        id: "meta-page",
        tone: "error",
        title: "Forms not saved",
        message: failed(error),
      });
    } finally {
      setBusy(false);
    }
  };
  return { all, busy, changed, forms, picked, save, saved, setDraft };
}

/** All of a Page's forms, or the ones picked from its searchable list. */
function FormPick({
  page,
  pick,
}: {
  page: MetaPage;
  pick: ReturnType<typeof useFormPick>;
}) {
  const { all, busy, changed, forms, picked, save, setDraft } = pick;
  return (
    <>
      <label className={styles.allForms}>
        <input
          data-sx-feature="org_meta_form_pick"
          type="checkbox"
          checked={all}
          disabled={busy}
          onChange={(event) =>
            void save(
              event.target.checked
                ? "all"
                : forms
                    .filter((form) => form.status !== "ARCHIVED")
                    .map((form) => form.id)
                    .slice(0, MAX_PICKED),
            )
          }
        />
        All forms, new ones too
      </label>
      {all ? null : (
        <>
          <FormChecklist
            label={`Forms of ${page.name}`}
            forms={forms}
            selected={picked}
            disabled={busy}
            defaultOnlyActive
            onChange={setDraft}
          />
          {changed ? (
            <div
              className={styles.formSave}
              role="group"
              aria-label="Save forms"
            >
              <p className={styles.rowNote} role="status">
                {picked.size ? "Unsaved changes" : LAST_FORM}
              </p>
              <button
                data-sx-feature="org_setup_meta_accounts_undo"
                type="button"
                className={styles.button}
                disabled={busy}
                onClick={() => setDraft(null)}
              >
                Undo
              </button>
              <button
                data-sx-feature="org_meta_forms_save"
                type="button"
                className={styles.primary}
                disabled={busy || picked.size === 0}
                onClick={() => void save([...picked].slice(0, MAX_PICKED))}
              >
                {busy ? "Saving…" : `Save ${plural(picked.size, "form")}`}
              </button>
            </div>
          ) : null}
        </>
      )}
    </>
  );
}

function PageCard({
  page,
  sellers,
  onChanged,
  onSignIn,
}: {
  page: MetaPage;
  sellers: RepView[];
  onChanged: () => void;
  onSignIn: Connect;
}) {
  const fix = problemFix(page);
  const pick = useFormPick(page, onChanged);
  const { busy } = pick;
  const [older, setOlder] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const run = page.backfill;
  return (
    <div className={styles.pageCard} aria-label={`Page ${page.name}`}>
      <div className={styles.groupTitle}>
        <h4>{page.name}</h4>
        <small>{pageLine(page)}</small>
      </div>
      {page.problem ? (
        <div className={styles.pageFix} role="status">
          <span>{fix?.text ?? page.problem.text}</span>
          {fix ? (
            <a
              data-sx-feature="org_setup_meta_accounts_fix_page"
              className={styles.pageFixGo}
              href={fix.href}
              rel="noopener"
              onClick={fix.signIn ? onSignIn : undefined}
            >
              {fix.words}
            </a>
          ) : null}
        </div>
      ) : null}
      <FormPick page={page} pick={pick} />
      {choosing ? (
        <WhoGets
          page={page}
          sellers={sellers}
          onClose={() => setChoosing(false)}
          onChanged={onChanged}
        />
      ) : (
        <p className={styles.whoLine}>
          <span>New leads: {whoWords(page, sellers)}</span>
          <button
            data-sx-feature="org_setup_meta_accounts_change"
            className={styles.textButton}
            onClick={() => setChoosing(true)}
          >
            Change
          </button>
        </p>
      )}
      {run ? (
        <p className={styles.rowNote} role="status">
          <History size={14} aria-hidden="true" />
          {runLine(run)}
        </p>
      ) : null}
      {older ? (
        <OlderLeads
          page={page}
          onClose={() => setOlder(false)}
          onChanged={onChanged}
        />
      ) : (
        <div className={styles.pageActions}>
          <button
            data-sx-feature="org_setup_meta_accounts_bring_in_older_leads"
            className={styles.chip}
            disabled={busy || run?.state === "running"}
            onClick={() => setOlder(true)}
          >
            <History size={16} aria-hidden="true" />
            Bring in older leads
          </button>
          {/* Last, apart and in plain ink: the frequent action stays alone. */}
          <PageAction
            page={page}
            path="remove"
            label="Remove Page"
            done={`${page.name} removed: no more leads from it`}
            quiet
            onChanged={onChanged}
          />
        </div>
      )}
    </div>
  );
}

/** Who gets a Page's new leads, in a few words. */
export function whoWords(page: MetaPage, sellers: RepView[]): string {
  const mode = page.assign?.mode ?? "share";
  if (mode === "none") return "left for you to assign";
  if (mode === "one") {
    const seller = sellers.find(
      (rep) => rep.person_id === page.assign?.personId,
    );
    return seller ? `all to ${displayName(seller.name)}` : "all to one seller";
  }
  return "shared between your sellers";
}

const WHO: { key: "share" | "one" | "none"; label: string }[] = [
  { key: "share", label: "Share between my sellers" },
  { key: "one", label: "One seller" },
  { key: "none", label: "Leave them for me to assign" },
];

/** "Who gets these leads?" for one Page: one question, three answers (owner, 2 Nov 2026). */
function WhoGets({
  page,
  sellers,
  onClose,
  onChanged,
}: {
  page: MetaPage;
  sellers: RepView[];
  onClose: () => void;
  onChanged: () => void;
}) {
  const [mode, setMode] = useState(page.assign?.mode ?? "share");
  const [person, setPerson] = useState<string | null>(
    page.assign?.personId ?? null,
  );
  const [busy, setBusy] = useState(false);
  const ready = mode !== "one" || !!person;
  const save = async () => {
    setBusy(true);
    try {
      await metaRequest(`/pages/${encodeURIComponent(page.pageId)}/assign`, {
        mode,
        ...(mode === "one" ? { personId: person } : {}),
      });
      onChanged();
      onClose();
    } catch (error) {
      notify({
        id: "meta-who",
        tone: "error",
        title: "Not saved",
        message: failed(error),
      });
    } finally {
      setBusy(false);
    }
  };
  return (
    <fieldset className={styles.olderChoice}>
      <legend>Who gets these leads?</legend>
      {WHO.map((item) => (
        <Fragment key={item.key}>
          <label>
            <input
              data-sx-feature="org_setup_meta_accounts_mode"
              type="radio"
              name={`who-${page.pageId}`}
              checked={mode === item.key}
              onChange={() => setMode(item.key)}
            />
            {item.label}
          </label>
          {/* The sellers sit under "One seller", not after the last answer
              (ux-audit, 2 Nov 2026). */}
          {item.key === "one" && mode === "one" ? (
            sellers.length ? (
              <ul className={styles.rows} aria-label="Sellers">
                {sellers.map((rep) => (
                  <li key={rep.person_id}>
                    <label className={styles.formRow}>
                      <input
                        data-sx-feature="org_setup_meta_accounts_person"
                        type="radio"
                        name={`who-one-${page.pageId}`}
                        checked={person === rep.person_id}
                        onChange={() => setPerson(rep.person_id)}
                      />
                      {displayName(rep.name)}
                    </label>
                  </li>
                ))}
              </ul>
            ) : (
              <small>No sellers yet: invite one in Team.</small>
            )
          ) : null}
        </Fragment>
      ))}
      <div className={styles.chips}>
        <button
          data-sx-feature="org_meta_routing_save"
          className={styles.primary}
          disabled={busy || !ready}
          onClick={() => void save()}
        >
          {busy ? "Saving…" : "Save"}
        </button>
        <button
          data-sx-feature="org_meta_routing_cancel"
          className={styles.chip}
          disabled={busy}
          onClick={onClose}
        >
          Not now
        </button>
      </div>
    </fieldset>
  );
}

type Counts = { counts: { days: number; leads: number }[]; capped?: boolean };

/** 7, 30 or 90 days before the Page went on, each counted at Meta first. */
function OlderLeads({
  page,
  onClose,
  onChanged,
}: {
  page: MetaPage;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [counts, setCounts] = useState<Counts | null>(null);
  const [days, setDays] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const pageId = page.pageId;
  const closing = useRef(onClose);
  useEffect(() => {
    closing.current = onClose;
  });
  useEffect(() => {
    const controller = new AbortController();
    metaRequest<Counts>(
      `/pages/${encodeURIComponent(pageId)}/older`,
      undefined,
      AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]),
    ).then(setCounts, (error: unknown) => {
      if (controller.signal.aborted) return;
      notify({
        id: "meta-older",
        tone: "error",
        title: "Meta didn't say how many",
        message: failed(error),
      });
      closing.current();
    });
    return () => controller.abort();
  }, [pageId]);
  const chosen = counts?.counts.find((item) => item.days === days);
  const bring = async () => {
    if (!days) return;
    setBusy(true);
    try {
      await metaRequest(`/pages/${encodeURIComponent(page.pageId)}/backfill`, {
        days,
      });
      notify({
        id: "meta-older",
        tone: "success",
        title: `Bringing in ${page.name}’s older leads`,
        message: "They wait on Cold as older enquiries.",
      });
      onChanged();
      onClose();
    } catch (error) {
      notify({
        id: "meta-older",
        tone: "error",
        title: "Older leads didn't start",
        message: failed(error),
      });
    } finally {
      setBusy(false);
    }
  };
  return (
    <fieldset className={styles.olderChoice} aria-busy={!counts || undefined}>
      <legend>Also bring in leads sent before {page.name} went on</legend>
      {(counts?.counts ?? []).map((item) => (
        <label key={item.days}>
          <input
            data-sx-feature="org_setup_meta_accounts_days"
            type="radio"
            name={`older-${page.pageId}`}
            checked={days === item.days}
            onChange={() => setDays(item.days)}
          />
          Last {item.days} days · {item.leads}
          {counts?.capped && item.days === 90 ? "+" : ""}{" "}
          {item.leads === 1 ? "lead" : "leads"}
        </label>
      ))}
      {counts ? null : <small>Asking Meta how many…</small>}
      <div className={styles.chips}>
        <button
          data-sx-feature="org_setup_meta_accounts_bring"
          className={styles.primary}
          disabled={busy || !chosen || !chosen.leads}
          onClick={() => void bring()}
        >
          {busy
            ? "Starting…"
            : chosen
              ? `Bring in ${plural(chosen.leads, "lead")}`
              : "Bring in"}
        </button>
        <button
          data-sx-feature="org_meta_old_leads_cancel"
          className={styles.chip}
          disabled={busy}
          onClick={onClose}
        >
          Not now
        </button>
      </div>
    </fieldset>
  );
}
