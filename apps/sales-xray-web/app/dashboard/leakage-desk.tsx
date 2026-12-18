/**
 * Revenue at risk on a computer: the card as it was before the phone's was
 * redrawn (leakage-card.tsx; 18 Dec 2026). The team's leads, how many are in
 * follow-up, interested and not connected, then the estimate. Nothing to tap.
 */

import type { Leakage } from "./leakage-card";
import { inr } from "./revenue-client";
import styles from "./leakage-desk.module.css";

export function LeakageDesk({ shown }: { shown: Leakage }) {
  const figures = [
    { key: "total", label: "Leads", value: shown.total },
    { key: "follow_up", label: "Follow-up", value: shown.followUp },
    { key: "interested", label: "Interested", value: shown.interested },
    { key: "not_connected", label: "Not connected", value: shown.notConnected },
  ];
  return (
    <section
      className={styles.card}
      aria-labelledby="leakage-title"
      data-leakage=""
    >
      <div className={styles.head}>
        <h2 id="leakage-title">Revenue at risk</h2>
        <span className={styles.estimate}>Estimate</span>
      </div>
      <ul className={styles.figures}>
        {figures.map((figure) => (
          <li key={figure.key} data-leak={figure.key}>
            <strong>{figure.value.toLocaleString("en-IN")}</strong>
            <span>{figure.label}</span>
          </li>
        ))}
      </ul>
      {shown.notConnected > 0 ? (
        <>
          <p className={styles.risk}>
            <strong>{inr(shown.atRisk)}</strong>
            <span>
              could come from the {shown.notConnected.toLocaleString("en-IN")}{" "}
              not-connected {shown.notConnected === 1 ? "lead" : "leads"}
            </span>
          </p>
          <p className={styles.basis}>
            At 5 wins per 100 and {inr(shown.deal)} a win
          </p>
        </>
      ) : (
        <p className={styles.basis}>No not-connected leads right now.</p>
      )}
    </section>
  );
}
