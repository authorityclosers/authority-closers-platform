"use client";

/**
 * Revenue at risk (owner's order from the Dipak call, 18 Dec 2026): one calm
 * card on the team's Home. What the not-connected leads could be worth leads
 * the card: not connected × close rate × a typical deal, always marked as an
 * estimate. Dipak sets the defaults (5 wins per 100, ₹1 lakh a win) until his
 * rule box arrives; a typical deal set in Team controls is used instead of
 * ₹1 lakh. Then the way to act on it (owner, live bench, 18 Dec 2026: "polish
 * the Revenue at Risk"): one button a side, each with exactly the count its
 * list opens with. The team's leads, interested and follow-up sit below. It
 * stays away when there are no leads or the read fails. Computers keep the
 * card they had (leakage-desk.tsx).
 */

import { ChevronRight, LogIn, Snowflake, Users } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, type CSSProperties } from "react";

import { StageGlyph } from "../leads/journey/stage-glyph";
import { readLeads, readTeam } from "../leads/leads-client";
import { useDesk } from "../ui/desk";
import { useHomeRead } from "./home-load";
import { inr, readRevenueTargets } from "./revenue-client";
import { LeakageDesk } from "./leakage-desk";
import { RiskFire } from "./risk-fire";
import { leadsHref } from "./seller-home";
import { shortCount } from "../performance/short-count";
import styles from "./leakage-card.module.css";

/** Dipak's rule: 5 wins in every 100 calls (18 Dec 2026, 04:30 IST). */
export const CLOSE_RATE = 5 / 100;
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

/** Past the end of any list: the server answers with the count and no leads. */
const COUNT_ONLY = 100_000;

const SIDES = [
  { key: "inbound", label: "Inbound", Icon: LogIn },
  { key: "cold", label: "Cold", Icon: Snowflake },
] as const;

/** How many of the team's not-connected leads each side's list opens with. */
async function readSides(signal: AbortSignal) {
  const [inbound, cold] = await Promise.all(
    SIDES.map(({ key }) =>
      readLeads(
        {
          scope: "team",
          offset: COUNT_ONLY,
          more: { side: key, view: "all", step: "not_connected" },
        },
        signal,
      ).then((page) => page.total),
    ),
  );
  return { inbound, cold };
}

/** Out of 100 round the ring: the space between its two arcs. */
const GAP = 5;

/** The two arcs' lengths out of 100 round the ring, with room for their round
 *  ends; one side alone closes the ring. */
export function arcs(inbound: number, cold: number): [number, number] {
  const total = inbound + cold;
  if (!total) return [0, 0];
  if (!inbound) return [0, 100];
  if (!cold) return [100, 0];
  const room = 100 - GAP * 2;
  const first = Math.min(room - 1, Math.max(1, (inbound / total) * room));
  return [first, room - first];
}

/** The money inside a ring of the not-connected leads, split into Inbound and
 *  Cold in the colours of their rows. It draws once, when it is on screen. */
function RiskRing({
  amount,
  split,
}: {
  amount: string;
  split: { inbound: number; cold: number } | null;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    if (typeof IntersectionObserver === "undefined") {
      const frame = requestAnimationFrame(() => setSeen(true));
      return () => cancelAnimationFrame(frame);
    }
    const watcher = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        setSeen(true);
        watcher.disconnect();
      },
      { threshold: 0.6 },
    );
    watcher.observe(node);
    return () => watcher.disconnect();
  }, []);
  const [inbound, cold] = split ? arcs(split.inbound, split.cold) : [0, 0];
  const lead = inbound && cold ? GAP / 2 : 0;
  const drawn = [
    { side: "inbound", length: inbound, from: lead },
    { side: "cold", length: cold, from: inbound + lead + (lead ? GAP : 0) },
  ];
  return (
    <div
      ref={ref}
      className={styles.ring}
      data-seen={seen && split ? "" : undefined}
    >
      <svg viewBox="0 0 120 120" fill="none" aria-hidden="true">
        <circle className={styles.track} cx="60" cy="60" r="54" />
        {drawn.map((arc) =>
          arc.length ? (
            <circle
              key={arc.side}
              className={styles.arc}
              data-side={arc.side}
              cx="60"
              cy="60"
              r="54"
              pathLength="100"
              transform={`rotate(${-90 + arc.from * 3.6} 60 60)`}
              style={{ "--length": arc.length } as CSSProperties}
            />
          ) : null,
        )}
      </svg>
      <strong data-size={ringSize(amount)}>{amount}</strong>
    </div>
  );
}

