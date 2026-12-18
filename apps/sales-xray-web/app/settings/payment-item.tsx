"use client";

/**
 * One payment in a list: the amount and its state on one line, who and how
 * under it, and what can be done on a line of its own, so nothing is squeezed
 * on a phone. Settings › Payments and the lead's own sheet share it.
 */
import Link from "next/link";
import type { ReactNode } from "react";

import { Badge } from "../ui/kit";
import { dayWords } from "./ai-apps-client";
import {
  methodWords,
  money,
  stateWords,
  type Payment,
} from "./payments-client";
import styles from "./payment-item.module.css";

export function PaymentItem({
  payment,
  who,
  href,
  children,
}: {
  payment: Payment;
  /** Whose money it is, where the list holds more than one lead. */
  who?: string;
  href?: string;
  /** Its buttons, when there is something to do. */
  children?: ReactNode;
}) {
  const state = stateWords(payment);
  const about = [
    payment.confirmed_by === "razorpay"
      ? "Razorpay"
      : methodWords(payment.method),
    dayWords(payment.paid_at),
    payment.reported_by ? `from ${payment.reported_by}` : null,
  ].filter(Boolean);
  const proof = payment.reference ?? payment.razorpay_payment_id;
  return (
    <li className={styles.item}>
      <span className={styles.top}>
        <strong>{money(payment.amount_minor, payment.currency)}</strong>
        <Badge tone={state.tone}>{state.words}</Badge>
      </span>
      {who ? (
        href ? (
          <Link
            href={href}
            className={styles.who}
            data-sx-feature="settings_payments_open_lead"
          >
            {who}
          </Link>
        ) : (
          <span className={styles.who}>{who}</span>
        )
      ) : null}
      <small>{about.join(" · ")}</small>
      {proof ? <small className={styles.proof}>{proof}</small> : null}
      {children ? <span className={styles.actions}>{children}</span> : null}
    </li>
  );
}
