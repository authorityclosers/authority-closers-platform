"use client";

/**
 * Settings -> Connected apps (owner, 20 Oct): "one clean grid. Each app is one
 * card with a logo, a one-line status, one primary action (Connect / Manage),
 * and a Test button with the result inline. No long forms on the page; details
 * open in a sheet." Health and tests come from /v1/lead-desk/integrations
 * (connected-apps-client.ts); sign-in providers from /v1/me/sign-in-methods.
 */
import { controlChoiceValue } from "../ui/kit";
import Link from "next/link";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  CheckCircle2,
  ChevronRight,
  Hourglass,
  Loader2,
  Lock,
  Megaphone,
  PhoneCall,
  PlugZap,
  RefreshCw,
  Route,
  Sparkles,
  Webhook,
  X,
  XCircle,
  type LucideIcon,
} from "lucide-react";

import { notify } from "../notice-center";
import { useAppConnect, type ConnectOutcome } from "../leads/app-connect";
import { readSalesXrayWorkspaces } from "../sales-xray-workspaces";
import { IntegrationsPanel } from "../organisation/integrations/integrations-panel";
import { goToProvider } from "../sign-in-connect";
import { parseSignInMethods, type ConnectOption } from "../sign-in-methods";
import { Badge, Button, Empty, Skeleton, type Tone } from "../ui/kit";
import { BrandTile } from "../ui/brand-tile";
import { SideScroll } from "../ui/side-scroll";
import { wholeCard } from "../ui/whole-card";
import {
  ago,
  AppsError,
  disconnect,
  followTest,
  readForms,
  readHealth,
  startTest,
  type AppHealth,
  type AppKey,
  type AppState,
  type Blocker,
  type Connection,
  type MetaForm,
  type TestOffer,
  type TestResult,
} from "./connected-apps-client";
import { Picker } from "../ui/picker";
import { Sheet } from "../ui/sheet";
import { useDesk } from "../ui/desk";
import { appHref } from "./app-screen-links";
import { keepHealth } from "./apps-store";
import { MetaSetup } from "./meta-setup";
import { GoogleFilesCard } from "./google-files-card";
import { PhoneRowsGhost } from "./phone-rows";
import styles from "./connected-apps.module.css";

export const LOGOS: Record<AppKey, { brands?: string[]; icon?: LucideIcon }> = {
  // Lead ads, not the networks: a dark ink megaphone (sx-redesign board 15).
  meta_leads: { icon: Megaphone },
  whatsapp: { brands: ["whatsapp"] },
  messenger: { brands: ["messenger"] },
  instagram: { brands: ["instagram"] },
  google_ads: { brands: ["googleads"] },
  phone_calls: { icon: PhoneCall },
  webhook_sources: { icon: Webhook },
  ai_replies: { icon: Sparkles },
  lead_stages: { icon: Route },
};

const STATUS: Record<AppState, { label: string; tone: Tone }> = {
  ready: { label: "Connected", tone: "good" },
  problem: { label: "Needs attention", tone: "warn" },
  not_connected: { label: "Not connected", tone: "neutral" },
  not_set_up: { label: "Not switched on", tone: "neutral" },
  off: { label: "Off", tone: "neutral" },
};

// Where an app's full settings live, for what the sheet doesn't hold itself.
export const MORE: Partial<Record<AppKey, { href: string; label: string }>> = {
  meta_leads: { href: "/settings/sources", label: "Older leads and ad spend" },
  google_ads: { href: "/settings/sources", label: "Forms and lead sources" },
  webhook_sources: { href: "/settings/sources", label: "Webhooks and sheets" },
  phone_calls: {
    href: "/settings/devices",
    label: "Phone app and call recording",
  },
  ai_replies: { href: "/settings/ai-replies", label: "AI replies settings" },
};

// Set up step by step in its sheet, so Meta's review and each step show before
// the trip to Facebook (owner, 22 Oct 2026).
const GUIDED = new Set<AppKey>(["meta_leads"]);

const NEED_LABELS: Record<string, string> = {
  pageId: "Page",
  formId: "Form",
  to: "Send the test to",
  message: "A message a lead might send",
};

// What connecting gives, for an app that isn't connected yet (this is Settings,
// so never "connect it in Settings").
// Back from Meta or Google (Lead Desk c8c34cfc): /settings/apps?connected=<card>
// or ?connect_error=<code>. The card a connect started from is remembered for the
// errors, which name no app.
const PENDING_KEY = "sx.appConnect";
const CARD_NAMES: Record<string, string> = {
  meta_leads: "Facebook and Instagram lead ads",
  google_ads: "Google Ads",
  google_files: "Google Sheets and Drive",
  whatsapp: "WhatsApp",
  messenger: "Messenger",
  instagram: "Instagram",
};
const RETURN_WORDS: Record<string, string> = {
  cancelled: "You stopped before it finished. Connect again when you’re ready.",
  in_use: "That Page or account is already connected to another organisation.",
  // Meta shares only Pages the person ticks and fully controls (or advertises for).
  no_pages:
    "No Pages were shared. Connect again, tick the Pages to use, and sign in to Facebook as someone with full control of them.",
  no_accounts:
    "No accounts were shared. Connect again and choose the accounts to use.",
  no_numbers:
    "No WhatsApp number was shared. Connect again and choose the number to use.",
  failed: "Try again in a moment.",
};

// The server's word for a finished connect, as the address's connect_error code.
const OUTCOME_CODES: Record<string, string> = {
  taken: "in_use",
  nopages: "no_pages",
  noaccounts: "no_accounts",
  nonumbers: "no_numbers",
};

/** The address a finished connect from the phone app would have come back with. */
export function outcomeSearch(
  card: string,
  { result }: ConnectOutcome,
): string {
  if (result === "connected") return `?connected=${card}`;
  const code = OUTCOME_CODES[result] ?? result;
  return `?connect_error=${code in RETURN_WORDS ? code : "failed"}`;
}