export function LeakageCard() {
  const team = useHomeRead("team:stages", (signal) => readTeam(signal));
  const targets = useHomeRead("revenue:targets", (signal) =>
    readRevenueTargets(undefined, signal),
  );
  const desk = useDesk();
  if (!team.value || !standardStages(team.value.by_stage)) return null;
  const shown = leakage(
    team.value.by_stage,
    team.value.unassigned ?? 0,
    targets.value?.typical_deal,
  );
  if (shown.total === 0) return null;
  return desk ? <LeakageDesk shown={shown} /> : <LeakagePhone shown={shown} />;
}

function LeakagePhone({ shown }: { shown: Leakage }) {
  const sides = useHomeRead("leakage:sides", readSides);
  const open = shown.notConnected > 0;
  // Until the sides are counted, both rows hold their places.
  const ways = SIDES.map((side) => ({
    ...side,
    count: sides.value ? sides.value[side.key] : null,
  })).filter((side) => side.count !== 0);
  const figures = [
    {
      key: "total",
      label: "Leads",
      value: shown.total,
      icon: (
        <span className={styles.all} aria-hidden="true">
          <Users size={24} strokeWidth={2} />
        </span>
      ),
    },
    {
      key: "interested",
      label: "Interested",
      value: shown.interested,
      icon: <StageGlyph kind="interested" size={40} />,
    },
    {
      key: "follow_up",
      label: "Follow-up",
      value: shown.followUp,
      icon: <StageGlyph kind="follow_up" size={40} />,
    },
  ];
  return (
    <section
      className={styles.card}
      aria-labelledby="leakage-title"
      data-leakage=""
      data-open={open ? "" : undefined}
    >
      {open ? <RiskFire /> : null}
      <div className={styles.head}>
        <h2 id="leakage-title">Revenue at risk</h2>
        <p>Estimate · 5 wins in 100, {inr(shown.deal)} a win</p>
      </div>
      <div className={styles.halves}>
        <div className={styles.money} data-ignite="">
          <RiskRing amount={inr(shown.atRisk)} split={sides.value} />
          <p data-leak="not_connected">
            <strong>{shortCount(shown.notConnected)}</strong> not connected
          </p>
        </div>
        {open ? (
          <div className={styles.ways}>
            {ways.map((side) => (
              <Link
                key={side.key}
                data-sx-feature="home_revenue_at_risk_open_side"
                className={styles.way}
                data-side={side.key}
                href={leadsHref(side.key, {
                  view: "all",
                  step: "not_connected",
                })}
                aria-label={`${side.count === null ? "" : `${shortCount(side.count)} `}${side.label} leads not connected`}
              >
                <span className={styles.wayIcon} aria-hidden="true">
                  <side.Icon size={18} strokeWidth={2.2} />
                </span>
                <span className={styles.wayWords}>
                  <b>
                    {side.count === null ? "\u00a0" : shortCount(side.count)}
                  </b>
                  <span>{side.label}</span>
                </span>
                <ChevronRight size={16} strokeWidth={2.4} aria-hidden="true" />
              </Link>
            ))}
          </div>
        ) : (
          <p className={styles.clear}>
            Nothing at risk. No lead is waiting on Not connected.
          </p>
        )}
      </div>
      <ul className={styles.figures}>
        {figures.map((figure) => (
          <li key={figure.key} data-leak={figure.key}>
            {figure.icon}
            <strong>{shortCount(figure.value)}</strong>
            <span>{figure.label}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The amount keeps clear of its ring: "₹5,000" is already a step smaller. */
export function ringSize(amount: string): "mid" | "long" | undefined {
  if (amount.length > 6) return "long";
  return amount.length > 5 ? "mid" : undefined;
}
