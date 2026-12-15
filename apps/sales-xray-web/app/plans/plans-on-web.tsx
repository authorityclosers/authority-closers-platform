"use client";

import Link from "next/link";

import { usePlansOnWebLine } from "../purchase-policy";
import { PurchaseShell } from "./purchase-shell";
import styles from "./plans.module.css";

/** What the Google Play app shows instead of plans or prices: no buying in the app. */
export function PlansOnWeb() {
  const line = usePlansOnWebLine();
  return (
    <PurchaseShell backHref="/">
      <div className={styles.page}>
        <section className={styles.panel} role="status">
          <h2>Your plan</h2>
          {line ? <p className={styles.hint}>{line}</p> : null}
          <div className={styles.actions}>
            <Link
              data-sx-feature="plans_on_web_see_your_minutes"
              className={styles.primary}
              href="/settings/plan"
            >
              See your minutes
            </Link>
          </div>
        </section>
      </div>
    </PurchaseShell>
  );
}
