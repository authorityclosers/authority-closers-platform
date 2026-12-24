"use client";

/**
 * Add website, one sheet in three steps: where the site is made (found by itself once a
 * page of it was seen), one thing to copy (the line, a prompt for an AI agent, a command
 * or a message for whoever runs the site), and "Connected", which comes by itself. When it
 * doesn't, Sales XRay opens the page once and says the likely reason.
 */

import {
  Bot,
  Check,
  Code2,
  Copy,
  Download,
  ExternalLink,
  Globe,
  Mail,
  RefreshCw,
  Send,
  Terminal,
  UserRound,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { notify } from "../../notice-center";
import { BrandMark } from "../../report-entities";
import { Button } from "../../ui/kit";
import { Sheet } from "../../ui/sheet";
import { AppLogo } from "../app-card";
import { LeadsError } from "../leads-client";
import {
  builderOf,
  BUILDERS,
  commandFor,
  lineFor,
  mailFor,
  messageFor,
  pluginFor,
  promptFor,
  whatsappFor,
  type BuilderId,
  type Line,
} from "./install-guide";
import {
  addWebsite,
  checkWebsite,
  newWebsiteKey,
  seenAt,
  sendWebsiteTestLead,
  type SiteCheck,
  type Website,
  type Websites,
} from "./websites-client";
import styles from "./websites.module.css";

const POLL_MS = 3000;
/** Opened this long ago with no hello: Sales XRay looks at the page itself. */
export const LOOK_AFTER_MS = 20_000;

export function trouble(id: string, title: string, reason: unknown) {
  notify({
    id,
    tone: "error",
    title,
    message:
      reason instanceof LeadsError
        ? reason.message
        : "Sales XRay isn't answering. Try again.",
  });
}

export function plural(count: number, one: string, many: string): string {
  return `${count.toLocaleString("en-IN")} ${count === 1 ? one : many}`;
}

/** A site's address as typed ("fictionalclinic.in/offer") to open it with the check. */
export function checkAddress(typed: string): string | null {
  const text = typed.trim();
  if (!text) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
    if (!url.hostname.includes(".") && url.hostname !== "localhost")
      return null;
    url.searchParams.set("sx_check", "1");
    return url.toString();
  } catch {
    return null;
  }
}

/** The newest site seen since ``since``: the sheet's "Connected". */
export function seenSince(
  sites: Website[],
  since: number,
): Website | undefined {
  return sites
    .filter(
      (site) =>
        site.last_seen_at && new Date(site.last_seen_at).getTime() >= since,
    )
    .sort(
      (a, b) =>
        new Date(b.last_seen_at ?? 0).getTime() -
        new Date(a.last_seen_at ?? 0).getTime(),
    )[0];
}

/** Why the site isn't connected yet, and the one thing to do. */
export function checkWords(
  found: SiteCheck,
  scriptUrl: string,
): { title: string; next: string } {
  switch (found.state) {
    case "no_line":
      return {
        title: `The line isn't on ${found.host} yet`,
        next: found.tag_manager
          ? "Pasted it in Tag Manager? Publish the container. Else paste the line and publish the site."
          : "Paste it, publish the site and clear its cache if it has one.",
      };
    case "other_key":
      return {
        title: `${found.host} has a line with another key`,
        next: "Copy the line from step 2 and put it in the old one's place.",
      };
    case "blocked":
      return {
        title: `${found.host} blocks the line with its own security rule`,
        next: `Ask your web person to allow ${new URL(scriptUrl).origin} in script-src and connect-src.`,
      };
    case "found":
      return {
        title: `The line is on ${found.host}`,
        next: "Open the page once in a normal browser window, without an ad blocker.",
      };
    default:
      return {
        title: `${found.host} didn't open for us`,
        next: "Check the address, then open the site yourself.",
      };
  }
}

type Way = "line" | "prompt" | "command" | "person";

