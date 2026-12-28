"use client";

/**
 * "Same money?": a person wrote down what was given back, and Razorpay told of
 * a refund of another amount. It can be a part of it. Asked once, under the
 * link; until then the smaller sum counts.
 */

import { useState } from "react";

import { notify } from "../../notice-center";
import { rupees, whenWords } from "../money/money-words";
import styles from "../money/same-question.module.css";
import { saidSameRefund } from "./pay-client";
import {
  ProductsError,
  type LeadSales,
  type SameRefund,
} from "./products-client";

export function SameRefundQuestion({
  lead,
  ask,
  onDone,
}: {
  lead: string;
  ask: SameRefund;
  onDone: (sales: LeadSales) => void;
}) {
  const [busy, setBusy] = useState(false);
  const day = whenWords(ask.at);
  const answer = async (same: boolean) => {
    setBusy(true);
    try {
      onDone(await saidSameRefund(lead, ask.refund_id, same));
    } catch (error) {
      notify({
        id: "same-refund",
        tone: "error",
        title: "Not saved",
        message: error instanceof ProductsError ? error.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className={styles.ask} aria-label="One refund, or two?">
      <strong>Is this in the {rupees(ask.written)} you gave back?</strong>
      <p>
        Razorpay gave back {rupees(ask.amount)}{" "}
        {/^\d/.test(day) ? `on ${day}` : day}. Counted once until you say.
      </p>
      <div>
        <button
          type="button"
          disabled={busy}
          data-sx-feature="refund_same_yes"
          onClick={() => void answer(true)}
        >
          Yes, same
        </button>
        <button
          type="button"
          disabled={busy}
          data-sx-feature="refund_same_no"
          onClick={() => void answer(false)}
        >
          No, another
        </button>
      </div>
    </section>
  );
}
