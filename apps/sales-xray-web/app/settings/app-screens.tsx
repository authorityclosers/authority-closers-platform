"use client";

/**
 * Connected apps: each app is a screen of its own, and each of its parts a
 * screen inside it (owner, 18 Dec 2026, on the one long sheet: "so much
 * clutter"; picks from the Codex boards of that evening). A phone and a
 * computer have the same screens (23 Dec 2026).
 *
 * An app's screen answers one question first, does it work: the logo, what is
 * connected, one plain line and at most one filled button, the fix. Under it
 * the newest activity as numbers, then a row for each part. Disconnecting is
 * last and quiet, and says what stops before it does anything.
 */
import {
  CalendarClock,
  CheckCircle2,
  CircleOff,
  CirclePause,
  Clock,
  Hand,
  History,
  Info,
  Inbox,
  Layers,
  Link2,
  Lock,
  MessageCircleReply,
  MessageSquarePlus,
  Plus,
  RefreshCw,
  Send,
  ShieldCheck,
  Trash2,
  TriangleAlert,
  Unplug,
  UserRoundX,
  Users,
} from "lucide-react";
import Link from "next/link";
import {
  Fragment,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { BRANDS } from "../brands/brand-registry";
import { useAppConnect, type ConnectOutcome } from "../leads/app-connect";
import {
  keywordList,
  type CommentRule,
  type MessagingStatus,
  type SocialPage,
} from "../leads/social-client";
import { usePageSettings } from "../leads/social-settings";
import {
  waCall,
  type WaNumber,
  type WaStatus,
  type WaTemplate,
} from "../leads/whatsapp-client";
import { useDispatchPolicy } from "../leads/whatsapp-dispatch-policy";
import { ReachLine } from "../leads/whatsapp-reach";
import { useNotLeads } from "../leads/whatsapp-not-leads";
import {
  problem,
  QUALITY,
  readable,
  TEMPLATE_STATUS,
  useAutoReplies,
} from "../leads/whatsapp-settings";
import { notify } from "../notice-center";
import { BrandMark } from "../report-entities";
import { useDesk } from "../ui/desk";
import { Empty } from "../ui/kit";
import { Picker } from "../ui/picker";
import { appAt, appHref } from "./app-screen-links";
import {
  useHealth,
  useLeadPages,
  useMessaging,
  useWhatsApp,
} from "./apps-store";
import {
  appReturnNotice,
  cardWords,
  connectApp,
  LOGOS,
  MORE,
  Outcome,
  outcomeSearch,
  POLL_LIMIT,
  POLL_MS,
  RunsIn,
  TestForm,
  useWorkspaceName,
} from "./connected-apps";
import {
  ago,
  AppsError,
  disconnect,
  followTest,
  startTest,
  type AppHealth,
  type AppKey,
  type Connection,
  type TestOffer,
  type TestResult,
} from "./connected-apps-client";
import {
  checkPages,
  formsWords,
  LeadAccessHelp,
  pagesFrom,
} from "./meta-setup";
import {
  PhoneAction,
  PhoneChoice,
  PhoneFold,
  PhoneLink,
  PhoneRows,
  PhoneRowsGhost,
  RowsOnDesk,
} from "./phone-rows";
import { MissedLeads, MissedRow } from "./whatsapp-missed";
import styles from "./app-screens.module.css";

/* ---------- Small parts ---------- */

/** The app's own logo, bare and large; our own features get their icon. */
function Mark({ app }: { app: AppKey }) {
  const { brands, icon: Icon } = LOGOS[app];
  const marks = (brands ?? []).flatMap((key) => {
    const found = BRANDS.find((item) => item.key === key);
    // Instagram's colour file is a dark glyph: its own pink instead.
    return found
      ? [key === "instagram" ? { ...found, logo: false } : found]
      : [];
  });
  return (
    <span className={styles.mark} aria-hidden="true">
      {marks.length
        ? marks.map((mark) => (
            <BrandMark
              key={mark.key}
              brand={mark}
              size={marks.length > 1 ? 48 : 64}
            />
          ))
        : Icon && <Icon size={56} strokeWidth={1.6} />}
    </span>
  );
}

function Switch({
  label,
  checked,
  disabled = false,
  feature,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  feature: string;
  onChange: (on: boolean) => void;
}) {
  return (
    <input
      type="checkbox"
      role="switch"
      className={styles.switch}
      aria-label={label}
      checked={checked}
      disabled={disabled}
      data-sx-feature={feature}
      onChange={(event) => onChange(event.target.checked)}
    />
  );
}

/** Save and Discard stand over the tab bar while something is changed. */
function SaveDock({
  dirty,
  busy,
  ready = true,
  onSave,
  onDiscard,
}: {
  dirty: boolean;
  busy: boolean;
  ready?: boolean;
  onSave: () => void;
  onDiscard: () => void;
}) {
  if (!dirty) return null;
  return (
    <div className={styles.dock} data-notice-bar="">
      <button
        data-sx-feature="settings_app_discard"
        type="button"
        className={styles.plain}
        disabled={busy}
        onClick={onDiscard}
      >
        Discard
      </button>
      <button
        type="button"
        className={styles.primary}
        disabled={busy || !ready}
        aria-busy={busy || undefined}
        data-sx-feature="settings_app_save"
        onClick={onSave}
      >
        {busy ? "Saving…" : "Save"}
      </button>
    </div>
  );
}

/** A message as WhatsApp shows it, its blanks as chips. */
function Bubble({ text, named = false }: { text: string; named?: boolean }) {
  return (
    <p className={styles.bubble}>
      {text.split(/(\{\{\d+\}\})/).map((part, index) => {
        const blank = /^\{\{(\d+)\}\}$/.exec(part)?.[1];
        return blank ? (
          <span key={index} className={styles.blank}>
            {named && blank === "1" ? "Name" : blank}
          </span>
        ) : (
          part
        );
      })}
    </p>
  );
}

function Failed({ words, again }: { words: string; again: () => void }) {
  return (
    <div className={styles.failed} role="alert">
      <p>{words}</p>
      <button
        data-sx-feature="settings_app_try_again"
        type="button"
        className={styles.secondary}
        onClick={again}
      >
        Try again
      </button>
    </div>
  );
}

/* ---------- One app ---------- */

type Stat = { value: string; label: string };

/** When we look again. One whose time has passed is about to run. */
function nextCheck(at: string | null): string | null {
  const when = ago(at);
  return when && !when.startsWith("in ") ? "in a moment" : when;
}

function statsOf(app: AppHealth): Stat[] {
  const stats: Stat[] = [];
  const event = ago(app.lastEvent?.at ?? null);
  if (app.lastEvent && event)
    stats.push({ value: event, label: app.lastEvent.words });
  const delivery = ago(app.lastDeliveryAt);
  if (delivery) stats.push({ value: delivery, label: "Last delivery" });
  const next = nextCheck(app.nextPullAt);
  if (next && stats.length < 2)
    stats.push({ value: next, label: "Next check" });
  return stats;
}

/** When it last went wrong, beside what went wrong. */
function wentWrong(app: AppHealth): Stat[] {
  const at = app.state === "problem" ? ago(app.lastError?.at ?? null) : null;
  return at ? [{ value: at, label: "Went wrong" }] : [];
}

/** All that is known about when, a line each: a computer has the room. */
function factsOf(app: AppHealth): Stat[] {
  const facts: Stat[] = [];
  const add = (label: string, at: string | null) => {
    const value = ago(at);
    if (value) facts.push({ value, label });
  };
  if (app.lastEvent) add(app.lastEvent.words, app.lastEvent.at);
  // Most often what came in last is that delivery: said once.
  if (app.lastDeliveryAt !== app.lastEvent?.at)
    add("Last delivery", app.lastDeliveryAt);
  const next = nextCheck(app.nextPullAt);
  if (next) facts.push({ value: next, label: "Next check" });
  // Its own line says so while nothing is wrong.
  const reply =
    app.state === "problem"
      ? /Last automatic reply (.+?)\.?$/.exec(app.words)?.[1]
      : null;
  if (reply) facts.push({ value: reply, label: "Last automatic reply" });
  return [...facts, ...wentWrong(app)];
}

/**
 * The connections with a row of their own: several, or one to look at. A
 * computer says all of a single one in the head.
 */
const listed = (app: AppHealth, desk: boolean): Connection[] =>
  app.connections.filter(
    (item, _, all) => all.length > 1 || (!desk && (item.words || item.fix)),
  );

/**
 * What else is known of a number, a Page or a phone, for a computer. A WhatsApp
 * number's replies have a row of their own, and how good Meta finds the number
 * is said in words.
 */
function detailsOf(
  app: AppHealth,
  item: Connection,
): { words: string; tone?: string }[] {
  const parts = item.detail?.split(" · ") ?? [];
  // A Page's leads and forms stand beside it.
  if (app.app === "meta_leads") return [];
  if (app.app !== "whatsapp") return parts.map((words) => ({ words }));
  return parts
    .filter((part) => !/^(auto: .+|no automatic replies)$/.test(part))
    .map((part) => {
      const rating = /^quality (\w+)$/.exec(part)?.[1].toUpperCase();
      return (rating && QUALITY[rating]) || { words: part };
    });
}

/** A name in one piece as far as it goes: a long handle turns at its dots. */
const turning = (name: string): ReactNode[] =>
  (name.match(/[^._@-]*[._@-]?/g) ?? [])
    .filter(Boolean)
    .flatMap((part, index) => (index ? [<wbr key={index} />, part] : [part]));

function Hero({
  app,
  words,
  action,
  stats = [],
}: {
  app: AppHealth;
  words?: string;
  /** Instead of the button the app's state asks for. */
  action?: ReactNode;
  stats?: Stat[];
}) {
  const desk = useDesk();
  const blocker = app.blockers[0];
  const wrong = app.state === "problem" || Boolean(blocker);
  const good = app.state === "ready" && !blocker;
  const line =
    words ??
    (app.state === "problem" || !blocker ? cardWords(app) : blocker.short);
  const one = app.connections.length === 1 ? app.connections[0] : null;
  const known = desk && one ? detailsOf(app, one) : [];
  const said = desk && one?.words !== line ? one?.words : null;
  // We connect a company's own number with them: its words say to message us.
  const assisted =
    desk &&
    app.app === "whatsapp" &&
    app.state === "not_connected" &&
    !app.connect;
  const button =
    action !== undefined ? (
      action
    ) : app.state === "not_set_up" || assisted ? (
      <a
        data-sx-feature="settings_app_ask_us"
        className={styles.primary}
        href={`mailto:support@authorityclosers.com?subject=${encodeURIComponent(
          `Please ${assisted ? "connect" : "switch on"} ${app.name}`,
        )}`}
      >
        Ask us
      </a>
    ) : app.state === "problem" && app.connect ? (
      <button
        type="button"
        className={styles.primary}
        data-sx-feature="settings_app_connect"
        onClick={() => connectApp(app)}
      >
        Connect again
      </button>
    ) : blocker?.page?.startsWith("https://") && blocker.action ? (
      <a
        data-sx-feature="settings_app_blocker_open"
        className={styles.primary}
        href={blocker.page}
        target="_blank"
        rel="noopener noreferrer"
      >
        {blocker.action}
      </a>
    ) : blocker?.page && blocker.action ? (
      <Link
        data-sx-feature="settings_app_blocker_open"
        className={styles.primary}
        href={blocker.page}
      >
        {blocker.action}
      </Link>
    ) : app.state === "not_connected" && app.connect ? (
      <button
        type="button"
        className={styles.primary}
        data-sx-feature="settings_app_connect"
        onClick={() => connectApp(app)}
      >
        Connect
      </button>
    ) : desk && one?.fix ? (
      <Link
        data-sx-feature="settings_app_fix"
        className={styles.primary}
        href={one.fix}
      >
        Fix
      </Link>
    ) : null;
  return (
    <header className={styles.hero} data-state={app.state}>
      <Mark app={app.app} />
      {one ? (
        <p className={styles.who}>{desk ? turning(one.label) : one.label}</p>
      ) : null}
      {known.length ? (
        <p className={styles.known}>
          {known.map((part, index) => (
            <Fragment key={part.words}>
              {index ? " · " : null}
              <span data-tone={part.tone}>{part.words}</span>
            </Fragment>
          ))}
        </p>
      ) : null}
      {said ? <p className={styles.known}>{said}</p> : null}
      <p
        className={styles.state}
        data-tone={wrong ? "warn" : good ? "good" : undefined}
      >
        {wrong ? (
          <TriangleAlert size={18} aria-hidden="true" />
        ) : good ? (
          <CheckCircle2 size={18} aria-hidden="true" />
        ) : null}
        {line}
      </p>
      {button}
      {stats.length ? (
        <dl className={styles.stats}>
          {stats.map((stat) => (
            <div key={stat.label}>
              <dd>{stat.value}</dd>
              <dt>{stat.label}</dt>
            </div>
          ))}
        </dl>
      ) : null}
    </header>
  );
}

/** Why it can't do its whole job yet, and what to do about each. */
function WhatToDo({ app }: { app: AppHealth }) {
  const desk = useDesk();
  if (!app.blockers.length) return null;
  // The first one's button is the head's, unless that one connects again.
  const leads = desk && app.state === "problem" && app.connect ? 0 : 1;
  return (
    <PhoneRows name="What to do">
      {app.blockers.map((item, index) => (
        <PhoneFold
          key={item.reason}
          icon={Info}
          tone="problem"
          title={index ? item.short : "What to do"}
          startsOpen={desk}
        >
          <div className={styles.why}>
            <p>{item.reason}</p>
            <p>{item.fix}</p>
            {item.page && item.action && index >= leads ? (
              <Link
                data-sx-feature="settings_app_blocker_open"
                className={styles.textLink}
                href={item.page}
              >
                {item.action}
              </Link>
            ) : null}
          </div>
        </PhoneFold>
      ))}
    </PhoneRows>
  );
}

/** More than one Page or number, or one that needs a look. */
function Connections({ app }: { app: AppHealth }) {
  const desk = useDesk();
  const items = listed(app, desk);
  if (!items.length) return null;
  const about = (item: Connection) =>
    desk
      ? detailsOf(app, item)
          .map((part) => part.words)
          .join(" · ")
      : item.detail;
  return (
    // The head counts them; without a heading the two columns start as one.
    <PhoneRows name="Connected" label={desk ? undefined : "Connected"}>
      {items.map((item) => (
        <PhoneLink
          key={item.id}
          icon={Link2}
          tone={item.state === "problem" ? "problem" : "company"}
          title={item.label}
          sub={[about(item), item.words].filter(Boolean).join(" · ") || null}
          value={item.fix ? "Fix" : null}
          href={item.fix ?? undefined}
        />
      ))}
    </PhoneRows>
  );
}

function Disconnect({ app, onGone }: { app: AppHealth; onGone: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const items = app.connections.filter((item) => item.disconnect);
  if (!items.length) return null;
  const drop = async (item: Connection) => {
    setBusy(item.id);
    try {
      await disconnect(item.disconnect!);
      notify({
        id: `connected-app-${app.app}`,
        tone: "success",
        title: `${item.label} disconnected`,
        message: `${app.name} no longer reaches Sales XRay from it.`,
        timeout: 6000,
      });
      onGone();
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
    } finally {
      setBusy(null);
    }
  };
  return (
    <PhoneRows name="Disconnect">
      {items.map((item) => (
        <PhoneFold
          key={item.id}
          icon={Unplug}
          tone="problem"
          title={
            <span className={styles.danger}>
              {items.length > 1 ? `Disconnect ${item.label}` : "Disconnect"}
            </span>
          }
        >
          <div className={styles.why}>
            <p>
              {item.label} stops reaching Sales XRay. Your leads and their
              history stay.
            </p>
            <button
              type="button"
              className={styles.dangerButton}
              disabled={busy !== null}
              data-sx-feature="settings_app_disconnect"
              onClick={() => void drop(item)}
            >
              {busy === item.id ? "Disconnecting…" : "Disconnect now"}
            </button>
          </div>
        </PhoneFold>
      ))}
    </PhoneRows>
  );
}

/** A test that needs a phone, a form or a yes before it runs. */
const asks = (offer: TestOffer) =>
  offer.needs.length > 0 || Boolean(offer.confirm);

/**
 * Its tests. A phone has them on a screen of their own; on a computer a check
 * that asks nothing runs from its row, and how it went stands under it.
 */
function TestRows({ app }: { app: AppHealth }) {
  const desk = useDesk();
  const { result, run, clear } = useAppTest(app.app);
  if (!app.tests.length || app.state === "not_set_up") return null;
  const check = desk ? app.tests.find((offer) => !asks(offer)) : undefined;
  const rest = app.tests.filter((offer) => offer !== check);
  return (
    <>
      {check ? (
        <PhoneAction
          icon={Send}
          tone="leads"
          title={check.label}
          busy={result?.status === "waiting"}
          feature="settings_app_check"
          onTap={() => void run({})}
        />
      ) : null}
      {check && result ? (
        <li className={styles.result}>
          <Outcome result={result} onDismiss={clear} />
        </li>
      ) : null}
      {rest.length ? (
        <PhoneLink
          icon={Send}
          tone="leads"
          title={rest.length > 1 ? "Send a test" : rest[0].label}
          href={`${appHref(app.app)}/test`}
        />
      ) : null}
    </>
  );
}

const anotherRow = (app: AppHealth, title: string) =>
  app.connect && app.connections.length ? (
    <PhoneAction
      key="another"
      icon={Plus}
      title={title}
      feature="settings_app_connect"
      onTap={() => connectApp(app)}
    />
  ) : null;

function moreRow(app: AppHealth) {
  const more = MORE[app.app];
  return more ? (
    <PhoneLink key="more" icon={Layers} title={more.label} href={more.href} />
  ) : null;
}

/** "First reply, After hours", or Off. */
function repliesWords(rules: {
  firstReply: { on: boolean };
  outOfHours: { on: boolean };
}): string {
  const on = [
    rules.firstReply.on ? "First reply" : null,
    rules.outOfHours.on ? "After hours" : null,
  ].filter(Boolean);
  return on.join(", ") || "Off";
}

const SENDING: Record<string, string> = {
  MANUAL_ONLY: "Only what people send",
  DRY_RUN: "Nobody, test only",
  ALLOWLIST_ONLY: "Test phones only",
  LIVE: "Everyone",
};

function sendingWords(number: WaNumber | undefined): string | null {
  const policy = number?.dispatchPolicy;
  if (!policy?.enforced) return null;
  if (policy.globalStop || policy.paused) return "Paused";
  return policy.mode ? SENDING[policy.mode] : "Paused";
}

function WhatsAppParts({ app }: { app: AppHealth }) {
  const { value: status } = useWhatsApp();
  const desk = useDesk();
  if (!status) return <PhoneRowsGhost rows={[5]} />;
  if (!status.numbers.length) return null;
  const [number] = status.numbers;
  const approved = status.templates.filter(
    (item) => item.status === "APPROVED",
  ).length;
  const at = appHref("whatsapp");
  const rows = (
    <PhoneRows name="WhatsApp settings">
      <PhoneLink
        icon={MessageCircleReply}
        tone="leads"
        title="Automatic replies"
        sub={
          number.blocks?.length
            ? "On, but not going out"
            : repliesWords(number.autoReplies)
        }
        href={`${at}/replies`}
      />
      <PhoneLink
        icon={Layers}
        tone="company"
        title="Message templates"
        sub={approved ? `${approved} approved` : "None approved yet"}
        href={`${at}/templates`}
      />
      <TestRows app={app} />
      <PhoneLink
        icon={ShieldCheck}
        tone="calls"
        title="Who can get messages"
        sub={sendingWords(number)}
        href={`${at}/sending`}
      />
      <PhoneLink icon={UserRoundX} title="Not leads" href={`${at}/not-leads`} />
      {anotherRow(app, "Connect another number")}
    </PhoneRows>
  );
  return desk ? (
    <>
      {rows}
      <p className={styles.quiet}>
        Meta bills your business for its messages; Sales XRay adds nothing.
      </p>
    </>
  ) : (
    rows
  );
}

/** One Page's Messenger or Instagram: on or off, and its parts. */
function ChatPage({
  app,
  page,
  named,
  onSaved,
}: {
  app: AppHealth;
  page: SocialPage;
  named: boolean;
  onSaved: (status: MessagingStatus) => void;
}) {
  const { form, change, dirty, saving, save, discard } = usePageSettings(
    page,
    onSaved,
  );
  const instagram = app.app === "instagram";
  const at = appHref(app.app);
  const rules = form.comments.length;
  return (
    <>
      <PhoneRows label={named ? page.pageName : undefined} name={page.pageName}>
        {instagram && !page.hasInstagram ? (
          <PhoneLink
            icon={Inbox}
            title="No Instagram account linked"
            sub="Link one to this Page in Meta, then connect again."
          />
        ) : (
          <PhoneFold
            icon={Inbox}
            tone="leads"
            title="Messages in Chats"
            control={
              <Switch
                label="Messages in Chats"
                feature="settings_social_channel"
                checked={instagram ? form.instagram : form.messenger}
                onChange={(on) =>
                  change(
                    instagram
                      ? { ...form, instagram: on }
                      : { ...form, messenger: on },
                  )
                }
              />
            }
          />
        )}
        <PhoneLink
          icon={MessageCircleReply}
          tone="company"
          title="Automatic replies"
          sub={repliesWords(page.settings)}
          href={`${at}/replies`}
        />
        <PhoneLink
          icon={MessageSquarePlus}
          tone="calls"
          title="Comments to messages"
          sub={
            rules ? `${rules} rule${rules === 1 ? "" : "s"}` : "No rules yet"
          }
          href={`${at}/comments`}
        />
      </PhoneRows>
      {instagram && page.hasInstagram ? (
        <PhoneRows name="Instagram’s own setting">
          <PhoneFold icon={Info} title="Messages not arriving?">
            <p className={styles.why}>
              In Instagram, open Settings, Messages and story replies, Message
              controls, Connected tools, and turn on Allow access to messages.
            </p>
          </PhoneFold>
        </PhoneRows>
      ) : null}
      <SaveDock
        dirty={dirty}
        busy={saving}
        onSave={() => void save()}
        onDiscard={discard}
      />
    </>
  );
}

function ChatParts({ app }: { app: AppHealth }) {
  const { value: status, set } = useMessaging();
  if (!status) return <PhoneRowsGhost rows={[3]} />;
  return (
    <>
      {status.accounts.map((page) => (
        <ChatPage
          key={page.id}
          app={app}
          page={page}
          named={status.accounts.length > 1}
          onSaved={set}
        />
      ))}
      <PhoneRows name="More">
        <TestRows app={app} />
        {anotherRow(app, "Connect another Page")}
      </PhoneRows>
    </>
  );
}

const STEPS = [
  {
    title: "Sign in with Facebook",
    sub: "Tick every Page your lead ads run on.",
  },
  {
    title: "Choose the Pages that bring leads",
    sub: "New leads come in from when each is turned on.",
  },
  {
    title: "Send a test lead, if you like",
    sub: "It is marked as a test and stays out of your reports.",
  },
];

/** What connecting asks, before the trip to Facebook. */
function Steps() {
  return (
    <PhoneRows name="Set up lead ads">
      {STEPS.map((step, index) => (
        <PhoneLink
          key={step.title}
          compact
          face={
            <span className={styles.step} aria-hidden="true">
              {index + 1}
            </span>
          }
          title={step.title}
          sub={step.sub}
        />
      ))}
    </PhoneRows>
  );
}

function LeadAds({
  app,
  again,
  children,
}: {
  app: AppHealth;
  again: () => void;
  /** What stands last (Disconnect). */
  children: ReactNode;
}) {
  const { value: read, failed, again: readPages } = useLeadPages();
  const desk = useDesk();
  const [checking, setChecking] = useState(false);
  const pages = (read ?? pagesFrom(app)).filter((page) => !page.removed);
  const on = pages.filter((page) => page.active);
  const wrong = on.filter((page) => page.problem);
  const closed = wrong.some((page) => page.problem?.kind === "lead_access");
  const received = on.reduce((sum, page) => sum + page.received, 0);
  const last = ago(app.lastEvent?.at ?? null);
  const stats: Stat[] = on.length
    ? [
        ...(read ? [{ value: String(received), label: "Leads so far" }] : []),
        ...(last ? [{ value: last, label: "Last lead" }] : []),
        ...(desk ? wentWrong(app) : []),
      ]
    : [];
  const check = async () => {
    setChecking(true);
    if (await checkPages(on)) {
      again();
      readPages();
    }
    setChecking(false);
  };
  return (
    <>
      <Hero
        app={app}
        stats={stats}
        {...(pages.length && !on.length
          ? {
              words: "Connected. Turn on the Pages that bring leads.",
              action: (
                <Link
                  data-sx-feature="settings_leadads_choose_pages"
                  className={styles.primary}
                  href="/settings/sources"
                >
                  Choose Pages
                </Link>
              ),
            }
          : {})}
      />
      <Parts>
        <WhatToDo app={app} />
        {closed ? (
          <PhoneRows name="Allow Sales XRay in Meta">
            <PhoneFold
              icon={ShieldCheck}
              tone="problem"
              title="Allow Sales XRay in Meta"
              sub={wrong.map((page) => page.name).join(", ")}
              startsOpen={desk}
            >
              <div className={styles.why}>
                <LeadAccessHelp plain={desk} />
              </div>
            </PhoneFold>
          </PhoneRows>
        ) : null}
        {pages.length ? (
          <PhoneRows name="Lead ads settings">
            <PhoneLink
              icon={Layers}
              tone="company"
              title="Pages and forms"
              sub={
                on.length !== 1
                  ? `${on.length} of ${pages.length} Pages on`
                  : desk && read
                    ? formsWords(on[0])
                    : on[0].name
              }
              href="/settings/sources"
            />
            {on.length ? (
              <PhoneAction
                icon={RefreshCw}
                tone="calls"
                title={checking ? "Checking…" : "Check for new leads now"}
                sub={
                  nextCheck(app.nextPullAt)
                    ? `Next check ${nextCheck(app.nextPullAt)}`
                    : "Checked every 10 minutes"
                }
                busy={checking}
                feature="settings_leadads_check"
                onTap={() => void check()}
              />
            ) : null}
            {on.length ? <TestRows app={app} /> : null}
            <PhoneLink
              icon={History}
              title="Older leads and ad spend"
              href="/settings/sources"
            />
            {anotherRow(app, "Connect another Page")}
          </PhoneRows>
        ) : desk && app.connect ? (
          read || failed ? (
            <Steps />
          ) : (
            <PhoneRowsGhost rows={[3]} />
          )
        ) : null}
        {children}
      </Parts>
    </>
  );
}

/** Everything under an app's head; beside it on a computer. */
function Parts({ children }: { children: ReactNode }) {
  return <div className={styles.parts}>{children}</div>;
}

function OneApp({ app, again }: { app: AppHealth; again: () => void }) {
  const desk = useDesk();
  const chat = app.app === "messenger" || app.app === "instagram";
  const on = app.state === "ready" || app.state === "problem";
  const last = <Disconnect app={app} onGone={again} />;
  if (app.app === "meta_leads")
    return (
      <div className={`${styles.screen} ${styles.app}`}>
        <LeadAds app={app} again={again}>
          {last}
        </LeadAds>
      </div>
    );
  return (
    // Not connected yet: the little there is stands in one column.
    <div
      className={`${styles.screen} ${styles.app}`}
      data-alone={on ? undefined : ""}
    >
      <Hero app={app} stats={desk ? factsOf(app) : on ? statsOf(app) : []} />
      <Parts>
        <WhatToDo app={app} />
        <Connections app={app} />
        {app.app === "whatsapp" ? (
          app.connections.length ? (
            <WhatsAppParts app={app} />
          ) : null
        ) : chat ? (
          app.connections.length ? (
            <ChatParts app={app} />
          ) : null
        ) : (
          <PhoneRows name={`${app.name} settings`}>
            {moreRow(app)}
            <TestRows app={app} />
            {anotherRow(app, "Connect another")}
          </PhoneRows>
        )}
        {last}
      </Parts>
    </div>
  );
}

/* ---------- A test ---------- */

const pause = (signal: AbortSignal) =>
  new Promise<void>((done) => {
    const timer = window.setTimeout(done, POLL_MS);
    signal.addEventListener("abort", () => {
      window.clearTimeout(timer);
      done();
    });
  });

function useAppTest(app: AppKey) {
  const [result, setResult] = useState<TestResult>();
  const live = useRef<AbortController | null>(null);
  useEffect(() => () => live.current?.abort(), []);
  const run = async (body: Record<string, unknown>) => {
    live.current?.abort();
    const controller = new AbortController();
    live.current = controller;
    const { signal } = controller;
    const show = (next: TestResult) => {
      if (!signal.aborted) setResult(next);
    };
    const failed = (words: string) =>
      show({ testId: null, status: "failed", words, steps: [] });
    show({ testId: null, status: "waiting", words: "", steps: [] });
    let next: TestResult;
    try {
      next = await startTest(app, body);
    } catch (error) {
      failed(
        error instanceof AppsError
          ? error.message
          : "Check your connection and try again.",
      );
      return;
    }
    show(next);
    for (let polls = 0; next.status === "waiting" && next.testId; polls += 1) {
      if (polls >= POLL_LIMIT) {
        failed(
          "This is taking longer than usual. Check again in a few minutes.",
        );
        return;
      }
      await pause(signal);
      if (signal.aborted) return;
      try {
        next = await followTest(next.testId, signal);
      } catch {
        failed("We lost track of this test. Try it again.");
        return;
      }
      show(next);
    }
  };
  return { result, run, clear: () => setResult(undefined) };
}

/** The workspace a test runs in; only a computer reads and shows it. */
function RunsHere() {
  return <RunsIn workspace={useWorkspaceName()} />;
}

function AppTest({ app }: { app: AppHealth }) {
  const { result, run, clear } = useAppTest(app.app);
  const desk = useDesk();
  if (!app.tests.length)
    return (
      <p className={styles.quiet}>
        Connect {app.name} first, then test it here.
      </p>
    );
  // A computer runs the check that asks nothing from the app's own screen.
  const asking = desk ? app.tests.filter(asks) : [];
  const offers = asking.length ? asking : app.tests;
  return (
    <div className={styles.screen}>
      {offers.map((offer) => (
        <section
          key={offer.kind}
          className={styles.form}
          data-card=""
          aria-label={offer.label}
        >
          {offers.length > 1 ? <h2>{offer.label}</h2> : null}
          <TestForm
            app={app}
            offer={offer}
            running={result?.status === "waiting"}
            onRun={(body) => void run(body)}
          />
        </section>
      ))}
      {result ? <Outcome result={result} onDismiss={clear} /> : null}
      {desk ? <RunsHere /> : null}
    </div>
  );
}

/* ---------- WhatsApp's parts ---------- */

/** Every number in turn; its own number says which, when there are several. */
function EachNumber({
  children,
}: {
  children: (
    number: WaNumber,
    status: WaStatus,
    set: (next: WaStatus) => void,
  ) => ReactNode;
}) {
  const { value: status, failed, again, set } = useWhatsApp();
  if (!status)
    return failed ? (
      <Failed words={failed} again={again} />
    ) : (
      <PhoneRowsGhost rows={[3, 2]} label="Loading WhatsApp" />
    );
  if (!status.numbers.length)
    return <p className={styles.quiet}>Connect your WhatsApp number first.</p>;
  return (
    <div className={styles.screen}>
      {status.numbers.map((number) => (
        <section key={number.id} className={styles.screen}>
          {status.numbers.length > 1 ? (
            <h2 className={styles.which}>{number.displayNumber}</h2>
          ) : null}
          {children(number, status, set)}
        </section>
      ))}
    </div>
  );
}

function WhatsAppReplies({
  number,
  templates,
  onSaved,
}: {
  number: WaNumber;
  templates: WaTemplate[];
  onSaved: (next: WaStatus) => void;
}) {
  const { rules, change, dirty, busy, save, discard } = useAutoReplies(
    number,
    onSaved,
  );
  const first = rules.firstReply;
  const late = rules.outOfHours;
  const every = first.who === "every_lead";
  const approved = templates.filter((item) => item.status === "APPROVED");
  const picked = approved.find(
    (item) => item.name === first.template && item.language === first.language,
  );
  return (
    <>
      <ReachLine number={number} here={`${appHref("whatsapp")}/replies`} />
      <MissedRow number={number} />
      <PhoneRows name="First reply">
        <PhoneFold
          icon={Hand}
          tone="leads"
          title="Greet new leads at once"
          open={first.on}
          control={
            <Switch
              label="Greet new leads at once"
              feature="settings_whatsapp_first_reply"
              checked={first.on}
              onChange={(on) =>
                change({ ...rules, firstReply: { ...first, on } })
              }
            />
          }
        >
          <div className={styles.inside}>
            {picked ? <Bubble text={picked.text} named /> : null}
            <label className={styles.field}>
              <span>Message</span>
              <Picker
                data-sx-feature="settings_app_reply_template"
                title="Approved message"
                value={
                  first.template ? `${first.template}|${first.language}` : null
                }
                placeholder={
                  approved.length
                    ? "Pick an approved message"
                    : "No approved message yet"
                }
                disabled={!approved.length}
                options={approved.map((item) => ({
                  key: `${item.name}|${item.language}`,
                  label: `${readable(item.name)} (${item.language})`,
                }))}
                onChange={(key) => {
                  const [template, language] = (key ?? "").split("|");
                  change({
                    ...rules,
                    firstReply: { ...first, template, language },
                  });
                }}
              />
            </label>
            <label className={styles.field}>
              <span>Who gets it</span>
              <Picker
                data-sx-feature="settings_app_reply_who"
                title="Who gets it"
                value={every ? "every_lead" : "form_yes"}
                options={[
                  { key: "every_lead", label: "Every new lead" },
                  { key: "form_yes", label: "Ad leads who said yes" },
                ]}
                onChange={(key) =>
                  change({
                    ...rules,
                    firstReply: {
                      ...first,
                      who: key === "every_lead" ? "every_lead" : "form_yes",
                    },
                  })
                }
              />
              <small>
                {every
                  ? "From forms, ads, your website or added by hand. Never file imports."
                  : "Only people whose lead form said yes to WhatsApp."}
              </small>
            </label>
            {every ? (
              <label className={styles.agree}>
                <span>
                  They agreed to hear from us on WhatsApp
                  <small>WhatsApp allows a first message only then.</small>
                </span>
                <Switch
                  label="They agreed to hear from us on WhatsApp"
                  feature="settings_whatsapp_agreed"
                  checked={Boolean(first.agreed)}
                  onChange={(agreed) =>
                    change({ ...rules, firstReply: { ...first, agreed } })
                  }
                />
              </label>
            ) : (
              <label className={styles.field}>
                <span>The WhatsApp question on your form</span>
                <input
                  data-sx-feature="settings_app_reply_form_question"
                  value={first.consentQuestion ?? ""}
                  maxLength={200}
                  placeholder="Can we message you on WhatsApp?"
                  onChange={(event) =>
                    change({
                      ...rules,
                      firstReply: {
                        ...first,
                        consentQuestion: event.target.value,
                      },
                    })
                  }
                />
                <small>Word for word as your lead form has it.</small>
              </label>
            )}
          </div>
        </PhoneFold>
        {number.autoReplies.firstReply.on && !dirty ? (
          <TestFirstMessage number={number} />
        ) : null}
      </PhoneRows>
      <AfterHours
        on={late.on}
        text={late.text ?? ""}
        onChange={(next) =>
          change({ ...rules, outOfHours: { ...late, ...next } })
        }
      />
      <SaveDock
        dirty={dirty}
        busy={busy}
        onSave={() => void save()}
        onDiscard={discard}
      />
    </>
  );
}

/**
 * The first message as a new lead gets it, to your own phone: what holds it
 * back from leads holds it back here, and says so.
 */
function TestFirstMessage({ number }: { number: WaNumber }) {
  const { result, run, clear } = useAppTest("whatsapp");
  if (!number.testPhone) return null;
  return (
    <>
      <PhoneAction
        icon={Send}
        tone="leads"
        title="Send me a test"
        sub={number.testPhone}
        busy={result?.status === "waiting"}
        feature="settings_whatsapp_first_test"
        onTap={() => void run({ numberId: number.id, firstMessage: true })}
      />
      {result ? (
        <li className={styles.result}>
          <Outcome result={result} onDismiss={clear} />
        </li>
      ) : null}
    </>
  );
}

/** The reply outside work hours, written right in its bubble. */
function AfterHours({
  on,
  text,
  onChange,
}: {
  on: boolean;
  text: string;
  onChange: (next: { on?: boolean; text?: string }) => void;
}) {
  return (
    <PhoneRows name="After hours">
      <PhoneFold
        icon={Clock}
        tone="calls"
        title="Reply outside your work hours"
        sub="At most once in 12 hours"
        open={on}
        control={
          <Switch
            label="Reply outside your work hours"
            feature="settings_after_hours"
            checked={on}
            onChange={(next) => onChange({ on: next })}
          />
        }
      >
        <div className={styles.inside}>
          <textarea
            data-sx-feature="settings_app_reply_after_hours_text"
            className={styles.write}
            data-plain=""
            aria-label="After-hours reply"
            placeholder="Thanks! We're closed now and will answer first thing tomorrow."
            value={text}
            maxLength={1000}
            rows={3}
            onChange={(event) => onChange({ text: event.target.value })}
          />
        </div>
      </PhoneFold>
    </PhoneRows>
  );
}

function WhatsAppTemplates({
  number,
  templates,
  onSaved,
}: {
  number: WaNumber;
  templates: WaTemplate[];
  onSaved: (next: WaStatus) => void;
}) {
  const [busy, setBusy] = useState(false);
  const sync = async () => {
    setBusy(true);
    try {
      onSaved(
        await waCall<WaStatus>(
          `/whatsapp/numbers/${number.id}/templates/sync`,
          {
            method: "POST",
          },
        ),
      );
      notify({
        id: "whatsapp-settings",
        tone: "success",
        title: "Templates brought in from Meta",
        timeout: 4000,
      });
    } catch (reason) {
      problem("That didn't work", reason);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <PhoneRows name="Templates">
        <PhoneLink
          icon={Plus}
          tone="leads"
          title="New template"
          href={`${appHref("whatsapp")}/new-template`}
        />
        <PhoneAction
          icon={RefreshCw}
          tone="company"
          title={busy ? "Checking…" : "Check with Meta"}
          busy={busy}
          feature="settings_whatsapp_sync"
          onTap={() => void sync()}
        />
      </PhoneRows>
      {templates.length ? (
        <ul className={styles.templates}>
          {templates.map((item) => {
            const state = TEMPLATE_STATUS[item.status];
            const why =
              item.rejectedReason &&
              item.rejectedReason.toUpperCase() !== "NONE"
                ? item.rejectedReason
                : null;
            return (
              <li key={`${item.name}|${item.language}`}>
                <Bubble text={item.text} />
                <p className={styles.about}>
                  <strong>{readable(item.name)}</strong>
                  <span>{item.language}</span>
                  <span data-tone={state?.tone}>
                    {state?.words ?? item.status.toLowerCase()}
                  </span>
                </p>
                {why ? <p className={styles.reason}>Meta said: {why}</p> : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className={styles.quiet}>
          No templates yet. Meta checks a new one, usually within a day.
        </p>
      )}
    </>
  );
}

/** The blanks in a message, in order: {{1}}, {{2}}. */
function blanksIn(body: string): number[] {
  const found = [...body.matchAll(/\{\{(\d+)\}\}/g)].map((hit) =>
    Number(hit[1]),
  );
  return [...new Set(found)].sort((a, b) => a - b);
}

function NewTemplate({
  number,
  onSaved,
}: {
  number: WaNumber;
  onSaved: (next: WaStatus) => void;
}) {
  const [body, setBody] = useState("");
  const [name, setName] = useState("");
  const [kind, setKind] = useState<"UTILITY" | "MARKETING">("UTILITY");
  const [examples, setExamples] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const blanks = blanksIn(body);
  const ready =
    Boolean(name && body.trim()) &&
    blanks.every((blank) => examples[blank]?.trim());
  const addBlank = () => {
    const next = `{{${(blanks[blanks.length - 1] ?? 0) + 1}}}`;
    const at = box.current?.selectionStart ?? body.length;
    setBody(body.slice(0, at) + next + body.slice(at));
    box.current?.focus();
  };
  const submit = async () => {
    setBusy(true);
    try {
      onSaved(
        await waCall<WaStatus>(`/whatsapp/numbers/${number.id}/templates`, {
          method: "POST",
          body: JSON.stringify({
            name,
            language: "en",
            category: kind,
            body: body.trim(),
            example: blanks.map((blank) => examples[blank].trim()),
          }),
        }),
      );
      setBody("");
      setName("");
      setExamples({});
      notify({
        id: "whatsapp-template",
        tone: "success",
        title: "Sent to Meta for review",
        message: "It shows as Meta is reviewing until Meta decides.",
        timeout: 5000,
      });
    } catch (reason) {
      problem("Template not sent", reason);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className={styles.screen}
      onSubmit={(event) => {
        event.preventDefault();
        if (ready && !busy) void submit();
      }}
    >
      <section className={styles.form} data-card="" aria-label="The message">
        <textarea
          data-sx-feature="settings_app_template_message"
          ref={box}
          className={styles.write}
          data-plain=""
          aria-label="Message"
          placeholder="Hi {{1}}, your meeting is at {{2}}."
          value={body}
          maxLength={1024}
          rows={4}
          onChange={(event) => setBody(event.target.value)}
        />
        <button
          data-sx-feature="settings_app_template_add_blank"
          type="button"
          className={styles.secondary}
          onClick={addBlank}
        >
          <Plus size={16} aria-hidden="true" />
          Add a blank to fill in
        </button>
        {blanks.map((blank) => (
          <label key={blank} className={styles.field}>
            <span>
              Example for <i className={styles.blank}>{blank}</i>
            </span>
            <input
              data-sx-feature="settings_app_template_example"
              value={examples[blank] ?? ""}
              maxLength={100}
              placeholder={blank === 1 ? "Asha" : "11 am"}
              onChange={(event) =>
                setExamples({ ...examples, [blank]: event.target.value })
              }
            />
          </label>
        ))}
      </section>
      <PhoneRows name="Kind">
        <PhoneChoice
          feature="settings_app_template_kind"
          icon={Users}
          tone="leads"
          title="About their enquiry"
          picked={kind === "UTILITY"}
          onPick={() => setKind("UTILITY")}
        />
        <PhoneChoice
          feature="settings_app_template_kind"
          icon={Send}
          tone="calls"
          title="An offer"
          picked={kind === "MARKETING"}
          onPick={() => setKind("MARKETING")}
        />
      </PhoneRows>
      <section className={styles.form} data-card="" aria-label="Name">
        <label className={styles.field}>
          <span>Name, only your team sees it</span>
          <input
            data-sx-feature="settings_app_template_name"
            value={name}
            maxLength={60}
            placeholder="meeting_reminder"
            autoCapitalize="none"
            onChange={(event) =>
              setName(
                event.target.value
                  .toLowerCase()
                  .replace(/[\s-]+/g, "_")
                  .replace(/[^a-z0-9_]/g, ""),
              )
            }
          />
        </label>
      </section>
      <button
        type="submit"
        className={styles.primary}
        disabled={!ready || busy}
        data-sx-feature="settings_whatsapp_template_send"
      >
        {busy ? "Sending…" : "Send to Meta"}
      </button>
    </form>
  );
}

const SEND_TO = [
  {
    key: "LIVE",
    icon: Users,
    tone: "leads",
    title: "Everyone",
    sub: "New leads get automatic messages too",
  },
  {
    key: "MANUAL_ONLY",
    icon: Hand,
    tone: "company",
    title: "Only what people send",
    sub: "Nothing goes out by itself",
  },
  {
    key: "ALLOWLIST_ONLY",
    icon: ShieldCheck,
    tone: "calls",
    title: "Test phones only",
    sub: null,
  },
  {
    key: "DRY_RUN",
    icon: CircleOff,
    tone: undefined,
    title: "Nobody, just test",
    sub: "Nothing is sent",
  },
] as const;

/** Who this number may message: the choice itself is the screen. */
function Sending({
  number,
  onSaved,
}: {
  number: WaNumber;
  onSaved: (next: WaStatus) => void;
}) {
  const edit = useDispatchPolicy(number, onSaved);
  const { current, mode, paused, dirty } = edit;
  const errorId = useId();
  const locked = edit.busy || edit.changed;
  const live = mode === "LIVE" && !paused && dirty;
  return (
    <>
      <ReachLine number={number} here={`${appHref("whatsapp")}/sending`} />
      {(current?.globalStop && !number.blocks?.length) || !current?.enforced ? (
        <p className={styles.quiet}>
          {current?.globalStop
            ? "All sending is stopped for now by Sales XRay."
            : "Saved for later. Today’s sending rules stay until these controls are switched on."}
        </p>
      ) : null}
      <PhoneRows name="Who can get messages">
        {SEND_TO.map((item) => (
          <PhoneChoice
            key={item.key}
            icon={item.icon}
            tone={item.tone}
            title={item.title}
            sub={item.sub}
            picked={(mode ?? "DRY_RUN") === item.key}
            disabled={locked}
            feature="settings_whatsapp_send_mode"
            onPick={() => edit.setMode(item.key)}
          >
            {item.key === "ALLOWLIST_ONLY" ? (
              <label className={styles.field}>
                <span>One number on each line</span>
                <textarea
                  data-sx-feature="settings_app_sending_test_phones"
                  className={styles.numbers}
                  rows={3}
                  inputMode="tel"
                  placeholder="+91 and the number"
                  value={edit.phones}
                  disabled={locked}
                  aria-invalid={Boolean(edit.invalid)}
                  aria-describedby={edit.invalid ? errorId : undefined}
                  onChange={(event) => edit.setPhones(event.target.value)}
                />
                {edit.invalid ? (
                  <small id={errorId} role="alert" className={styles.danger}>
                    {edit.invalid}
                  </small>
                ) : null}
              </label>
            ) : null}
          </PhoneChoice>
        ))}
      </PhoneRows>
      <PhoneRows name="Pause">
        <PhoneFold
          icon={CirclePause}
          tone="problem"
          title="Pause this number"
          sub="Nothing goes out until you turn this off"
          control={
            <Switch
              label="Pause this number"
              feature="settings_whatsapp_pause"
              checked={paused}
              disabled={locked}
              onChange={edit.setPaused}
            />
          }
        />
      </PhoneRows>
      {dirty ? (
        <section
          className={styles.form}
          data-card=""
          aria-label="Before saving"
        >
          <label className={styles.field}>
            <span>Why the change</span>
            <Picker
              data-sx-feature="settings_app_sending_reason"
              title="Why the change"
              value={edit.reason}
              options={[
                { key: "review", label: "Safety review" },
                { key: "test", label: "Testing" },
                { key: "rollout", label: "Ready to use" },
                { key: "incident", label: "Fix a problem" },
              ]}
              onChange={(key) => edit.setReason(key ?? "review")}
            />
          </label>
          {live ? (
            <label className={styles.agree}>
              <span>
                Send to real leads
                <small>
                  I checked this number, who agreed and the templates.
                </small>
              </span>
              <Switch
                label="Send to real leads"
                feature="settings_whatsapp_confirm_live"
                checked={edit.confirmed}
                onChange={edit.setConfirmed}
              />
            </label>
          ) : null}
        </section>
      ) : null}
      {edit.changed && dirty ? (
        <p className={styles.quiet} role="status">
          Someone changed these just now. Discard your edits to see theirs.
        </p>
      ) : null}
      <SaveDock
        dirty={dirty}
        busy={edit.busy}
        ready={!edit.changed && (!live || edit.confirmed)}
        onSave={() => void edit.save()}
        onDiscard={edit.loadLatest}
      />
    </>
  );
}

/** Numbers that never become leads. */
function NotLeads() {
  const edit = useNotLeads();
  const { list, draft } = edit;
  if (edit.hidden || (list && !list.canEdit))
    return (
      <p className={styles.quiet}>Owners and admins can change this list.</p>
    );
  if (!list) return <PhoneRowsGhost rows={[3]} label="Loading the list" />;
  return (
    <form
      className={styles.screen}
      onSubmit={(event) => {
        event.preventDefault();
        edit.add();
      }}
    >
      <p className={styles.quiet}>
        Their messages stay in Chats, but they never become leads or get an
        automatic reply.
        {list.team ? " Your team’s numbers are left out already." : ""}
      </p>
      <section className={styles.form} data-card="" aria-label="Add a number">
        <label className={styles.field}>
          <span>Phone number</span>
          <input
            data-sx-feature="settings_app_not_leads_number"
            value={edit.number}
            inputMode="tel"
            maxLength={32}
            placeholder="+91 98765 43210"
            aria-invalid={Boolean(edit.invalid)}
            onChange={(event) => edit.setNumber(event.target.value)}
          />
        </label>
        <label className={styles.field}>
          <span>Who it is</span>
          <input
            data-sx-feature="settings_app_not_leads_who"
            value={edit.label}
            maxLength={60}
            placeholder="Partner"
            onChange={(event) => edit.setLabel(event.target.value)}
          />
        </label>
        {edit.invalid ? (
          <p role="alert" className={styles.reason}>
            {edit.invalid}
          </p>
        ) : null}
        <button
          data-sx-feature="settings_app_not_leads_add"
          data-sx-kind="submit"
          type="submit"
          className={styles.secondary}
          disabled={edit.busy || !edit.number.trim()}
        >
          <Plus size={16} aria-hidden="true" />
          Add
        </button>
      </section>
      {draft.length ? (
        <PhoneRows name="Not leads">
          {draft.map((item) => (
            <PhoneFold
              key={item.number}
              icon={UserRoundX}
              title={item.label || item.number}
              sub={item.label ? item.number : null}
              control={
                <button
                  data-sx-feature="settings_app_not_leads_remove"
                  type="button"
                  className={styles.bin}
                  aria-label={`Remove ${item.label || item.number}`}
                  disabled={edit.busy}
                  onClick={() => edit.remove(item)}
                >
                  <Trash2 size={18} aria-hidden="true" />
                </button>
              }
            />
          ))}
        </PhoneRows>
      ) : null}
      <SaveDock
        dirty={edit.dirty}
        busy={edit.busy}
        onSave={() => void edit.save()}
        onDiscard={edit.discard}
      />
    </form>
  );
}

function WhatsAppPart({ part }: { part: string }) {
  if (part === "not-leads") return <NotLeads />;
  return (
    <EachNumber>
      {(number, status, set) =>
        part === "replies" ? (
          <WhatsAppReplies
            number={number}
            templates={status.templates}
            onSaved={set}
          />
        ) : part === "templates" ? (
          <WhatsAppTemplates
            number={number}
            templates={status.templates}
            onSaved={set}
          />
        ) : part === "new-template" ? (
          <NewTemplate number={number} onSaved={set} />
        ) : part === "missed" ? (
          <MissedLeads number={number} templates={status.templates} />
        ) : (
          <Sending number={number} onSaved={set} />
        )
      }
    </EachNumber>
  );
}

/* ---------- Messenger's and Instagram's parts ---------- */

function Rule({
  rule,
  index,
  onChange,
  onRemove,
}: {
  rule: CommentRule;
  index: number;
  onChange: (next: CommentRule) => void;
  onRemove: () => void;
}) {
  const [words, setWords] = useState(rule.keywords.join(", "));
  return (
    <fieldset
      className={styles.form}
      data-card=""
      aria-label={`Rule ${index + 1}`}
    >
      <label className={styles.field}>
        <span>When a comment says</span>
        <input
          data-sx-feature="settings_app_comment_words"
          value={words}
          maxLength={600}
          placeholder="price, fees"
          onChange={(event) => {
            setWords(event.target.value);
            onChange({ ...rule, keywords: keywordList(event.target.value) });
          }}
        />
      </label>
      <label className={styles.field}>
        <span>Answer under it (Instagram only)</span>
        <input
          data-sx-feature="settings_app_comment_public_answer"
          value={rule.publicReply ?? ""}
          maxLength={300}
          placeholder="We've sent you a message."
          onChange={(event) =>
            onChange({ ...rule, publicReply: event.target.value || null })
          }
        />
      </label>
      <label className={styles.field}>
        <span>And send them this, once</span>
        <textarea
          data-sx-feature="settings_app_comment_private_message"
          className={styles.write}
          data-plain=""
          value={rule.reply}
          maxLength={1000}
          rows={3}
          placeholder="Hi {first_name}! Which course are you interested in?"
          onChange={(event) => onChange({ ...rule, reply: event.target.value })}
        />
      </label>
      <button
        data-sx-feature="settings_app_comment_remove_rule"
        type="button"
        className={styles.remove}
        aria-label={`Remove rule ${index + 1}`}
        onClick={onRemove}
      >
        <Trash2 size={16} aria-hidden="true" />
        Remove
      </button>
    </fieldset>
  );
}

function ChatPartOfPage({
  page,
  part,
  onSaved,
}: {
  page: SocialPage;
  part: string;
  onSaved: (status: MessagingStatus) => void;
}) {
  const edit = usePageSettings(page, onSaved);
  const { form, change } = edit;
  const dock = (
    <SaveDock
      dirty={edit.dirty}
      busy={edit.saving}
      onSave={() => void edit.save()}
      onDiscard={edit.discard}
    />
  );
  if (part === "comments")
    return (
      <>
        {form.comments.length ? null : (
          <p className={styles.quiet}>
            Someone comments “price” on your post. They get your message and
            become a lead.
          </p>
        )}
        {form.comments.map((rule, index) => (
          <Rule
            key={edit.ruleKeys[index] ?? index}
            rule={rule}
            index={index}
            onChange={(next) => edit.changeRule(index, next)}
            onRemove={() => edit.removeRule(index)}
          />
        ))}
        <PhoneRows name="Add">
          <PhoneAction
            icon={Plus}
            tone="leads"
            title="Add a rule"
            disabled={form.comments.length >= 20}
            feature="settings_social_rule_add"
            onTap={edit.addRule}
          />
        </PhoneRows>
        {dock}
      </>
    );
  return (
    <>
      <PhoneRows name="First reply">
        <PhoneFold
          icon={Hand}
          tone="leads"
          title="Greet people who write first"
          open={form.firstReply.on}
          control={
            <Switch
              label="Greet people who write first"
              feature="settings_social_first_reply"
              checked={form.firstReply.on}
              onChange={(on) =>
                change({ ...form, firstReply: { ...form.firstReply, on } })
              }
            />
          }
        >
          <div className={styles.inside}>
            <textarea
              data-sx-feature="settings_app_reply_first_text"
              className={styles.write}
              data-plain=""
              aria-label="First reply"
              placeholder="Hi {first_name}! Thanks for writing. A person will answer shortly."
              value={form.firstReply.text ?? ""}
              maxLength={1000}
              rows={3}
              onChange={(event) =>
                change({
                  ...form,
                  firstReply: { ...form.firstReply, text: event.target.value },
                })
              }
            />
          </div>
        </PhoneFold>
      </PhoneRows>
      <AfterHours
        on={form.outOfHours.on}
        text={form.outOfHours.text ?? ""}
        onChange={(next) =>
          change({ ...form, outOfHours: { ...form.outOfHours, ...next } })
        }
      />
      <PhoneRows name="Later answers">
        <PhoneFold
          icon={CalendarClock}
          title="Sellers can answer for 7 days"
          sub="After 24 hours only a person may reply"
          control={
            <Switch
              label="Sellers can answer for 7 days"
              feature="settings_social_human_agent"
              checked={form.humanAgent}
              onChange={(on) => change({ ...form, humanAgent: on })}
            />
          }
        />
      </PhoneRows>
      {dock}
    </>
  );
}

function ChatPart({ part }: { part: string }) {
  const { value: status, failed, again, set } = useMessaging();
  if (!status)
    return failed ? (
      <Failed words={failed} again={again} />
    ) : (
      <PhoneRowsGhost rows={[2, 2]} label="Loading" />
    );
  if (!status.accounts.length)
    return <p className={styles.quiet}>Connect your Facebook Page first.</p>;
  return (
    <div className={styles.screen}>
      {status.accounts.map((page) => (
        <section key={page.id} className={styles.screen}>
          {status.accounts.length > 1 ? (
            <h2 className={styles.which}>{page.pageName}</h2>
          ) : null}
          <ChatPartOfPage page={page} part={part} onSaved={set} />
        </section>
      ))}
    </div>
  );
}

/* ---------- The address ---------- */

function OneScreen({ app: key, part }: { app: AppKey; part: string | null }) {
  const { value: health, failed, refused, again } = useHealth();
  // Back from WhatsApp's or Facebook's sign-in in the phone's browser.
  const finished = (card: string) => (outcome: ConnectOutcome) => {
    const notice = appReturnNotice(outcomeSearch(card, outcome), card);
    if (notice) notify(notice);
    again();
  };
  useAppConnect("whatsapp", finished("whatsapp"));
  useAppConnect("messaging", finished("messenger"));
  if (refused)
    return (
      <Empty
        icon={Lock}
        title="Owners and admins connect apps"
        text="Ask an owner or admin of your organisation to connect it."
      />
    );
  if (part && part !== "test")
    return key === "whatsapp" ? (
      <WhatsAppPart part={part} />
    ) : (
      <ChatPart part={part} />
    );
  const app = health?.apps.find((item) => item.app === key);
  if (!app)
    return failed || health ? (
      <Failed
        words={failed ?? "This app isn’t available in your workspace."}
        again={again}
      />
    ) : (
      <div
        className={part ? styles.screen : `${styles.screen} ${styles.app}`}
        aria-busy="true"
      >
        {part ? null : <div className={styles.heroGhost} aria-hidden="true" />}
        <Parts>
          <PhoneRowsGhost rows={[4]} label="Loading the app" />
        </Parts>
      </div>
    );
  return part ? <AppTest app={app} /> : <OneApp app={app} again={again} />;
}

/** The screen at /settings/apps/<slug>. */
export function AppScreen({ slug }: { slug: string }) {
  const [name, part] = slug.split("/");
  const app = appAt(name);
  if (!app) return null;
  return (
    <RowsOnDesk>
      <OneScreen key={slug} app={app} part={part ?? null} />
    </RowsOnDesk>
  );
}