function useCopy(what: string) {
  const [copied, setCopied] = useState<string | null>(null);
  const copy = (value: string) =>
    navigator.clipboard
      .writeText(value)
      .then(() => {
        setCopied(value);
        setTimeout(() => setCopied(null), 1800);
      })
      .catch(() =>
        notify({
          id: "website-copy",
          tone: "info",
          title: "Copy didn't work here",
          message: `Press and hold the ${what} to select it, then copy.`,
        }),
      );
  return { copied, copy };
}

function Step({
  n,
  title,
  done,
  children,
}: {
  n: number;
  title: string;
  done?: boolean;
  children: ReactNode;
}) {
  return (
    <section className={styles.step} aria-label={title}>
      <h4 className={styles.stepHead}>
        <span
          className={styles.stepNumber}
          data-done={done ? "" : undefined}
          aria-hidden="true"
        >
          {done ? <Check size={14} strokeWidth={3} /> : n}
        </span>
        {title}
      </h4>
      {children}
    </section>
  );
}

export function AddSheet({
  since,
  data,
  onData,
  poll,
  onClose,
  onOpenSite,
}: {
  /** When it opened, less a minute (a line pasted a moment ago counts); null: closed. */
  since: number | null;
  data: Websites;
  onData: (next: Websites) => void;
  /** Reads the card again; an answer older than the last change is dropped. */
  poll: () => Promise<void>;
  onClose: () => void;
  /** This site's own sheet: its pages and tracking codes. */
  onOpenSite?: (siteId: string) => void;
}) {
  const [chosen, setChosen] = useState<BuilderId | null>(null);
  const [way, setWay] = useState<Way>("line");
  const [address, setAddress] = useState("");
  const [busy, setBusy] = useState(false);
  const [renewing, setRenewing] = useState(false);
  const [found, setFound] = useState<SiteCheck | null>(null);
  const [looking, setLooking] = useState(false);
  // The address opened from here and when: no hello a while after, and we look ourselves.
  const [opened, setOpened] = useState<{ address: string; at: number } | null>(
    null,
  );
  const [tested, setTested] = useState(false);
  const turn = useRef(0);
  // Opened again: nothing of the last time is left on it.
  const [round, setRound] = useState(since);
  if (since !== null && since !== round) {
    setRound(since);
    setChosen(null);
    setFound(null);
    setLooking(false);
    setOpened(null);
    setTested(false);
    setRenewing(false);
  }
  const open = since !== null;
  useEffect(() => {
    if (!open) return;
    const timer = setInterval(() => {
      poll().catch(() => undefined); // the next read tries again
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [open, poll]);
  // An answer that comes after the sheet was closed is for nobody.
  useEffect(() => {
    if (!open) turn.current += 1;
  }, [open]);

  // Connected: the steps are done, so they fold away until they are asked for.
  const [again, setAgain] = useState(false);
  const seen = since === null ? undefined : seenSince(data.sites, since);
  const seenId = seen?.site_id;
  const look = async (typed: string, quiet = false) => {
    const mine = ++turn.current;
    setLooking(true);
    try {
      const answer = await checkWebsite(typed);
      if (turn.current === mine) setFound(answer);
    } catch (reason) {
      if (!quiet && turn.current === mine)
        trouble("website-check", "The site wasn't checked", reason);
    } finally {
      if (turn.current === mine) setLooking(false);
    }
  };
  useEffect(() => {
    if (!open || !opened || seenId) return;
    const timer = setTimeout(
      () => void look(opened.address, true),
      Math.max(0, opened.at + LOOK_AFTER_MS - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [open, opened, seenId]);

  // The builder by itself: what the last look or the newest seen site is made with.
  const latest = [...data.sites]
    .filter((site) => builderOf(site.platform))
    .sort((a, b) =>
      String(b.last_seen_at ?? "").localeCompare(String(a.last_seen_at ?? "")),
    )[0];
  const builder =
    builderOf(chosen) ??
    builderOf(found?.platform) ??
    builderOf(seen?.platform) ??
    builderOf(latest?.platform) ??
    BUILDERS[0];
  const line: Line = {
    key: data.key ?? "",
    scriptUrl: data.script_url,
    snippet: data.snippet ?? "",
  };
  const shownWay: Way = way === "command" && !builder.code ? "line" : way;
  const message = messageFor(builder.id, line);
  const things: Record<Way, { value: string; label: string; what: string }> = {
    line: {
      value: lineFor(builder.id, line),
      label: builder.id === "gtm" ? "Copy code" : "Copy line",
      what: "line",
    },
    prompt: {
      value: promptFor(builder.id, line),
      label: "Copy prompt",
      what: "prompt",
    },
    command: {
      value: commandFor(line),
      label: "Copy command",
      what: "command",
    },
    person: { value: message, label: "Copy message", what: "message" },
  };
  const thing = things[shownWay];
  const { copied, copy } = useCopy(thing.what);
  const target = checkAddress(address);

  const openSite = async () => {
    if (!target) return;
    // Opened at once, inside the tap, so no pop-up blocker stops it.
    window.open(target, "_blank", "noopener");
    const host = new URL(target).hostname;
    setFound(null);
    // The page they opened, not only its site: a landing page may be the one with the line.
    setOpened({ address, at: Date.now() });
    setBusy(true);
    try {
      onData(await addWebsite(host));
    } catch (reason) {
      trouble("website-add", "The site wasn't added", reason);
    } finally {
      setBusy(false);
    }
  };

  const test = async (siteId: string) => {
    setBusy(true);
    try {
      await sendWebsiteTestLead(siteId);
      setTested(true);
    } catch (reason) {
      trouble("website-test", "The test lead wasn't sent", reason);
    } finally {
      setBusy(false);
    }
  };

  const renew = async () => {
    setBusy(true);
    try {
      onData(await newWebsiteKey());
      setRenewing(false);
      notify({
        id: "website-key",
        tone: "success",
        title: "New line made. Paste it on your sites again.",
        timeout: 5000,
      });
    } catch (reason) {
      trouble("website-key", "The line wasn't changed", reason);
    } finally {
      setBusy(false);
    }
  };

  const why = found && !seen ? checkWords(found, data.script_url) : null;
  const live = (
    <div
      className={styles.live}
      data-seen={seen ? "" : undefined}
      role="status"
      aria-live="polite"
    >
      {seen ? (
        <>
          <Check size={18} aria-hidden="true" />
          <span>
            <strong>
              We saw {seen.host} at{" "}
              {seenAt(seen.last_seen_at ?? data.now, new Date(data.now))}
            </strong>
            <small>
              {seen.forms
                ? `${plural(seen.forms, "lead form", "lead forms")} found${
                    seen.pages.length > 1
                      ? ` on ${plural(seen.pages.length, "page", "pages")}`
                      : ""
                  }. Its enquiries now come to Leads.`
                : "No lead form on that page. Open the page with your form."}
            </small>
          </span>
        </>
      ) : (
        <>
          <Globe size={18} className={styles.waiting} aria-hidden="true" />
          <span>
            <strong>{why ? why.title : "Waiting for your site…"}</strong>
            <small>
              {looking
                ? "Looking at your page…"
                : why
                  ? why.next
                  : "Open any page with the line. This updates by itself."}
            </small>
          </span>
        </>
      )}
    </div>
  );

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Add your website"
      description="Every form on it becomes a lead, with the page and the ad it came from."
      lead={<AppLogo icon={Globe} size={36} />}
      className={styles.sheet}
      footer={
        seen ? (
          <Button
            data-sx-feature="lead_websites_add_done"
            variant="primary"
            className={styles.wide}
            onClick={onClose}
          >
            <Check size={16} aria-hidden="true" />
            Done
          </Button>
        ) : (
          <Button
            data-sx-feature="lead_websites_add_copy"
            data-sx-value={shownWay}
            variant="primary"
            className={styles.wide}
            onClick={() => void copy(thing.value)}
          >
            {copied === thing.value ? (
              <Check size={16} aria-hidden="true" />
            ) : (
              <Copy size={16} aria-hidden="true" />
            )}
            {copied === thing.value ? "Copied" : thing.label}
          </Button>
        )
      }
    >
      <div className={styles.flow}>
        {/* Once the site said hello, that comes first: it's what the owner waits for. */}
        {seen ? (
          <div className={styles.step}>
            {live}
            <div className={styles.chips}>
              <Button
                data-sx-feature="lead_websites_add_test_lead"
                className={styles.chip}
                disabled={busy || tested}
                onClick={() => void test(seen.site_id)}
              >
                {tested ? (
                  <Check size={15} aria-hidden="true" />
                ) : (
                  <Send size={15} aria-hidden="true" />
                )}
                {tested ? "Sent, under Test leads" : "Send test lead"}
              </Button>
              {onOpenSite ? (
                <Button
                  data-sx-feature="lead_websites_add_codes"
                  className={styles.chip}
                  onClick={() => onOpenSite(seen.site_id)}
                >
                  <Code2 size={15} aria-hidden="true" />
                  Meta pixel, Google tag
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}

        {seen && !again ? (
          <button
            type="button"
            data-sx-feature="lead_websites_add_show_steps"
            className={styles.quiet}
            onClick={() => setAgain(true)}
          >
            Show the line again
          </button>
        ) : (
          <>
            <Step n={1} title="Where is your site made?" done={!!seen}>
              <div
                className={styles.builders}
                role="radiogroup"
                aria-label="Where your site is made"
              >
                {BUILDERS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    role="radio"
                    data-sx-feature="lead_websites_add_builder"
                    data-sx-value={item.id}
                    aria-checked={builder.id === item.id}
                    className={styles.builder}
                    onClick={() => setChosen(item.id)}
                  >
                    <span className={styles.mark} aria-hidden="true">
                      {item.slug ? (
                        <BrandMark
                          brand={{ ...item, key: undefined }}
                          size={22}
                        />
                      ) : (
                        <Globe size={22} />
                      )}
                    </span>
                    {item.name}
                  </button>
                ))}
              </div>
            </Step>

            <Step n={2} title="Copy one thing" done={!!seen}>
              <div
                className={styles.ways}
                role="radiogroup"
                aria-label="What to copy"
              >
                {(
                  [
                    ["line", builder.id === "gtm" ? "Code" : "Line", Code2],
                    ["prompt", "AI prompt", Bot],
                    ...(builder.code
                      ? ([["command", "Command", Terminal]] as const)
                      : []),
                    ["person", "Web person", UserRound],
                  ] as const
                ).map(([key, name, Icon]) => (
                  <button
                    key={key}
                    type="button"
                    role="radio"
                    data-sx-feature="lead_websites_add_way"
                    data-sx-value={key}
                    aria-checked={shownWay === key}
                    className={styles.way}
                    onClick={() => setWay(key)}
                  >
                    <Icon size={15} aria-hidden="true" />
                    {name}
                  </button>
                ))}
              </div>
              {shownWay === "prompt" ? (
                <p className={styles.say}>
                  For Claude, ChatGPT, Cursor or any AI that works on your site.
                  It says what to add, where, and how to check.
                </p>
              ) : shownWay === "command" ? (
                <p className={styles.say}>
                  Run it in your project&apos;s folder. It shows the change and
                  asks before it writes.
                </p>
              ) : null}
              <pre
                className={styles.code}
                data-long={
                  shownWay === "prompt" || shownWay === "person"
                    ? ""
                    : undefined
                }
                data-sheet-no-drag
              >
                <code>{thing.value}</code>
              </pre>
              {shownWay === "line" ? (
                <ol className={styles.howto}>
                  {builder.steps.map((step) => (
                    <li key={step}>{step}</li>
                  ))}
                </ol>
              ) : null}
              {shownWay === "line" &&
              (builder.id === "wordpress" || builder.id === "elementor") ? (
                <div className={styles.plugin}>
                  <span>
                    Or our plugin: Plugins → Add new → Upload, then paste the
                    key in Settings → Sales XRay.
                  </span>
                  <div className={styles.chips}>
                    <a
                      data-sx-feature="lead_websites_add_plugin"
                      className={styles.chip}
                      href={pluginFor(line)}
                      download
                    >
                      <Download size={15} aria-hidden="true" />
                      Plugin
                    </a>
                    <Button
                      data-sx-feature="lead_websites_add_copy_key"
                      className={styles.chip}
                      onClick={() => void copy(line.key)}
                    >
                      {copied === line.key ? (
                        <Check size={15} aria-hidden="true" />
                      ) : (
                        <Copy size={15} aria-hidden="true" />
                      )}
                      {copied === line.key ? "Copied" : "Copy key"}
                    </Button>
                  </div>
                </div>
              ) : null}
              {shownWay === "person" ? (
                <div className={styles.chips}>
                  <a
                    data-sx-feature="lead_websites_add_whatsapp"
                    className={styles.chip}
                    href={whatsappFor(message)}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <BrandMark
                      brand={{
                        key: "whatsapp",
                        name: "WhatsApp",
                        slug: "whatsapp",
                        hex: "25D366",
                        logo: true,
                      }}
                      size={16}
                    />
                    WhatsApp
                  </a>
                  <a
                    data-sx-feature="lead_websites_add_email"
                    className={styles.chip}
                    href={mailFor(message)}
                  >
                    <Mail size={15} aria-hidden="true" />
                    Email
                  </a>
                </div>
              ) : null}
            </Step>

            <Step n={3} title="Connected" done={!!seen}>
              <div className={styles.openRow}>
                <input
                  data-sx-feature="lead_websites_add_address"
                  className={styles.input}
                  value={address}
                  inputMode="url"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  enterKeyHint="go"
                  placeholder="yourbusiness.com"
                  aria-label="Your site's address"
                  maxLength={300}
                  onChange={(event) => setAddress(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") void openSite();
                  }}
                />
                <Button
                  data-sx-feature="lead_websites_add_open_site"
                  className={styles.chip}
                  disabled={!target || busy}
                  onClick={() => void openSite()}
                >
                  <ExternalLink size={15} aria-hidden="true" />
                  Open site
                </Button>
              </div>
              {seen ? null : live}
              {!seen && target ? (
                <Button
                  data-sx-feature="lead_websites_add_check"
                  className={styles.chip}
                  disabled={looking}
                  onClick={() => void look(address)}
                >
                  <RefreshCw size={15} aria-hidden="true" />
                  {looking
                    ? "Looking…"
                    : found
                      ? "Check again"
                      : "Not connected?"}
                </Button>
              ) : null}
            </Step>
          </>
        )}

        {renewing ? (
          <div className={styles.confirm} role="group" aria-label="New line">
            <p>
              The old line stops at once on every site. Paste the new one
              everywhere.
            </p>
            <div className={styles.chips}>
              <Button
                data-sx-feature="lead_websites_key_keep"
                className={styles.chip}
                onClick={() => setRenewing(false)}
              >
                Keep this line
              </Button>
              <Button
                data-sx-feature="lead_websites_key_renew"
                className={styles.chip}
                data-danger=""
                disabled={busy}
                onClick={() => void renew()}
              >
                <RefreshCw size={15} aria-hidden="true" />
                Make a new line
              </Button>
            </div>
          </div>
        ) : data.sites.length ? (
          <button
            type="button"
            data-sx-feature="lead_websites_key_ask"
            className={styles.quiet}
            onClick={() => setRenewing(true)}
          >
            Someone else has your line? Make a new one
          </button>
        ) : null}
      </div>
    </Sheet>
  );
}
