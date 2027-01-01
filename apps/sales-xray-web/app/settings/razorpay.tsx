"use client";

/**
 * Settings > Integrations > Razorpay: the company's own account. Two keys and
 * it is on: a payment link stands on every lead and in every chat, and a paid
 * lead turns Won by itself. The links themselves are in Money to collect, with
 * the rest of the money. The second step lets Razorpay tell us at once; until
 * it is done a link is looked at when somebody opens it.
 */

import { Check, ChevronRight, Copy, ExternalLink } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useState } from "react";

import { HeroCall } from "../dashboard/hero-call";
import { ago } from "../leads/leads-client";
import {
  connectPay,
  disconnectPay,
  newHook,
  readPay,
  type PayPage,
} from "../leads/products/pay-client";
import { ProductsError } from "../leads/products/products-client";
import { useIPhoneApp } from "../in-app-client";
import { notify } from "../notice-center";
import { BrandTile } from "../ui/brand-tile";
import { DidntLoad } from "../ui/didnt-load";
import { Badge, Skeleton } from "../ui/kit";
import { wholeCard } from "../ui/whole-card";
import cards from "./connected-apps.module.css";
import styles from "./razorpay.module.css";

const HREF = "/settings/apps/razorpay";
const KEYS_AT =
  "https://dashboard.razorpay.com/app/website-app-settings/api-keys";
const HOOKS_AT =
  "https://dashboard.razorpay.com/app/website-app-settings/webhooks";

/** The keys are in, and Razorpay has never written to us yet. */
const almost = (account: PayPage["account"]) =>
  account.connected && Boolean(account.webhook) && !account.heard_at;

const wrong = (title: string, error: unknown) =>
  notify({
    id: "razorpay",
    tone: "error",
    title,
    message: error instanceof ProductsError ? error.message : undefined,
  });

function usePay() {
  const [page, setPage] = useState<PayPage | null>(null);
  const [failed, setFailed] = useState<number | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    readPay(controller.signal).then(
      (next) => {
        setPage(next);
        setFailed(null);
      },
      (error: unknown) => {
        if (!controller.signal.aborted)
          setFailed(error instanceof ProductsError ? error.status : 0);
      },
    );
    return () => controller.abort();
  }, [round]);
  return { page, failed, setPage, again: () => setRound((now) => now + 1) };
}

/** Its card among the connected apps; none where the server has no such part. */
export function RazorpayCard() {
  const id = useId();
  const iPhone = useIPhoneApp();
  const { page } = usePay();
  // The iPhone app shows no payments.
  if (!page || iPhone) return null;
  const { account } = page;
  return (
    <article
      {...wholeCard}
      className={cards.card}
      data-app="razorpay"
      data-state={account.connected ? "ready" : "not_connected"}
      aria-labelledby={id}
    >
      <div className={cards.cardHead}>
        <BrandTile brands={["razorpay"]} size={40} />
        <div className={cards.cardTitle}>
          <h3 id={id}>Razorpay</h3>
          <Badge
            tone={
              almost(account) ? "warn" : account.connected ? "good" : "neutral"
            }
          >
            {almost(account)
              ? "One step left"
              : account.connected
                ? "Connected"
                : "Not connected"}
          </Badge>
        </div>
        <ChevronRight size={18} aria-hidden="true" className={cards.chevron} />
      </div>
      <p className={cards.words}>
        {account.connected
          ? `Payment links from any lead or chat${account.test ? ", with test keys" : ""}.`
          : "Send a payment link. Paid means Won."}
      </p>
      <div className={cards.actions}>
        <Link
          data-sx-feature="settings_razorpay_open"
          href={HREF}
          className={cards.linkButton}
          data-variant={account.connected ? "secondary" : "tinted"}
          data-card-main=""
        >
          {account.connected ? "Open" : "Connect"}
        </Link>
      </div>
    </article>
  );
}

