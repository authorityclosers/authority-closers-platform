"use client";

/**
 * Settings › Payments (owner, 19 Dec 2026: a sale is a sale once the money is
 * in). When Won needs a confirmed payment, the workspace's Razorpay account
 * (heard through its signed webhook; no Razorpay key is ever asked for), and
 * the payments that wait for a person: to check, or with no lead yet.
 */
import { useCallback, useEffect, useState } from "react";

import { AppLogo, SwitchRow } from "../leads/app-card";
import { searchDesk } from "../leads/leads-client";
import { notify } from "../notice-center";
import {
  Badge,
  Button,
  Dialog,
  Field,
  List,
  Panel,
  Row,
  Segmented,
  SkeletonRow,
} from "../ui/kit";
import { dayWords } from "./ai-apps-client";
import { CopyButton } from "./copy-button";
import {
  connectRazorpay,
  decidePayment,
  disconnectRazorpay,
  linkPayment,
  methodWords,
  money,
  readPayments,
  readPaySettings,
  savePayRules,
  stateWords,
  type PayConnected,
  type Payment,
  type PaymentsPage,
  type PaymentsView,
  type PaySettings,
  type WonNeeds,
} from "./payments-client";
import styles from "./payments.module.css";

const WON_WORDS: Record<WonNeeds, string> = {
  nothing: "Anyone can mark Won without one.",
  apps: "API keys and AI apps wait for the money. Your team can still mark Won.",
  everyone: "Nobody can mark Won until the money is confirmed.",
};

function failed(title: string) {
  return (reason: unknown) =>
    notify({
      id: "payments",
      tone: "error",
      title,
      message:
        reason instanceof Error && reason.message
          ? reason.message
          : "Try again in a moment.",
    });
}

export function PaymentsSection() {
  const [current, setCurrent] = useState<PaySettings | null>(null);
  const load = useCallback((signal?: AbortSignal) => {
    readPaySettings(signal).then(setCurrent, (reason: unknown) => {
      if (!signal?.aborted) failed("Payments did not load")(reason);
    });
  }, []);
  useEffect(() => {
    const control = new AbortController();
    load(control.signal);
    return () => control.abort();
  }, [load]);
  return (
    <div className={styles.page}>
      <WonRule current={current} onSaved={setCurrent} />
      <Razorpay current={current} onChanged={load} />
      <PaymentsList />
    </div>
  );
}

function WonRule({
  current,
  onSaved,
}: {
  current: PaySettings | null;
  onSaved: (next: PaySettings) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [least, setLeast] = useState<string | null>(null);
  if (!current)
    return (
      <Panel title="When is a lead Won?">
        <div className={styles.body} aria-busy="true">
          <SkeletonRow />
          <SkeletonRow />
        </div>
      </Panel>
    );
  const locked = busy || !current.can_change;
  const save = (next: Partial<PaySettings>) => {
    const before = current;
    // Shown at once, put back if it wasn't saved.
    onSaved({ ...current, ...next });
    setBusy(true);
    savePayRules({ ...current, ...next })
      .then(onSaved, (reason: unknown) => {
        onSaved(before);
        failed("Not saved")(reason);
      })
      .finally(() => setBusy(false));
  };
  const typed = (least ?? String(current.min_amount)).replace(/[₹,\s]/g, "");
  const amount = /^\d{1,12}$/.test(typed) ? Number(typed) : 0;
  const saveLeast = () => {
    if (amount >= 1 && amount !== current.min_amount)
      save({ min_amount: amount });
    setLeast(null);
  };
  return (
    <Panel title="When is a lead Won?">
      <div className={styles.body}>
        <div className={styles.rule}>
          <strong>Who needs a confirmed payment</strong>
          {/* Not allowed to change it: the choice as words, never dead buttons. */}
          {current.can_change ? (
            <Segmented
              data-sx-feature="settings_payments_won_rule"
              telemetryValues={["nothing", "apps", "everyone"]}
              label="Who needs a confirmed payment before Won"
              value={current.won_needs}
              onChange={(won_needs) => {
                if (!busy && won_needs !== current.won_needs)
                  save({ won_needs });
              }}
              items={[
                { key: "nothing", label: "Nobody" },
                { key: "apps", label: "Apps" },
                { key: "everyone", label: "Everyone" },
              ]}
            />
          ) : null}
          <p className={styles.note}>{WON_WORDS[current.won_needs]}</p>
        </div>
      </div>
      <SwitchRow
        data-sx-feature="settings_payments_auto_won"
        label="Mark Won when the money arrives"
        hint="The lead moves to Won with the amount that was paid."
        checked={current.auto_won}
        disabled={locked}
        onChange={(auto_won) => save({ auto_won })}
      />
      <div className={styles.body}>
        <Field
          label="Smallest payment that counts as a sale"
          hint="A lead's payments are added up."
        >
          <span className={styles.rupees}>
            <span aria-hidden="true">₹</span>
            <input
              data-sx-feature="settings_payments_min_amount"
              inputMode="numeric"
              autoComplete="off"
              maxLength={16}
              value={least ?? current.min_amount.toLocaleString("en-IN")}
              disabled={locked}
              aria-invalid={least !== null && amount < 1}
              onChange={(event) => setLeast(event.target.value)}
              onBlur={saveLeast}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
              }}
            />
          </span>
        </Field>
      </div>
    </Panel>
  );
}

