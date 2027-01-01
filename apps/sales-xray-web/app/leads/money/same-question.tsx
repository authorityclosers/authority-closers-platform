"use client";

/**
 * "Same ₹4,000?": money came by a payment link, and the same amount was written
 * down by hand. Asked once, beside what is left, which counts it once until
 * then. "Yes, same" takes the typed one back; it stays in the list, struck out.
 */

import { useState } from "react";

import { useIPhoneApp } from "../../in-app-client";
import { saidSame, type PersonMoney, type SamePayment } from "./money-client";
import { rupees, whenWords } from "./money-words";
import { sayFailed } from "./say-failed";
import styles from "./same-question.module.css";
import { useOnce } from "./use-once";

export function SameQuestion({
  lead,
  ask,
  onDone,
}: {
  lead: string;
  ask: SamePayment;
  onDone: (next: PersonMoney) => void;
}) {
  const iPhone = useIPhoneApp();
  const [busy, setBusy] = useState(false);
  const once = useOnce();
  const answer = (same: boolean) => {
    setBusy(true);
    saidSame(lead, ask.pay_id, once.mark(ask.pay_id, same), same).then(
      (next) => {
        setBusy(false);
        onDone(next);
      },
      (error: unknown) => {
        once.failed(error);
        setBusy(false);
        sayFailed("Not saved", error);
      },
    );
  };
  const typed = whenWords(ask.typed_at);
  const linked = whenWords(ask.link_at);
  return (
    <section className={styles.ask} aria-label="One payment, or two?">
      <strong>Same {rupees(ask.amount)}?</strong>
      <p>
        {/* The iPhone app speaks of no payment links. */}
        {iPhone
          ? `It is here twice: ${typed} and ${linked}. Counted once until you say.`
          : `By link ${linked}, and written down ${typed}. Counted once until you say.`}
      </p>
      <div>
        <button
          type="button"
          disabled={busy}
          data-sx-feature="money_same_yes"
          onClick={() => answer(true)}
        >
          Yes, same
        </button>
        <button
          type="button"
          disabled={busy}
          data-sx-feature="money_same_no"
          onClick={() => answer(false)}
        >
          No, another
        </button>
      </div>
    </section>
  );
}