/** The one corner card for the way back from a connect, or null. */
export function appReturnNotice(
  search: string,
  pending: string | null,
): Parameters<typeof notify>[0] | null {
  const params = new URLSearchParams(search);
  const connected = params.get("connected");
  const error = params.get("connect_error");
  if (!connected && !error) return null;
  const key =
    connected && connected in CARD_NAMES
      ? connected
      : pending && pending in CARD_NAMES
        ? pending
        : null;
  const name = key ? CARD_NAMES[key] : null;
  if (connected)
    return {
      id: "connected-app-return",
      tone: "success",
      title: `${name ?? "The app"} is connected`,
      message: "Its card below shows what it brings in.",
      timeout: 6000,
    };
  const code = error && error in RETURN_WORDS ? error : "failed";
  return {
    id: "connected-app-return",
    tone: code === "cancelled" ? "info" : "error",
    title:
      code === "cancelled"
        ? `${name ?? "The app"} wasn’t connected`
        : `Couldn’t connect ${name ?? "the app"}`,
    message: RETURN_WORDS[code],
    timeout: code === "cancelled" ? 6000 : undefined,
  };
}

/** A full-page connect, remembering which card it started from. */
export function connectApp(app: AppHealth) {
  try {
    window.sessionStorage.setItem(PENDING_KEY, app.app);
  } catch {
    // Without storage the card on the way back names no app.
  }
  const target = app.connect;
  if (target) goToProvider(target.path);
}

// One short line each (sx-redesign judge, 21 Nov 2026: cut paragraphs on a phone).
const GIVES: Record<AppKey, string> = {
  meta_leads: "Leads from your Facebook and Instagram forms.",
  whatsapp: "Message leads and answer them in Chats.",
  messenger: "Answer Messenger chats here.",
  instagram: "Answer Instagram DMs and comments here.",
  google_ads: "Leads from your Google Ads lead forms.",
  phone_calls: "Your team's phone calls, logged on their leads.",
  webhook_sources: "Leads from your website, sheets and other apps.",
  ai_replies: "Draft or send first replies to new messages.",
  lead_stages: "Tell Meta and Google which leads became customers.",
};

/** The card's one line: the app's own words, or what connecting gives. */
export function cardWords(app: AppHealth): string {
  if (app.state === "problem" && app.lastError) return app.lastError.words;
  if (app.state === "ready" || app.state === "problem") return app.words;
  if (app.app === "whatsapp" && !app.connect && app.words) return app.words;
  // The status says "Not switched on"; the line says why and what to do when
  // the app says so, or else what it does.
  if (app.state === "not_set_up")
    return !app.words || /^not available here/i.test(app.words)
      ? GIVES[app.app]
      : app.words;
  return GIVES[app.app];
}

// One grid, grouped so it scans (design review, 20 Oct); sign-in last.
const GROUPS: { title: string; apps: AppKey[] }[] = [
  {
    title: "Leads and ads",
    apps: ["meta_leads", "google_ads", "lead_stages", "webhook_sources"],
  },
  { title: "Messages", apps: ["whatsapp", "messenger", "instagram"] },
  { title: "Calls and AI", apps: ["phone_calls", "ai_replies"] },
];
// The outline while loading: the same groups, so nothing moves.
const SKELETON_GROUPS = [4, 3, 2];

// The summary's status chips (owner bugs #43 and #45, 27 Oct 2026: the plain
// status sentence "needs better ux"): each counts its apps and filters the
// cards to them. The filter stays in the address (?show=), so a reload or a
// shared link keeps it.
type Show = "connected" | "fix" | "off";
const SHOWS: { key: Show; label: string; tone: "good" | "warn" | "idle" }[] = [
  { key: "connected", label: "Connected", tone: "good" },
  { key: "fix", label: "To fix", tone: "warn" },
  { key: "off", label: "Not connected", tone: "idle" },
];
const showOf = (app: AppHealth): Show =>
  app.state === "ready" ? "connected" : app.state === "problem" ? "fix" : "off";

function readShow(): Show | null {
  if (typeof window === "undefined") return null;
  const value = new URLSearchParams(window.location.search).get("show");
  return SHOWS.find((item) => item.key === value)?.key ?? null;
}

/** When the apps were checked; a server clock a little ahead is still "just now". */
function checkedWords(at: string | null): string | null {
  const words = ago(at);
  return words?.startsWith("in ") ? "just now" : words;
}

export const POLL_MS = 2000;
export const POLL_LIMIT = 45;

type Loaded =
  | { state: "loading" }
  | { state: "failed"; message: string }
  | { state: "members" }
  | { state: "ready"; apps: AppHealth[]; checkedAt: string | null };
type Running = TestResult & { polls?: number };
type SheetState = {
  app: AppKey;
  mode: "manage" | "test";
  offer?: TestOffer;
} | null;