export function RazorpayScreen() {
  const { page, failed, setPage, again } = usePay();
  const iPhone = useIPhoneApp();
  // Seen once, when it is made; never kept in the browser.
  const [secret, setSecret] = useState<string | null>(null);
  const [changing, setChanging] = useState(false);
  if (iPhone)
    return <p className={styles.note}>Razorpay isn’t in the iPhone app.</p>;
  if (!page)
    return failed !== null ? (
      <DidntLoad
        what="Razorpay"
        note="Links you sent work as before."
        onRetry={again}
      />
    ) : (
      <Waiting />
    );
  const { account } = page;
  const put = (next: PayPage["account"]) => setPage({ ...page, account: next });
  return (
    <div className={styles.screen}>
      <header className={styles.head}>
        <BrandTile brands={["razorpay"]} size={64} />
        <div>
          <h2>
            {almost(account)
              ? "Almost there: one step left"
              : account.connected
                ? account.test
                  ? "Connected, for tests"
                  : "Connected"
                : "Get paid from any chat"}
          </h2>
          <p>
            {account.connected ? (
              <>
                <span>{account.key}</span>
                <span>
                  {[
                    account.by_name,
                    account.since
                      ? ago(account.since).replaceAll(" ", "\u00a0")
                      : null,
                  ]
                    .filter(Boolean)
                    .join(", ")}
                </span>
              </>
            ) : (
              "The money goes straight to your own Razorpay."
            )}
          </p>
        </div>
      </header>
      {!account.ready ? (
        <p className={styles.note}>It can’t be connected here yet.</p>
      ) : !account.can_change && !account.connected ? (
        <p className={styles.note}>An owner or an admin connects it.</p>
      ) : !account.connected || changing ? (
        <KeysForm
          onBack={changing ? () => setChanging(false) : undefined}
          onDone={(next, made) => {
            put(next);
            if (made) setSecret(made);
            setChanging(false);
          }}
        />
      ) : null}
      {account.connected && account.test ? (
        <p className={styles.note}>
          Test keys: nobody pays real money and no lead is won. Change to live
          keys when it works.
        </p>
      ) : null}
      {account.connected && account.webhook ? (
        <Hook
          // Another address is another step to do: it opens again.
          key={account.webhook}
          test={account.test}
          address={account.webhook}
          events={account.events}
          heard={account.heard_at}
          secret={secret}
          onNew={(next, made) => {
            put(next);
            setSecret(made);
          }}
        />
      ) : null}
      {account.connected ? (
        <Link
          className={styles.outside}
          href="/leads/money"
          data-sx-feature="settings_razorpay_money"
        >
          See the links in Money to collect
          <ChevronRight size={18} aria-hidden="true" />
        </Link>
      ) : null}
      {account.connected && account.can_change && !changing ? (
        <Leave
          onChange={() => setChanging(true)}
          onDone={(next) => {
            put(next);
            setSecret(null);
          }}
        />
      ) : null}
    </div>
  );
}

function KeysForm({
  onDone,
  onBack,
}: {
  onDone: (account: PayPage["account"], secret: string | null) => void;
  onBack?: () => void;
}) {
  const [id, setId] = useState("");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const good = /^rzp_(test|live)_\w{8,}$/.test(id.trim());
  return (
    <form
      className={styles.form}
      autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault();
        if (!good || key.trim().length < 8 || busy) return;
        setBusy(true);
        connectPay(id.trim(), key.trim())
          .then(
            ({ account, secret }) => {
              notify({
                id: "razorpay",
                tone: "success",
                title: "Razorpay is connected",
                timeout: 4000,
              });
              onDone(account, secret);
            },
            (error: unknown) => wrong("Not connected", error),
          )
          .finally(() => setBusy(false));
      }}
    >
      <label>
        <span>Key ID</span>
        <input
          autoCapitalize="none"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder="rzp_live_"
          value={id}
          aria-invalid={id.trim().length > 9 && !good}
          data-sx-feature="settings_razorpay_key"
          onChange={(event) => setId(event.target.value)}
        />
      </label>
      <label>
        <span>Key secret</span>
        <input
          type="password"
          autoComplete="new-password"
          value={key}
          onChange={(event) => setKey(event.target.value)}
        />
      </label>
      <a
        className={styles.outside}
        href={KEYS_AT}
        target="_blank"
        rel="noopener noreferrer"
        data-sx-feature="settings_razorpay_keys_at"
      >
        Get the keys at Razorpay
        <ExternalLink size={16} aria-hidden="true" />
      </a>
      <HeroCall
        type="submit"
        phone={false}
        disabled={!good || key.trim().length < 8 || busy}
        data-sx-feature="settings_razorpay_connect"
      >
        {busy ? "Asking Razorpay" : "Connect"}
      </HeroCall>
      {onBack ? (
        <button
          type="button"
          className={styles.quiet}
          data-sx-feature="settings_razorpay_keep"
          onClick={onBack}
        >
          Keep the old keys
        </button>
      ) : null}
    </form>
  );
}

function CopyLine({
  name,
  value,
  shown,
}: {
  name: string;
  value: string;
  shown: string;
}) {
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => setDone(false), 2000);
    return () => clearTimeout(timer);
  }, [done]);
  return (
    <button
      type="button"
      className={styles.copy}
      aria-label={done ? `${name}: copied` : `Copy ${name.toLowerCase()}`}
      data-sx-feature="settings_razorpay_copy"
      onClick={() =>
        navigator.clipboard.writeText(value).then(
          () => setDone(true),
          (error: unknown) => wrong("Not copied", error),
        )
      }
    >
      <span>
        <small>{name}</small>
        <b>{shown}</b>
      </span>
      {done ? (
        <Check size={20} strokeWidth={2.4} aria-hidden="true" />
      ) : (
        <Copy size={19} aria-hidden="true" />
      )}
    </button>
  );
}