function Razorpay({
  current,
  onChanged,
}: {
  current: PaySettings | null;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<PayConnected | null>(null);
  const [ending, setEnding] = useState<string | null>(null);
  const connect = (mode: "live" | "test") => {
    setBusy(true);
    connectRazorpay(mode)
      .then((next) => {
        setMade(next);
        onChanged();
      }, failed("Not connected"))
      .finally(() => setBusy(false));
  };
  const accounts = current?.accounts ?? [];
  const has = (mode: "live" | "test") =>
    accounts.some((account) => account.mode === mode);
  const mayConnect = Boolean(current?.can_change && current.can_connect);
  return (
    <Panel title="Razorpay">
      {current === null ? (
        <div className={styles.body} aria-busy="true">
          <SkeletonRow />
        </div>
      ) : (
        <>
          {accounts.length ? (
            <List label="Razorpay accounts">
              {accounts.map((account) => (
                <Row
                  key={account.account_id}
                  icon={<AppLogo brands={["razorpay"]} size={36} />}
                  title={
                    account.mode === "live" ? "Live payments" : "Test payments"
                  }
                  meta={[
                    account.last_event_at
                      ? `Last heard ${dayWords(account.last_event_at)}`
                      : "Waiting for the first payment",
                  ]}
                  end={
                    current.can_change ? (
                      <Button
                        data-sx-feature="settings_payments_disconnect_open"
                        variant="ghost"
                        onClick={() => setEnding(account.account_id)}
                      >
                        Disconnect
                      </Button>
                    ) : null
                  }
                />
              ))}
            </List>
          ) : (
            <div className={styles.offer}>
              <AppLogo brands={["razorpay"]} />
              <p>
                Razorpay tells Sales XRay when a payment arrives, and it finds
                the lead by itself.
              </p>
            </div>
          )}
          {made ? <RazorpaySteps made={made} /> : null}
          {mayConnect && !made && !(has("live") && has("test")) ? (
            <div className={styles.actions}>
              {has("live") ? null : (
                <Button
                  data-sx-feature="settings_payments_connect_live"
                  variant="primary"
                  disabled={busy}
                  onClick={() => connect("live")}
                >
                  Connect Razorpay
                </Button>
              )}
              {has("test") ? null : (
                <Button
                  data-sx-feature="settings_payments_connect_test"
                  variant="secondary"
                  disabled={busy}
                  onClick={() => connect("test")}
                >
                  Try in Test mode
                </Button>
              )}
            </div>
          ) : null}
        </>
      )}
      <Dialog
        data-sx-feature="settings_payments_disconnect"
        open={ending !== null}
        title="Disconnect Razorpay?"
        description="New payments stop arriving here. The ones already here stay. Delete the webhook in Razorpay too."
        onClose={() => setEnding(null)}
        actions={
          <>
            <Button
              data-sx-feature="settings_payments_disconnect_keep"
              onClick={() => setEnding(null)}
            >
              Keep it
            </Button>
            <Button
              data-sx-feature="settings_payments_disconnect_confirm"
              variant="primary"
              disabled={busy}
              onClick={() => {
                if (!ending) return;
                setBusy(true);
                disconnectRazorpay(ending)
                  .then(() => {
                    setEnding(null);
                    setMade(null);
                    onChanged();
                  }, failed("Not disconnected"))
                  .finally(() => setBusy(false));
              }}
            >
              Disconnect
            </Button>
          </>
        }
      />
    </Panel>
  );
}

/** The two things to paste in Razorpay. The secret shows only now. */
function RazorpaySteps({ made }: { made: PayConnected }) {
  return (
    <div className={styles.setup} role="status">
      <ol className={styles.steps}>
        <li>
          In Razorpay{made.account.mode === "test" ? " (Test mode)" : ""}, open
          Account &amp; Settings, then Webhooks, then Add New Webhook.
        </li>
        <li>
          Paste these two.
          <span className={styles.paste}>
            <small>Webhook URL</small>
            <code>{made.account.url}</code>
            <CopyButton text={made.account.url} label="Copy the webhook URL" />
          </span>
          <span className={styles.paste}>
            <small>Secret, shown only now</small>
            <code>{made.secret}</code>
            <CopyButton text={made.secret} label="Copy the secret" />
          </span>
        </li>
        <li>
          Tick these events, then save:
          <span className={styles.events}>
            {made.events.map((event) => (
              <code key={event}>{event}</code>
            ))}
          </span>
        </li>
      </ol>
      <p className={styles.note}>
        Put the lead&apos;s id in the payment link&apos;s reference or notes for
        a sure match. Without it, the buyer&apos;s phone or email finds the
        lead.
      </p>
    </div>
  );
}

const NOTHING: Record<PaymentsView, string> = {
  waiting: "Nothing to check.",
  no_lead: "Every payment has its lead.",
  all: "No payments yet.",
};

function PaymentsList() {
  const [view, setView] = useState<PaymentsView>("waiting");
  const [page, setPage] = useState<PaymentsPage | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [linking, setLinking] = useState<Payment | null>(null);
  const load = useCallback((next: PaymentsView, signal?: AbortSignal) => {
    readPayments(next, 0, signal).then(setPage, (reason: unknown) => {
      if (!signal?.aborted) failed("Payments did not load")(reason);
    });
  }, []);
  useEffect(() => {
    const control = new AbortController();
    load(view, control.signal);
    return () => control.abort();
  }, [view, load]);
  const decide = (payment: Payment, decision: "confirm" | "reject") => {
    setBusy(payment.payment_id);
    decidePayment(payment.payment_id, decision)
      .then(() => load(view), failed("Not saved"))
      .finally(() => setBusy(null));
  };
  const more = () => {
    if (!page?.next_offset) return;
    readPayments(view, page.next_offset).then(
      (next) =>
        setPage({ ...next, payments: [...page.payments, ...next.payments] }),
      failed("More payments did not load"),
    );
  };
  const count = (n: number | undefined) => (n ? ` ${n}` : "");
  return (
    <Panel title="Payments">
      <div className={styles.body}>
        <Segmented
          data-sx-feature="settings_payments_view"
          telemetryValues={["waiting", "no_lead", "all"]}
          label="Which payments"
          value={view}
          onChange={(next) => {
            if (next === view) return;
            setPage((now) => (now ? { ...now, payments: [] } : now));
            setView(next);
          }}
          items={[
            { key: "waiting", label: `To check${count(page?.waiting)}` },
            { key: "no_lead", label: `No lead${count(page?.no_lead)}` },
            { key: "all", label: "All" },
          ]}
        />
      </div>
      {page === null ? (
        <div className={styles.body} aria-busy="true">
          <SkeletonRow />
          <SkeletonRow />
        </div>
      ) : page.payments.length === 0 ? (
        <p className={styles.empty}>{NOTHING[view]}</p>
      ) : (
        <List label="Payments">
          {page.payments.map((payment) => (
            <Row
              key={payment.payment_id}
              title={
                <>
                  {money(payment.amount_minor, payment.currency)}
                  <span className={styles.who}>
                    {payment.lead_name ?? payment.payer ?? "No lead"}
                  </span>
                </>
              }
              href={payment.lead_id ? `/leads/${payment.lead_id}` : undefined}
              data-sx-feature="settings_payments_open_lead"
              meta={[
                methodWords(payment.method),
                dayWords(payment.paid_at),
                payment.reported_by ? `from ${payment.reported_by}` : null,
                payment.reference ?? payment.razorpay_payment_id,
              ]}
              end={
                payment.status === "waiting" && payment.can_decide ? (
                  <span className={styles.decide}>
                    <Button
                      data-sx-feature="settings_payments_reject"
                      variant="ghost"
                      disabled={busy === payment.payment_id}
                      onClick={() => decide(payment, "reject")}
                    >
                      Not received
                    </Button>
                    <Button
                      data-sx-feature="settings_payments_confirm"
                      variant="primary"
                      disabled={busy === payment.payment_id}
                      onClick={() => decide(payment, "confirm")}
                    >
                      Received
                    </Button>
                  </span>
                ) : view === "no_lead" ? (
                  <Button
                    data-sx-feature="settings_payments_choose_lead"
                    onClick={() => setLinking(payment)}
                  >
                    Choose lead
                  </Button>
                ) : (
                  <Badge tone={stateWords(payment).tone}>
                    {stateWords(payment).words}
                  </Badge>
                )
              }
            />
          ))}
        </List>
      )}
      {page?.next_offset && page.payments.length ? (
        <div className={styles.actions}>
          <Button
            data-sx-feature="settings_payments_more"
            data-sx-kind="more"
            onClick={more}
          >
            Show more
          </Button>
        </div>
      ) : null}
      <ChooseLead
        payment={linking}
        onClose={() => setLinking(null)}
        onDone={() => {
          setLinking(null);
          load(view);
        }}
      />
    </Panel>
  );
}

type Found = Awaited<ReturnType<typeof searchDesk>>["leads"];

function ChooseLead({
  payment,
  onClose,
  onDone,
}: {
  payment: Payment | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const [words, setWords] = useState("");
  const [found, setFound] = useState<Found>([]);
  const [busy, setBusy] = useState(false);
  const asked = words.trim();
  useEffect(() => {
    if (!payment || asked.length < 2) return;
    const control = new AbortController();
    const timer = window.setTimeout(() => {
      searchDesk(asked, control.signal).then(
        (next) => setFound(next.leads),
        () => undefined,
      );
    }, 250);
    return () => {
      window.clearTimeout(timer);
      control.abort();
    };
  }, [payment, asked]);
  const close = () => {
    setWords("");
    setFound([]);
    onClose();
  };
  return (
    <Dialog
      data-sx-feature="settings_payments_lead_search"
      open={payment !== null}
      title={
        payment
          ? `Who paid ${money(payment.amount_minor, payment.currency)}?`
          : "Who paid?"
      }
      onClose={close}
    >
      <Field label="Name or phone">
        <input
          data-sx-search=""
          data-sx-feature="settings_payments_lead_words"
          type="search"
          autoComplete="off"
          value={words}
          onChange={(event) => setWords(event.target.value)}
        />
      </Field>
      {asked.length >= 2 ? (
        <List label="Leads">
          {found.slice(0, 6).map((lead) => (
            <Row
              key={lead.lead_id}
              title={lead.name}
              meta={[
                lead.stage_label,
                lead.phone_last4 ? `•••• ${lead.phone_last4}` : null,
              ]}
              end={
                <Button
                  data-sx-feature="settings_payments_lead_pick"
                  variant="primary"
                  disabled={busy}
                  onClick={() => {
                    if (!payment) return;
                    setBusy(true);
                    linkPayment(payment.payment_id, lead.lead_id)
                      .then(() => {
                        setWords("");
                        setFound([]);
                        onDone();
                      }, failed("Not matched"))
                      .finally(() => setBusy(false));
                  }}
                >
                  This one
                </Button>
              }
            />
          ))}
        </List>
      ) : null}
    </Dialog>
  );
}
