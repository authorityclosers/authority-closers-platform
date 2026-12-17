"use client";

/**
 * Revenue at risk (owner's order from the Dipak call, 18 Dec 2026): one calm
 * card on the team's Home. The team's leads, how many are in follow-up,
 * interested and not connected, and what the not-connected leads could be
 * worth: not connected × close rate × a typical deal, always marked as an
 * estimate. Dipak's example sets the defaults (3 wins per 100, ₹1 lakh a
 * win) until his rule box arrives; a typical deal set in Team controls is
 * used instead of ₹1 lakh. Nothing to tap; it reads what Home already asks
 * the server for, and stays away when there are no leads or the read fails.
 */

import { useHomeRead } from "./home-load";
import { inr, readRevenueTargets } from "./revenue-client";
import { readTeam } from "../leads/leads-client";
import styles from "./leakage-card.module.css";

/** Dipak's example: 3 wins in every 100 calls (18 Dec 2026). */
export const CLOSE_RATE = 3 / 100;
/** Dipak's example: ₹1 lakh a win, until the workspace sets its own. */
export const DEFAULT_DEAL = 100_000;

export type Leakage = {
  total: number;
  followUp: number;
  interested: number;
  notConnected: number;
  deal: number;
  /** Rupees the not-connected leads could bring: an estimate. */
  atRisk: number;
};

/** The stage keys a workspace on the standard pipeline counts leads under. */
const STANDARD = new Set([
  "new",
  "not_connected",
  "follow_up",
  "interested",
  "won",
  "lost",
  "junk",
]);

/** True when every counted stage is a standard one. A workspace with its own
 *  stages names them its own way, and the card cannot tell which one means
 *  "not connected" without the server, so it stays away rather than show 0. */
export function standardStages(byStage: Record<string, number>): boolean {
  return Object.keys(byStage).every((key) => STANDARD.has(key));
}

/** The card's numbers from the team's leads by stage and the typical deal. */
export function leakage(
  byStage: Record<string, number>,
  unassigned: number,
  typicalDeal: number | null | undefined,
): Leakage {
  const count = (key: string) => Math.max(0, byStage[key] ?? 0);
  const total =
    Object.values(byStage).reduce((sum, n) => sum + Math.max(0, n), 0) +
    Math.max(0, unassigned);
  const notConnected = count("not_connected");
  const deal = typicalDeal && typicalDeal > 0 ? typicalDeal : DEFAULT_DEAL;
  return {
    total,
    followUp: count("follow_up"),
    interested: count("interested"),
    notConnected,
    deal,
    atRisk: Math.round(notConnected * CLOSE_RATE * deal),
  };
}

export function LeakageCard() {
  const team = useHomeRead("team:stages", (signal) => readTeam(signal));
  const targets = useHomeRead("revenue:targets", (signal) =>
    readRevenueTargets(undefined, signal),
  );
  if (!team.value || !standardStages(team.value.by_stage)) return null;
  const shown = leakage(
    team.value.by_stage,
    team.value.unassigned ?? 0,
    targets.value?.typical_deal,
  );
  if (shown.total === 0) return null;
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
            At 3 wins per 100 and {inr(shown.deal)} a win
          </p>
        </>
      ) : (
        <p className={styles.basis}>No not-connected leads right now.</p>
      )}
    </section>
  );
}
