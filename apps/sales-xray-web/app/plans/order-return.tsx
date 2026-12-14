"use client";

import { RefundRequest } from "../billing/refund-request";
import { CircleX, Clock3, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { AcquisitionShell } from "../acquisition-shell";
import {
  BillingError,
  idempotencyKey,
  liveBilling,
  type BillingClient,
} from "../billing/billing-api";
import type { Allowance, Order } from "../billing/contract";
import { count, day, formatMoney, minutes } from "../billing/money";
import { useWorkspaceAccess } from "../workspace-access";
import { AnimatedCountUp } from "./animated-count-up";
import styles from "./plans.module.css";
import { ResultSeal } from "./result-seal";
import { formatPurchaseMinutes } from "./purchase-time";
import { askFeedback } from "../feedback/ask";

const POLL_MS = 3_000;
const POLL_FOR_MS = 60_000;

type State =
  | { status: "loading" }
  | { status: "order"; order: Order; waited: boolean }
  | { status: "missing" }
  | { status: "error"; detail: string | null };

const settled = (order: Order) =>
  order.status !== "awaiting_payment" && order.status !== "confirming";

/** How long the confirmation stays clear before "How was buying your plan?". */
export const FEEDBACK_DELAY_MS = 10_000;

/**
 * Where the payment page sends the buyer back (C1 §2).
 * The server verifies payment; returning from checkout never grants minutes.
 * Polls every 3 s for a minute after the initial verification.
 */
export function OrderReturn({
  orderId,
  client = liveBilling,
  plansHref = "/plans",
  billingHref = "/account#billing",
}: {
  orderId: string | null;
  client?: BillingClient;
  plansHref?: string;
  /** Where Billing & receipts goes (the review fixture keeps its own). */
  billingHref?: string;
}) {
  const access = useWorkspaceAccess();
  return (
    <OrderReturnState
      key={JSON.stringify([orderId, access?.authenticated, access?.context])}
      orderId={orderId}
      client={client}
      plansHref={plansHref}
      billingHref={billingHref}
    />
  );
}

function OrderReturnState({
  orderId,
  client = liveBilling,
  plansHref = "/plans",
  billingHref = "/account#billing",
}: {
  orderId: string | null;
  client?: BillingClient;
  plansHref?: string;
  /** Where Billing & receipts goes (the review fixture keeps its own). */
  billingHref?: string;
}) {
  const access = useWorkspaceAccess();
  const authenticated = access?.authenticated === true;
  const [state, setState] = useState<State>({ status: "loading" });
  const [checking, setChecking] = useState(false);
  const verifyKey = useRef<string | null>(null);
  // Bumped after a refund is asked for, so the balance is read again.
  const [reads, setReads] = useState(0);
  const [balance, setBalance] = useState<{
    orderId: string;
    allowance: Allowance;
  } | null>(null);
  const paidId =
    state.status === "order" &&
    state.order.status === "paid" &&
    state.order.orderId === orderId
      ? orderId
      : null;

  useEffect(() => {
    if (!authenticated || !paidId) return;
    const controller = new AbortController();
    client
      .readUsage(controller.signal)
      .then((usage) => {
        if (!controller.signal.aborted)
          setBalance({ orderId: paidId, allowance: usage.allowance });
      })
      .catch(() => {});
    return () => controller.abort();
  }, [authenticated, client, paidId, reads]);

  // Reviews engine (owner, 23 Oct 2026): how buying went, once per order.
  // Asked after a pause, so the card never covers the confirmation's buttons
  // while the buyer reads it; leaving sooner skips it (QA, 23 Oct 2026).
  useEffect(() => {
    if (!paidId) return;
    const timer = setTimeout(
      () =>
        askFeedback("plan_purchase", {
          subject: `order:${paidId.replace(/[^A-Za-z0-9_.:-]/g, "-")}`.slice(
            0,
            64,
          ),
        }),
      FEEDBACK_DELAY_MS,
    );
    return () => clearTimeout(timer);
  }, [paidId]);

  useEffect(() => {
    if (!orderId || !authenticated) return;
    const controller = new AbortController();
    const started = Date.now();
    let timer: ReturnType<typeof setTimeout> | null = null;
    verifyKey.current ??= idempotencyKey();
    let first = true;
    const read = async () => {
      try {
        let order: Order;
        if (first) {
          first = false;
          try {
            order = await client.verifyOrder(orderId, verifyKey.current!);
          } catch (error) {
            if (!(error instanceof BillingError && error.status === 429))
              throw error;
            order = await client.readOrder(orderId, controller.signal);
          }
        } else order = await client.readOrder(orderId, controller.signal);
        if (controller.signal.aborted) return;
        const waited = Date.now() - started >= POLL_FOR_MS;
        setState({ status: "order", order, waited });
        if (!settled(order) && !waited) timer = setTimeout(read, POLL_MS);
      } catch (error) {
        if (controller.signal.aborted) return;
        if (
          error instanceof BillingError &&
          (error.status === 404 || error.status === 405 || error.status === 501)
        )
          setState({ status: "missing" });
        else
          setState({
            status: "error",
            detail: error instanceof BillingError ? error.detail : null,
          });
      }
    };
    void read();
    return () => {
      controller.abort();
      if (timer) clearTimeout(timer);
    };
  }, [authenticated, client, orderId]);

  // After a refund is asked for, the page says what is true now: the order's
  // refund state (no more "Changed your mind?") and the balance without the
  // payment's minutes (QA, 23 Oct 2026).
  const requestRefund = client.requestRefund
    ? async (paymentId: string, reason: string, key: string) => {
        const outcome = await client.requestRefund!(paymentId, reason, key);
        if (orderId)
          await client
            .readOrder(orderId)
            .then((next) =>
              setState({ status: "order", order: next, waited: true }),
            )
            .catch(() => {});
        setReads((value) => value + 1);
        return outcome;
      }
    : null;

  const check = async () => {
    if (!orderId || checking) return;
    setChecking(true);
    try {
      verifyKey.current ??= idempotencyKey();
      const order = await client.verifyOrder(orderId, verifyKey.current);
      setState({ status: "order", order, waited: true });
      verifyKey.current = null;
    } catch (error) {
      if (error instanceof BillingError && error.status === 429) return; // once per 10 s; the button says so
      setState({
        status: "error",
        detail: error instanceof BillingError ? error.detail : null,
      });
    } finally {
      setChecking(false);
    }
  };

  let body;
  if (!orderId || state.status === "missing") {
    body = (
      <>
        <CircleX className={styles.iconMuted} size={40} aria-hidden="true" />
        <h2>We can&apos;t find this order</h2>
        <p className={styles.hint}>
          If you just paid, your bank&apos;s confirmation may still be on its
          way. Your plan page shows the result as soon as it arrives.
        </p>
        <Link
          data-sx-feature="plans_order_return_go_to_plans"
          className={styles.primary}
          href={plansHref}
        >
          Go to plans
        </Link>
      </>
    );
  } else if (state.status === "loading") {
    body = (
      <>
        <h2>Confirming your payment</h2>
        <p className={styles.hint}>
          You are back from the payment page. We are waiting for the bank to
          confirm.
        </p>
        <div className={styles.skeleton} aria-hidden="true">
          <i />
          <i />
          <i />
        </div>
      </>
    );
  } else if (state.status === "error") {
    body = (
      <>
        <CircleX className={styles.iconMuted} size={40} aria-hidden="true" />
        <h2>We could not check the order</h2>
        <p className={styles.hint}>
          {state.detail ??
            "Please try again in a moment. No money moves because of this page."}
        </p>
        <button
          data-sx-feature="plans_order_return_check_again"
          type="button"
          className={styles.ghost}
          onClick={() => void check()}
          disabled={checking}
        >
          <RefreshCw size={14} aria-hidden="true" /> Check again
        </button>
      </>
    );
  } else {
    const { order } = state;
    const what =
      order.kind === "top_up"
        ? formatPurchaseMinutes(order.minutes, "top-up minutes")
        : `${order.planName}${order.interval ? `, ${order.interval === "month" ? "monthly" : "yearly"}` : ""}`;
    const refunded =
      order.refund?.state === "pending" || order.refund?.state === "refunded";
    if (order.status === "paid") {
      body = (
        <>
          <div className={styles.resultHead}>
            <ResultSeal tone={refunded ? "refund" : "good"} />
            <div>
              <h2>
                {!refunded
                  ? "Payment confirmed"
                  : order.refund?.state === "refunded"
                    ? "Refunded"
                    : "Refund requested"}
              </h2>
              <p className={styles.resultLead}>
                {refunded
                  ? `${formatMoney(order.amount)} goes back to the way you paid. This payment's minutes have left your balance.`
                  : `${what} · ${formatMoney(order.amount)}`}
              </p>
            </div>
          </div>
          {refunded ? null : <AnimatedCountUp targetMinutes={order.minutes} />}
          <dl className={`${styles.rows} ${styles.receipt}`}>
            <div>
              <dt>{order.kind === "top_up" ? "Top-up" : "Plan"}</dt>
              <dd>{what}</dd>
            </div>
            {order.account === "organisation" ? (
              <div>
                <dt>Seats</dt>
                <dd>{order.seats}</dd>
              </div>
            ) : null}
            <div>
              <dt>Order minutes</dt>
              <dd>{formatPurchaseMinutes(order.minutes)}</dd>
            </div>
            <div>
              <dt>New balance</dt>
              <dd>
                {balance?.orderId === order.orderId
                  ? balance.allowance.unlimited
                    ? `Unlimited · ${count(minutes(balance.allowance.committedSeconds))} min used or reserved by analyses.`
                    : formatPurchaseMinutes(
                        minutes(balance.allowance.availableSeconds),
                        "analysis minutes",
                      )
                  : "Your updated minutes are being confirmed"}
              </dd>
            </div>
            <div>
              <dt>Paid</dt>
              <dd>
                {formatMoney(order.amount)} ·{" "}
                {day(order.paidAt ?? order.createdAt)}
                {order.mode === "test" ? " · TEST" : ""}
              </dd>
            </div>
          </dl>
          <div className={styles.resultActions}>
            <Link
              data-sx-feature="plans_order_return_analyse_a_call"
              className={styles.pay}
              href="/new-analysis"
            >
              Analyse a call
            </Link>
            <div className={styles.resultLinks}>
              <Link
                data-sx-feature="plans_order_return_see_your_plan"
                className={styles.ghost}
                href={plansHref}
              >
                See your plan
              </Link>
              <Link
                data-sx-feature="plans_order_return_link_open"
                className={styles.ghost}
                href={billingHref}
              >
                Billing &amp; receipts
              </Link>
            </div>
          </div>
          {order.refund?.state === "available" && requestRefund ? (
            <div className={styles.refundNote}>
              <p>
                Changed your mind? You can ask for a full refund
                {order.refund.refundableUntil
                  ? ` until ${day(order.refund.refundableUntil)}`
                  : ""}{" "}
                if none of this payment&apos;s minutes are used.
              </p>
              <RefundRequest
                refund={order.refund}
                amount={formatMoney(order.amount)}
                onRequest={requestRefund}
                className={styles.copy}
              />
            </div>
          ) : null}
        </>
      );
    } else if (order.status === "failed" || order.status === "expired") {
      body = (
        <>
          <CircleX className={styles.iconBad} size={40} aria-hidden="true" />
          <h2>
            {order.status === "failed" ? "Payment failed" : "Order expired"}
          </h2>
          <p className={styles.hint}>
            We have not confirmed payment for this order. If your bank shows a
            debit, check its status before starting another payment.
          </p>
          <Link
            data-sx-feature="plans_order_return_back_to_plans"
            className={styles.primary}
            href={plansHref}
          >
            Back to plans
          </Link>
        </>
      );
    } else if (order.status === "needs_review") {
      body = (
        <>
          <Clock3 className={styles.iconMuted} size={40} aria-hidden="true" />
          <h2>We are checking this payment</h2>
          <p className={styles.hint}>
            Something about the payment did not match the order, so a person
            will look at it. Nothing is lost: we will add your minutes or return
            the money, and email you either way.
          </p>
          <Link
            data-sx-feature="plans_order_return_back_to_plans"
            className={styles.ghost}
            href={plansHref}
          >
            Back to plans
          </Link>
        </>
      );
    } else {
      body = (
        <>
          <h2>Confirming your payment</h2>
          <p className={styles.hint}>
            {order.status === "confirming"
              ? "The payment page reported success. We are waiting for the bank's confirmation to reach our server."
              : "You are back from the payment page. We are waiting for the bank to confirm."}{" "}
            This usually takes a few seconds, and you can keep using the app.
          </p>
          <dl className={styles.rows}>
            <div>
              <dt>{order.kind === "top_up" ? "Top-up" : "Plan"}</dt>
              <dd>{what}</dd>
            </div>
            <div>
              <dt>Amount</dt>
              <dd>
                {formatMoney(order.amount)}
                {order.mode === "test" ? " · TEST" : ""}
              </dd>
            </div>
          </dl>
          {state.waited ? (
            <button
              data-sx-feature="plans_order_return_check"
              type="button"
              className={styles.ghost}
              onClick={() => void check()}
              disabled={checking}
            >
              <RefreshCw size={14} aria-hidden="true" />{" "}
              {checking ? "Checking…" : "Check again"}
            </button>
          ) : (
            <div className={styles.skeleton} aria-hidden="true">
              <i />
              <i />
              <i />
            </div>
          )}
        </>
      );
    }
  }

  return (
    <AcquisitionShell
      authenticated={authenticated}
      homeHref="/"
      active="account"
      mobileFit={false}
    >
      <div className={styles.page} data-order-return>
        <div className={`${styles.panel} ${styles.result}`} aria-live="polite">
          {authenticated ? (
            body
          ) : (
            <>
              <h2>Sign in to see this order</h2>
              <Link
                data-sx-feature="plans_order_return_sign_in"
                className={styles.primary}
                href="/login"
              >
                Sign in
              </Link>
            </>
          )}
        </div>
      </div>
    </AcquisitionShell>
  );
}