/** Razorpay's messages: once set up they come by themselves. */
function Hook({
  test,
  address,
  events,
  heard,
  secret,
  onNew,
}: {
  test: boolean;
  address: string;
  events: string[];
  heard: string | null;
  secret: string | null;
  onNew: (account: PayPage["account"], secret: string | null) => void;
}) {
  const [open, setOpen] = useState(!heard);
  const [busy, setBusy] = useState(false);
  return (
    <section className={styles.part} aria-label="Know at once">
      {heard ? <h3>{`Razorpay tells us, last ${ago(heard)}`}</h3> : null}
      {open ? (
        <>
          <p className={styles.note}>
            {`Open Razorpay below in ${test ? "Test" : "Live"} Mode and add a new address there. Copy these three into it and save. Then ${
              test
                ? "a test payment shows on its link"
                : "a paid lead turns Won"
            } the same second and it says Connected here.${
              secret ? " Copy the secret now: it isn’t shown again." : ""
            }`}
          </p>
          <a
            className={styles.outside}
            href={HOOKS_AT}
            target="_blank"
            rel="noopener noreferrer"
            data-sx-feature="settings_razorpay_hooks_at"
          >
            Open this page at Razorpay
            <ExternalLink size={16} aria-hidden="true" />
          </a>
          <div className={styles.copies}>
            <CopyLine name="Address" value={address} shown={address} />
            {secret ? (
              <CopyLine name="Secret" value={secret} shown={secret} />
            ) : (
              <button
                type="button"
                className={styles.copy}
                disabled={busy}
                data-sx-feature="settings_razorpay_secret"
                onClick={() => {
                  setBusy(true);
                  newHook()
                    .then(
                      (next) => {
                        onNew(next.account, next.secret);
                      },
                      (error: unknown) => wrong("Not made", error),
                    )
                    .finally(() => setBusy(false));
                }}
              >
                <span>
                  <small>Secret, shown once when it was made</small>
                  <b>Lost it? Make a new one</b>
                </span>
                <ChevronRight size={19} aria-hidden="true" />
              </button>
            )}
            <CopyLine
              name="What to tick"
              value={events.join("\n")}
              shown={events.join("\n")}
            />
          </div>
        </>
      ) : (
        <button
          type="button"
          className={styles.quiet}
          data-sx-feature="settings_razorpay_hook_open"
          onClick={() => setOpen(true)}
        >
          See the address
        </button>
      )}
    </section>
  );
}

function Leave({
  onChange,
  onDone,
}: {
  onChange: () => void;
  onDone: (account: PayPage["account"]) => void;
}) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  return asking ? (
    <section className={styles.part} aria-label="Disconnect Razorpay">
      <p className={styles.note}>
        No new links can be made. Links that are out still work, and their
        payments still come in here.
      </p>
      <div className={styles.acts}>
        <button
          type="button"
          className={styles.danger}
          disabled={busy}
          data-sx-feature="settings_razorpay_disconnect_yes"
          onClick={() => {
            setBusy(true);
            disconnectPay()
              .then(
                ({ account }) => onDone(account),
                (error: unknown) => wrong("Not disconnected", error),
              )
              .finally(() => setBusy(false));
          }}
        >
          Disconnect
        </button>
        <button
          type="button"
          className={styles.quiet}
          disabled={busy}
          data-sx-feature="settings_razorpay_disconnect_no"
          onClick={() => setAsking(false)}
        >
          Keep it
        </button>
      </div>
    </section>
  ) : (
    <div className={styles.acts}>
      <button
        type="button"
        className={styles.quiet}
        data-sx-feature="settings_razorpay_change"
        onClick={onChange}
      >
        Change the keys
      </button>
      <button
        type="button"
        className={styles.quiet}
        data-sx-feature="settings_razorpay_disconnect"
        onClick={() => setAsking(true)}
      >
        Disconnect
      </button>
    </div>
  );
}

function Waiting() {
  return (
    <div className={styles.screen} aria-busy="true">
      <span className={cards.hidden} role="status">
        Loading
      </span>
      <div className={styles.head} aria-hidden="true">
        <Skeleton width={64} height={64} radius={18} />
        <div className={styles.ghost}>
          <Skeleton width="70%" height={26} />
          <Skeleton width="90%" height={16} />
        </div>
      </div>
      <Skeleton width="100%" height={56} radius={18} />
      <Skeleton width="100%" height={56} radius={18} />
      <Skeleton width="100%" height={60} radius={30} />
    </div>
  );
}