/** How a test went, inside its card (or the sheet), as it happens. */
export function Outcome({
  result,
  onDismiss,
}: {
  result: Running;
  onDismiss?: () => void;
}) {
  const Icon =
    result.status === "waiting"
      ? Loader2
      : result.status === "passed"
        ? CheckCircle2
        : XCircle;
  return (
    <div
      className={styles.outcome}
      data-status={result.status}
      role="status"
      aria-live="polite"
    >
      <Icon size={18} aria-hidden="true" className={styles.outcomeIcon} />
      <div className={styles.outcomeText}>
        <strong>
          {result.status === "waiting"
            ? "Testing…"
            : result.status === "passed"
              ? "Test passed"
              : "Test didn’t pass"}
        </strong>
        {result.words ? <span>{result.words}</span> : null}
        {result.draft ? <q className={styles.draft}>{result.draft}</q> : null}
        {result.steps.length ? (
          <ol className={styles.steps}>
            {result.steps.map((step) => (
              <li key={step.label} data-state={step.state}>
                <span aria-hidden="true" />
                {step.label}
                {step.words ? <em> · {step.words}</em> : null}
              </li>
            ))}
          </ol>
        ) : null}
      </div>
      {onDismiss && result.status !== "waiting" ? (
        <button
          data-sx-feature="settings_connected_apps_hide_the_result"
          type="button"
          className={styles.dismiss}
          aria-label="Hide the result"
          onClick={onDismiss}
        >
          <X size={14} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}

function AppCard({
  app,
  result,
  lead = false,
  onManage,
  onTest,
  onDismiss,
}: {
  app: AppHealth;
  /** The page's first Connect: drawn solid green, the page's one (board 15). */
  lead?: boolean;
  result: Running | undefined;
  onManage: () => void;
  onTest: (offer: TestOffer) => void;
  onDismiss: () => void;
}) {
  const titleId = useId();
  // A phone opens the app's own screen (app-screens.tsx); its tests are there.
  const desk = useDesk();
  const screen = desk ? null : appHref(app.app);
  // Set up on a page of its own (lead stages): not set up, never "not
  // connected", as an app would be (phone personas ph1-55, 1 Nov 2026).
  const status =
    app.page && app.state === "not_connected"
      ? { label: "Not set up", tone: "neutral" as const }
      : STATUS[app.state];
  const offer = app.tests[0];
  const connected = app.state === "ready" || app.state === "problem";
  // One card for every app (owner bug #45, 27 Oct 2026): its tile, name,
  // status and one line of detail; the whole card opens it; at most one filled
  // action. Where it isn't switched on here, Ask us is the next step (ph1-55).
  const main: ReactNode =
    app.state === "not_set_up" ? (
      <a
        data-sx-feature="settings_connected_apps_email_open"
        className={styles.linkButton}
        data-variant="tinted"
        href={`mailto:support@authorityclosers.com?subject=${encodeURIComponent(
          `Please switch on ${app.name}`,
        )}`}
      >
        Ask us
      </a>
    ) : app.page ? (
      // Set up on its own page (lead stages live in Leads): a problem there is
      // the one filled action; connected, the card itself goes there.
      app.state === "problem" || !connected ? (
        <Link
          data-sx-feature="settings_connected_apps_link_open"
          href={app.page}
          className={styles.linkButton}
          data-variant={app.state === "problem" ? "primary" : "tinted"}
        >
          {app.state === "problem" ? "Review" : "Set up"}
        </Link>
      ) : null
    ) : app.state === "problem" && app.connect ? (
      // Its own words ask to connect again: that is the one filled button.
      <Button
        data-sx-feature="settings_connected_apps_reconnect"
        variant="primary"
        onClick={() => connectApp(app)}
      >
        <PlugZap size={15} aria-hidden="true" />
        Reconnect
      </Button>
    ) : screen && GUIDED.has(app.app) && !connected && app.connect ? (
      <Link
        data-sx-feature="settings_connected_apps_set_up"
        href={screen}
        className={styles.linkButton}
        data-variant={lead ? "primary" : "tinted"}
      >
        Set up
      </Link>
    ) : !connected && app.connect && app.state !== "off" ? (
      <Button
        data-sx-feature={
          app.app === "whatsapp"
            ? "settings_whatsapp_connect"
            : "settings_apps_connect"
        }
        data-sx-value={controlChoiceValue(
          [
            "meta_leads",
            "whatsapp",
            "messenger",
            "instagram",
            "google_ads",
            "phone_calls",
            "webhook_sources",
            "ai_replies",
            "lead_stages",
          ],
          app.app,
        )}
        variant="secondary"
        className={styles.tinted}
        onClick={() => (GUIDED.has(app.app) ? onManage() : connectApp(app))}
      >
        <PlugZap size={15} aria-hidden="true" />
        {GUIDED.has(app.app) ? "Set up" : "Connect"}
      </Button>
    ) : null;
  const testable = desk && offer && app.state !== "not_set_up";
  const passed = result?.status === "passed";
  return (
    // Its cover below opens it; the card passes on the clicks the cover
    // leaves out (IA-fix, 11 Dec 2026): from 600 px the cover's grid area
    // stops at the side padding, so the card's 16 px side edges opened nothing.
    <article
      className={styles.card}
      data-app={app.app}
      data-state={app.state}
      data-passed={passed ? "" : undefined}
      data-lead={lead ? "" : undefined}
      aria-labelledby={titleId}
      {...wholeCard}
    >
      <div className={styles.cardHead}>
        <BrandTile {...LOGOS[app.app]} size={40} />
        <div className={styles.cardTitle}>
          <h3 id={titleId}>{app.name}</h3>
          <Badge tone={status.tone}>{status.label}</Badge>
        </div>
        <ChevronRight size={18} aria-hidden="true" className={styles.chevron} />
      </div>
      <p className={styles.words}>{cardWords(app)}</p>
      {app.blockers.length ? (
        // Why it can't do its whole job yet: one quiet line; the sheet says why
        // and what to do.
        <p className={styles.reviewLine}>
          <Hourglass size={13} aria-hidden="true" />
          {app.blockers[0].short}
        </p>
      ) : null}
      {main || testable ? (
        <div className={styles.actions}>
          {main}
          {testable ? (
            // The test is the card's own action when nothing needs fixing;
            // beside a fix it steps back. Passed, it says so (bug #45).
            <Button
              data-sx-feature="settings_connected_apps_test"
              variant={main ? "ghost" : "secondary"}
              className={passed ? styles.testPassed : undefined}
              disabled={result?.status === "waiting"}
              onClick={() => onTest(offer)}
            >
              {result?.status === "waiting" ? (
                <Loader2 size={15} aria-hidden="true" className={styles.spin} />
              ) : passed ? (
                <CheckCircle2 size={15} aria-hidden="true" />
              ) : null}
              {result?.status === "waiting" ? "Testing…" : offer.label}
            </Button>
          ) : null}
        </div>
      ) : null}
      {result ? <Outcome result={result} onDismiss={onDismiss} /> : null}
      {/* Last, so the card's own links and buttons come first and sit above it. */}
      {app.page ? (
        <Link
          data-sx-feature="settings_connected_apps_open"
          href={app.page}
          className={styles.open}
          aria-label={`Manage ${app.name}`}
          data-card-main=""
        />
      ) : screen ? (
        <Link
          data-sx-feature="settings_connected_apps_open"
          href={screen}
          className={styles.open}
          aria-label={app.name}
          data-card-main=""
        />
      ) : (
        <button
          data-sx-feature="settings_connected_apps_manage"
          type="button"
          className={styles.open}
          onClick={onManage}
          data-card-main=""
        >
          <span className={styles.hidden}>Manage {app.name}</span>
        </button>
      )}
    </article>
  );
}

function SignInCard({ option }: { option: ConnectOption }) {
  const titleId = useId();
  return (
    // A card like the apps above it (and their hover), so a click anywhere on
    // it opens its Manage or Connect (IA-fix, 11 Dec 2026: a new admin's rage
    // clicks landed on these cards' words).
    <article
      className={styles.card}
      data-app={`sign-in-${option.kind}`}
      data-state={option.connected ? "ready" : "not_connected"}
      aria-labelledby={titleId}
      {...wholeCard}
    >
      <div className={styles.cardHead}>
        <BrandTile brands={[option.kind]} size={40} />
        <div className={styles.cardTitle}>
          <h3 id={titleId}>{option.label} sign-in</h3>
          <Badge tone={option.connected ? "good" : "neutral"}>
            {option.connected ? "Connected" : "Not connected"}
          </Badge>
        </div>
      </div>
      <p className={styles.words}>
        {option.connected
          ? `You can sign in to Sales XRay with ${option.label}.`
          : `Sign in to Sales XRay with your ${option.label} account too.`}
      </p>
      <div className={styles.actions}>
        <Link
          data-sx-feature="settings_connected_apps_security_open"
          href="/settings/security"
          className={styles.linkButton}
          data-variant={option.connected ? "secondary" : "tinted"}
          data-card-main=""
        >
          {option.connected ? "Manage" : "Connect"}
        </Link>
      </div>
    </article>
  );
}

function CardSkeleton() {
  return (
    <div className={styles.card} aria-hidden="true">
      <div className={styles.cardHead}>
        <Skeleton width={40} height={40} />
        <div className={styles.cardTitle}>
          <Skeleton width="62%" height={14} />
          <Skeleton width={84} height={20} />
        </div>
      </div>
      <p className={styles.words}>
        <Skeleton width="90%" height={11} />
      </p>
      <div className={styles.actions}>
        <Skeleton width={92} height={34} />
        <Skeleton width={110} height={34} />
      </div>
    </div>
  );
}

/** The fields a test needs before it runs (a Page and form, a number, a message). */
export function TestForm({
  app,
  offer,
  running,
  onRun,
}: {
  app: AppHealth;
  offer: TestOffer;
  running: boolean;
  onRun: (body: Record<string, unknown>) => void;
}) {
  // Only the Pages that are on here can take a test (owner #254: the picker
  // listed every Page, other businesses' too); the first one is picked.
  const pages = app.connections.filter((item) => item.state !== "off");
  const [values, setValues] = useState<Record<string, string>>(() => ({
    pageId: pages[0]?.id ?? "",
    numberId: app.connections.length === 1 ? app.connections[0].id : "",
  }));
  const [agreed, setAgreed] = useState(false);
  const [forms, setForms] = useState<{
    page: string;
    items: MetaForm[] | null;
  }>({
    page: "",
    items: null,
  });
  const needsForm = offer.needs.includes("formId");
  const pageId = values.pageId ?? "";
  useEffect(() => {
    if (!needsForm || !pageId) return;
    const controller = new AbortController();
    readForms(pageId, controller.signal).then(
      (items) => setForms({ page: pageId, items }),
      () => {
        if (!controller.signal.aborted) setForms({ page: pageId, items: [] });
      },
    );
    return () => controller.abort();
  }, [needsForm, pageId]);
  const set = (key: string, value: string) =>
    setValues((current) => ({ ...current, [key]: value }));
  const ready =
    offer.needs.every((need) => (values[need] ?? "").trim()) &&
    (!offer.confirm || agreed);
  const body: Record<string, unknown> = {};
  for (const need of offer.needs) body[need] = (values[need] ?? "").trim();
  if (app.app === "whatsapp" && values.numberId)
    body.numberId = values.numberId;
  if (offer.confirm) Object.assign(body, { sendReply: true, confirm: true });
  return (
    <form
      className={styles.testForm}
      onSubmit={(event) => {
        event.preventDefault();
        if (ready && !running) onRun(body);
      }}
    >
      {offer.needs.includes("pageId") ? (
        <label className={styles.field}>
          <span>{NEED_LABELS.pageId}</span>
          <Picker
            data-sx-feature="settings_connected_apps_choose_a_page"
            mode="inline"
            title={NEED_LABELS.pageId}
            value={pageId || null}
            options={pages.map((item) => ({
              key: item.id,
              label: item.label,
            }))}
            placeholder="Choose a Page"
            onChange={(key) => set("pageId", key ?? "")}
          />
        </label>
      ) : null}
      {needsForm ? (
        <label className={styles.field}>
          <span>{NEED_LABELS.formId}</span>
          <Picker
            data-sx-feature="settings_connected_apps_form_id"
            mode="inline"
            title={NEED_LABELS.formId}
            value={values.formId || null}
            disabled={!pageId || forms.page !== pageId}
            options={
              forms.page === pageId
                ? (forms.items?.map((form) => ({
                    key: form.id,
                    label: form.name,
                  })) ?? [])
                : []
            }
            placeholder={
              !pageId
                ? "Choose a Page first"
                : forms.page !== pageId
                  ? "Loading the Page’s forms…"
                  : forms.items?.length
                    ? "Choose a form"
                    : "This Page has no lead forms"
            }
            onChange={(key) => set("formId", key ?? "")}
          />
        </label>
      ) : null}
      {app.app === "whatsapp" && app.connections.length > 1 ? (
        <label className={styles.field}>
          <span>Send from</span>
          <Picker
            data-sx-feature="settings_connected_apps_send_from"
            mode="inline"
            title="Send from"
            value={values.numberId || null}
            options={app.connections.map((item) => ({
              key: item.id,
              label: item.label,
            }))}
            onChange={(key) => set("numberId", key ?? "")}
          />
        </label>
      ) : null}
      {offer.needs.includes("to") ? (
        <label className={styles.field}>
          <span>{NEED_LABELS.to}</span>
          <input
            data-sx-feature="settings_connected_apps_option_91_98765_43210"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            placeholder="+91 98765 43210"
            value={values.to ?? ""}
            onChange={(event) => set("to", event.target.value)}
          />
          <small>
            If this phone messaged the connected number in the last 24 hours, it
            gets a short test message. Otherwise WhatsApp needs an approved
            message template.
          </small>
        </label>
      ) : null}
      {offer.needs.includes("message") ? (
        <label className={styles.field}>
          <span>{NEED_LABELS.message}</span>
          <textarea
            data-sx-feature="settings_connected_apps_hi_what_does_the"
            rows={3}
            maxLength={500}
            placeholder="Hi, what does the course cost and when does it start?"
            value={values.message ?? ""}
            onChange={(event) => set("message", event.target.value)}
          />
          <small>Nothing is sent: you see the reply it would write.</small>
        </label>
      ) : null}
      {offer.confirm ? (
        <label className={styles.check}>
          <input
            data-sx-feature="settings_connected_apps_agreed"
            type="checkbox"
            checked={agreed}
            onChange={(event) => setAgreed(event.target.checked)}
          />
          <span>Send a short test message into the latest conversation.</span>
        </label>
      ) : null}
      <div>
        <Button
          data-sx-feature="settings_connected_apps_activate"
          data-sx-kind="submit"
          type="submit"
          variant="primary"
          disabled={!ready || running}
        >
          {running ? "Testing…" : offer.label}
        </Button>
      </div>
    </form>
  );
}

function ConnectionRow({
  item,
  onDisconnect,
}: {
  item: Connection;
  onDisconnect: (item: Connection) => Promise<void>;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <li className={styles.connection} data-state={item.state}>
      <div className={styles.connectionText}>
        <strong>{item.label}</strong>
        {item.detail || item.words ? (
          <span>{[item.detail, item.words].filter(Boolean).join(" · ")}</span>
        ) : null}
        {item.fix ? (
          <Link
            data-sx-feature="settings_connected_apps_how_to_fix"
            className={styles.fixLink}
            href={item.fix}
          >
            How to fix
          </Link>
        ) : null}
      </div>
      {item.disconnect ? (
        <Button
          data-sx-feature="settings_connected_apps_disconnect"
          variant="ghost"
          disabled={busy}
          onClick={async () => {
            if (!confirming) {
              setConfirming(true);
              return;
            }
            setBusy(true);
            await onDisconnect(item);
            setBusy(false);
            setConfirming(false);
          }}
        >
          {busy
            ? "Disconnecting…"
            : confirming
              ? `Disconnect ${item.label}?`
              : "Disconnect"}
        </Button>
      ) : null}
    </li>
  );
}

/** Why an app can't do its whole job yet, each with the one thing to do now. */
export function Blockers({ blockers }: { blockers: Blocker[] }) {
  if (!blockers.length) return null;
  return (
    <section className={styles.sheetPart} aria-label="Not working fully yet">
      <h3>Not working fully yet</h3>
      <ul className={styles.blockers}>
        {blockers.map((item) => (
          <li key={item.reason}>
            <p className={styles.blockerReason}>{item.reason}</p>
            <p className={styles.blockerFix}>{item.fix}</p>
            {item.page && item.action ? (
              <Link
                data-sx-feature="settings_apps_blocker_open"
                href={item.page}
                className={styles.more}
              >
                {item.action} ›
              </Link>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={styles.fact}>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function ManageSheet({
  open,
  app,
  mode,
  offer,
  result,
  workspace,
  onClose,
  onRun,
  onDismiss,
  onChanged,
}: {
  open: boolean;
  app: AppHealth;
  mode: "manage" | "test";
  offer?: TestOffer;
  result: Running | undefined;
  workspace: string | null;
  onClose: () => void;
  onRun: (offer: TestOffer, body: Record<string, unknown>) => void;
  onDismiss: () => void;
  onChanged: () => void;
}) {
  const desk = useDesk();
  const status = STATUS[app.state];
  const more = MORE[app.app];
  // A phone's row has room for one action, so every test is in here too.
  const offers =
    mode === "test" && offer
      ? [offer]
      : app.tests.filter(
          (item) =>
            item.needs.length ||
            item.confirm ||
            (!desk && app.state !== "not_set_up"),
        );
  const guided = mode === "manage" && GUIDED.has(app.app);
  const runsIn =
    offers.length && workspace ? (
      <p className={styles.runsIn}>
        Runs in <strong>{workspace}</strong>, with its own Pages, numbers and
        leads.
      </p>
    ) : null;
  const tests = offers.map((item) => (
    <section
      key={item.kind}
      className={styles.sheetPart}
      aria-label={item.label}
    >
      {mode === "manage" && !guided ? <h3>{item.label}</h3> : null}
      <TestForm
        app={app}
        offer={item}
        running={result?.status === "waiting"}
        onRun={(body) => onRun(item, body)}
      />
    </section>
  ));
  const outcome =
    result && (mode === "test" || offers.length) ? (
      <Outcome result={result} onDismiss={onDismiss} />
    ) : null;
  async function drop(item: Connection) {
    try {
      await disconnect(item.disconnect!);
      notify({
        id: `connected-app-${app.app}`,
        tone: "success",
        title: `${item.label} disconnected`,
        message: `${app.name} no longer reaches Sales XRay from it.`,
        timeout: 6000,
      });
      onChanged();
    } catch (error) {
      notify({
        id: `connected-app-${app.app}`,
        tone: "error",
        title: `${item.label} wasn’t disconnected`,
        message:
          error instanceof AppsError
            ? error.message
            : "Check your connection and try again.",
      });
    }
  }
  return (
    <Sheet
      data-sx-feature="settings_connected_apps_sheet"
      open={open}
      title={
        mode === "test" && offer ? `${offer.label} · ${app.name}` : app.name
      }
      lead={<BrandTile {...LOGOS[app.app]} size={36} />}
      onClose={onClose}
    >
      {guided ? (
        <MetaSetup
          app={app}
          passed={result?.status === "passed"}
          onConnect={() => connectApp(app)}
          onChanged={onChanged}
          test={
            <>
              {runsIn}
              {tests}
              {outcome}
            </>
          }
        />
      ) : null}
      {mode === "manage" && !guided ? (
        <>
          <div className={styles.sheetStatus}>
            <Badge tone={status.tone}>{status.label}</Badge>
            <span>{app.words}</span>
          </div>
          {app.lastError ? (
            <p className={styles.problem}>
              {app.lastError.words}
              {ago(app.lastError.at) ? (
                <em> · {ago(app.lastError.at)}</em>
              ) : null}
            </p>
          ) : null}
          <Blockers blockers={app.blockers} />
          <dl className={styles.facts}>
            {app.lastEvent ? (
              <Fact label="Last activity">
                {app.lastEvent.words} · {ago(app.lastEvent.at)}
              </Fact>
            ) : null}
            {app.lastDeliveryAt ? (
              <Fact label="Last delivery">{ago(app.lastDeliveryAt)}</Fact>
            ) : null}
            {app.nextPullAt ? (
              <Fact label="Next check">{ago(app.nextPullAt)}</Fact>
            ) : null}
          </dl>
          {app.connections.length ? (
            <section className={styles.sheetPart} aria-label="Connected">
              <h3>Connected</h3>
              <ul className={styles.connections}>
                {app.connections.map((item) => (
                  <ConnectionRow
                    key={item.id}
                    item={item}
                    onDisconnect={drop}
                  />
                ))}
              </ul>
            </section>
          ) : null}
          {app.connect ? (
            <div>
              <Button
                data-sx-feature={
                  app.app === "whatsapp"
                    ? "settings_whatsapp_connect"
                    : "settings_apps_connect"
                }
                data-sx-value={controlChoiceValue(
                  [
                    "meta_leads",
                    "whatsapp",
                    "messenger",
                    "instagram",
                    "google_ads",
                    "phone_calls",
                    "webhook_sources",
                    "ai_replies",
                    "lead_stages",
                  ],
                  app.app,
                )}
                onClick={() => connectApp(app)}
              >
                <PlugZap size={15} aria-hidden="true" />
                {app.connections.length ? "Connect another" : "Connect"}
              </Button>
            </div>
          ) : null}
        </>
      ) : null}
      {guided ? null : (
        <>
          {runsIn}
          {tests}
          {outcome}
        </>
      )}
      {mode === "manage" && app.app === "whatsapp" ? (
        <section className={styles.sheetPart} aria-label="WhatsApp settings">
          <IntegrationsPanel parts={["whatsapp"]} />
        </section>
      ) : null}
      {mode === "manage" &&
      (app.app === "messenger" || app.app === "instagram") ? (
        <section
          className={styles.sheetPart}
          aria-label="Messenger and Instagram settings"
        >
          <IntegrationsPanel parts={["social"]} />
        </section>
      ) : null}
      {mode === "manage" && more ? (
        <Link
          data-sx-feature="settings_apps_help_open"
          href={more.href}
          className={styles.more}
        >
          {more.label} ›
        </Link>
      ) : null}
    </Sheet>
  );
}

/** A phone's first row: the app that can't do its whole job, and its fix. */
function FixFirst({ app }: { app: AppHealth }) {
  const href = appHref(app.app);
  if (!href) return null;
  return (
    <Link
      data-sx-feature="settings_connected_apps_fix_first"
      href={href}
      className={styles.fixFirst}
    >
      <BrandTile {...LOGOS[app.app]} size={44} />
      <span>
        <strong>{app.name}</strong>
        <small>
          {app.state === "problem" ? cardWords(app) : app.blockers[0].short}
        </small>
      </span>
      <b>Fix</b>
    </Link>
  );
}

export function ConnectedApps({
  opens,
}: {
  /** The app whose sheet is open at first (its address, on a computer). */
  opens?: AppKey;
} = {}) {
  const desk = useDesk();
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [signIn, setSignIn] = useState<ConnectOption[]>([]);
  const [tests, setTests] = useState<Partial<Record<AppKey, Running>>>({});
  const [sheet, setSheet] = useState<SheetState>(
    opens ? { app: opens, mode: "manage" } : null,
  );
  // The last sheet's app stays drawn while the sheet slides away (ui/sheet).
  const [drawn, setDrawn] = useState<SheetState>(null);
  if (sheet && sheet !== drawn) setDrawn(sheet);
  const lastRead = useRef(0);
  // Which workspace these apps belong to: tests run there, so it is named.
  const [workspace, setWorkspace] = useState<string | null>(null);
  // Read once from the address; the chips render only after the apps load,
  // so the first paint never depends on it.
  const [show, setShow] = useState<Show | null>(readShow);
  const choose = (next: Show | null) => {
    setShow(next);
    const url = new URL(window.location.href);
    if (next) url.searchParams.set("show", next);
    else url.searchParams.delete("show");
    // Like a tab: Back leaves the page, not the filter.
    window.history.replaceState(window.history.state, "", url);
  };

  useEffect(() => {
    const controller = new AbortController();
    // Bug report #14 (25 Oct 2026: "this loading takes forever"): a read that
    // hangs gives up after 15 seconds and says so, with Try again.
    let late = false;
    const limit = window.setTimeout(() => {
      late = true;
      controller.abort();
    }, 14000);
    readHealth(controller.signal).then(
      (health) => {
        window.clearTimeout(limit);
        lastRead.current = Date.now();
        keepHealth(health);
        setLoaded({
          state: "ready",
          apps: health.apps,
          checkedAt: health.checkedAt,
        });
        setRefreshing(false);
      },
      (error: unknown) => {
        window.clearTimeout(limit);
        if (controller.signal.aborted && !late) return;
        setRefreshing(false);
        if (error instanceof AppsError && error.status === 403) {
          setLoaded({ state: "members" });
          return;
        }
        const message = late
          ? "Your apps took too long to answer. Try again."
          : error instanceof AppsError
            ? error.message
            : "Check your connection and try again.";
        notify({
          id: "connected-apps",
          tone: "error",
          title: "Connected apps didn’t load",
          message,
        });
        setLoaded((current) =>
          current.state === "ready" ? current : { state: "failed", message },
        );
      },
    );
    return () => {
      window.clearTimeout(limit);
      controller.abort();
    };
  }, [attempt]);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/v1/me/sign-in-methods", {
      credentials: "same-origin",
      cache: "no-store",
      signal: controller.signal,
      headers: { accept: "application/json" },
    })
      .then(async (response) =>
        response.ok ? parseSignInMethods(await response.json()) : null,
      )
      .then(
        (parsed) => setSignIn(parsed?.available ?? []),
        () => undefined,
      );
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    readSalesXrayWorkspaces(controller.signal).then(
      (choices) =>
        setWorkspace(
          choices.workspaces.find(
            (item) => item.tenant_id === choices.selected_tenant_id,
          )?.name ?? null,
        ),
      () => undefined,
    );
    return () => controller.abort();
  }, [attempt]);

  // Back from WhatsApp's or Messenger's sign-in in the phone's browser: the app
  // reopens this page with the hand-off, and the connect finishes here.
  const finished = (card: string) => (outcome: ConnectOutcome) => {
    const notice = appReturnNotice(outcomeSearch(card, outcome), card);
    if (notice) notify(notice);
    setAttempt((value) => value + 1);
  };
  useAppConnect("whatsapp", finished("whatsapp"));
  useAppConnect("messaging", finished("messenger"));

  // Back from a connect: say how it went once, then drop the query so a reload
  // doesn't say it again. The health read on mount shows the new state.
  useEffect(() => {
    let pending: string | null = null;
    try {
      pending = window.sessionStorage.getItem(PENDING_KEY);
      window.sessionStorage.removeItem(PENDING_KEY);
    } catch {
      pending = null;
    }
    const notice = appReturnNotice(window.location.search, pending);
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
  }, []);

  // Back from Meta or Google, or another tab: read again (at most every 30 s).
  useEffect(() => {
    const again = () => {
      if (
        document.visibilityState === "visible" &&
        Date.now() - lastRead.current > 30_000
      )
        setAttempt((value) => value + 1);
    };
    window.addEventListener("focus", again);
    document.addEventListener("visibilitychange", again);
    return () => {
      window.removeEventListener("focus", again);
      document.removeEventListener("visibilitychange", again);
    };
  }, []);

  // Tests that take a while are asked about every 2 s until they finish.
  useEffect(() => {
    const timers: ReturnType<typeof setTimeout>[] = [];
    const controller = new AbortController();
    for (const [key, result] of Object.entries(tests) as [AppKey, Running][]) {
      if (result.status !== "waiting" || !result.testId) continue;
      timers.push(
        setTimeout(() => {
          const polls = (result.polls ?? 0) + 1;
          followTest(result.testId!, controller.signal).then(
            (next) =>
              setTests((current) => ({
                ...current,
                [key]:
                  next.status === "waiting" && polls >= POLL_LIMIT
                    ? {
                        ...next,
                        status: "failed",
                        testId: null,
                        words:
                          "This is taking longer than usual. Check again in a few minutes.",
                      }
                    : { ...next, polls },
              })),
            () => {
              if (controller.signal.aborted) return;
              setTests((current) => ({
                ...current,
                [key]: {
                  ...result,
                  status: "failed",
                  testId: null,
                  words: "We lost track of this test. Try it again.",
                },
              }));
            },
          );
        }, POLL_MS),
      );
    }
    return () => {
      controller.abort();
      timers.forEach(clearTimeout);
    };
  }, [tests]);

  const run = useCallback(
    async (app: AppKey, body: Record<string, unknown>) => {
      // One result at a time: a new test replaces any other card's result.
      setTests({
        [app]: { testId: null, status: "waiting", words: "", steps: [] },
      });
      try {
        const result = await startTest(app, body);
        setTests((current) => ({ ...current, [app]: { ...result, polls: 0 } }));
      } catch (error) {
        setTests((current) => ({
          ...current,
          [app]: {
            testId: null,
            status: "failed",
            words:
              error instanceof AppsError
                ? error.message
                : "Check your connection and try again.",
            steps: [],
          },
        }));
      }
    },
    [],
  );

  const dismiss = (app: AppKey) =>
    setTests((current) => {
      const next = { ...current };
      delete next[app];
      return next;
    });

  if (loaded.state === "members")
    return (
      <Empty
        icon={Lock}
        title="Owners and admins connect apps"
        text="Ask an owner or admin of your organisation to connect lead ads, WhatsApp and the rest."
      />
    );

  const apps = loaded.state === "ready" ? loaded.apps : [];
  const counts: Record<Show, number> = { connected: 0, fix: 0, off: 0 };
  for (const app of apps) counts[showOf(app)] += 1;
  const shown = show ? counts[show] : apps.length;
  const open = drawn ? apps.find((app) => app.app === drawn.app) : undefined;
  // One solid green on the page (sx-redesign board 15): a Reconnect when an
  // app needs it, else the first app shown that can be connected.
  const offers = (app: AppHealth) =>
    app.state !== "ready" &&
    app.state !== "problem" &&
    app.state !== "off" &&
    app.state !== "not_set_up" &&
    !app.page &&
    Boolean(app.connect);
  const leadApp = apps.some(
    (app) => app.state === "problem" && app.connect && !app.page,
  )
    ? null
    : (GROUPS.flatMap((group) => group.apps)
        .map((key) => apps.find((app) => app.app === key))
        .find(
          (app): app is AppHealth =>
            app !== undefined && (!show || showOf(app) === show) && offers(app),
        )?.app ?? null);
  // A phone shows a chip only where it has apps, and none when one would hold
  // them all ("0 To fix" says nothing).
  const held = SHOWS.filter(
    (item) => desk || counts[item.key] || show === item.key,
  );
  const chips = desk || show || held.length > 1 ? held : [];
  const toFix = desk
    ? undefined
    : apps.find(
        (app) =>
          !app.page &&
          (app.state === "problem" ||
            (app.state === "ready" && app.blockers.length > 0)),
      );
  const checked = checkedWords(
    loaded.state === "ready" ? loaded.checkedAt : null,
  );

  return (
    <div className={styles.page}>
      <div className={styles.summary}>
        <div className={styles.summaryHead}>
          <div className={styles.summaryTitle}>
            <h2>{workspace ?? "Your apps"}</h2>
            {loaded.state === "ready" ? (
              <p>
                {show
                  ? `Showing ${shown} of ${apps.length} apps`
                  : `${apps.length} apps`}
                {refreshing
                  ? " · checking…"
                  : checked
                    ? ` · checked ${checked}`
                    : null}
              </p>
            ) : loaded.state === "failed" ? (
              <p>Your apps couldn’t be checked.</p>
            ) : (
              <Skeleton width={180} height={12} />
            )}
          </div>
          {/* A quiet refresh: an icon beside the name; when they were checked
              sits in the line under it. */}
          <Button
            data-sx-feature="settings_connected_apps_try_again"
            variant="ghost"
            className={styles.refresh}
            aria-label={
              loaded.state === "failed" ? "Try again" : "Check your apps again"
            }
            disabled={loaded.state === "loading" || refreshing}
            onClick={() => {
              setRefreshing(true);
              setAttempt((value) => value + 1);
            }}
          >
            {loaded.state === "failed" ? (
              <span className={styles.refreshLabel}>Try again</span>
            ) : (
              <span className={styles.hidden}>Check again</span>
            )}
            <RefreshCw
              size={16}
              aria-hidden="true"
              className={refreshing ? styles.spin : undefined}
            />
          </Button>
        </div>
        {loaded.state === "ready" && chips.length ? (
          // One row: at 320 px it scrolls inside itself, never wraps.
          <SideScroll chosen={show ?? ""}>
            <div role="group" aria-label="Show apps" className={styles.filters}>
              {chips
                // Its own row below already says the one to fix (a phone).
                .filter(
                  (item) =>
                    !toFix || item.tone !== "warn" || counts[item.key] > 1,
                )
                .map((item) => (
                  <button
                    data-sx-feature="settings_connected_apps_choose"
                    key={item.key}
                    type="button"
                    className={styles.filter}
                    data-tone={item.tone}
                    aria-pressed={show === item.key}
                    onClick={() => choose(show === item.key ? null : item.key)}
                  >
                    <span className={styles.dot} aria-hidden="true" />
                    {/* Keyed by its number, so a new count rolls in. */}
                    <strong key={counts[item.key]}>{counts[item.key]}</strong>
                    {item.label}
                  </button>
                ))}
            </div>
          </SideScroll>
        ) : null}
        {/* Only once the apps are in: the server renders without the
            address's filter, so the first paint must not depend on it. */}
        {loaded.state === "ready" && show ? (
          <button
            data-sx-feature="settings_connected_apps_show_all_apps"
            type="button"
            className={styles.showAll}
            onClick={() => choose(null)}
          >
            Show all {apps.length} apps
          </button>
        ) : null}
      </div>
      {toFix && !show ? <FixFirst app={toFix} /> : null}
      <div className={styles.groups} aria-busy={loaded.state === "loading"}>
        {/* Their names stand from the start, so the rows land in place. */}
        {loaded.state === "loading" && !desk
          ? GROUPS.map((group) => (
              <section key={group.title} className={styles.group}>
                <h3 className={styles.groupTitle}>{group.title}</h3>
                <PhoneRowsGhost rows={[group.apps.length]} />
              </section>
            ))
          : null}
        {loaded.state === "loading"
          ? desk &&
            SKELETON_GROUPS.map((size, group) => (
              <section key={group} className={styles.group} aria-hidden="true">
                <Skeleton width={110} height={12} />
                <div className={styles.grid}>
                  {Array.from({ length: size }, (_, index) => (
                    <CardSkeleton key={index} />
                  ))}
                </div>
              </section>
            ))
          : GROUPS.map((group) => {
              const members = group.apps
                .map((key) => apps.find((app) => app.app === key))
                .filter((app): app is AppHealth => app !== undefined)
                .filter((app) => !show || showOf(app) === show)
                // On a phone it stands at the top with its fix.
                .filter((app) => show || app !== toFix);
              return members.length ? (
                <section
                  key={group.title}
                  className={styles.group}
                  aria-label={group.title}
                >
                  <h3 className={styles.groupTitle}>{group.title}</h3>
                  <div className={styles.grid}>
                    {members.map((app) => (
                      <AppCard
                        key={app.app}
                        app={app}
                        lead={app.app === leadApp}
                        result={
                          sheet?.app === app.app ? undefined : tests[app.app]
                        }
                        onManage={() =>
                          setSheet({ app: app.app, mode: "manage" })
                        }
                        onTest={(offer) =>
                          offer.needs.length || offer.confirm
                            ? setSheet({ app: app.app, mode: "test", offer })
                            : void run(app.app, {})
                        }
                        onDismiss={() => dismiss(app.app)}
                      />
                    ))}
                    {/* Its own state and actions (Lead OS, 27 Oct 2026); the
                        chips don't count it, so a filter leaves it out. */}
                    {group.title === "Leads and ads" && !show ? (
                      <GoogleFilesCard />
                    ) : null}
                  </div>
                </section>
              ) : null;
            })}
        {loaded.state !== "loading" && signIn.length && !show ? (
          <section className={styles.group} aria-label="Sign-in">
            <h3 className={styles.groupTitle}>Sign-in</h3>
            <div className={styles.grid}>
              {signIn.map((option) => (
                <SignInCard key={option.kind} option={option} />
              ))}
            </div>
          </section>
        ) : null}
      </div>
      {open && drawn ? (
        <ManageSheet
          open={sheet !== null}
          app={open}
          mode={drawn.mode}
          offer={drawn.offer}
          result={tests[open.app]}
          workspace={workspace}
          onClose={() => setSheet(null)}
          onRun={(_, body) => void run(open.app, body)}
          onDismiss={() => dismiss(open.app)}
          onChanged={() => setAttempt((value) => value + 1)}
        />
      ) : null}
    </div>
  );
}
