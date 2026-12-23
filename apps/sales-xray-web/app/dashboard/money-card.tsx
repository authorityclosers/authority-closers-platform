"use client";

/**
 * Money in your leads: the owner's two figures side by side on the team's Home,
 * on a phone and in the New layout on a computer. Slipping away: leads that did
 * not connect and follow-ups that are late. Can still come: the interested ones
 * and the follow-ups still on time. Each lead counts once, so a late one is
 * slipping and no longer coming. The money is an estimate, 5 wins in 100 at the
 * workspace's typical deal (₹1 lakh until it sets one). The title opens Revenue
 * leakage, which says why and how much from the company's own leads: a sum of its
 * own, so the two figures are no doors to it. The line with the estimate opens it
 * where a sale's worth is set. A workspace without that report keeps the small
 * sheet for it. Every count opens the list it counts, on the lead type Home shows.
 */

import {
  AlarmClock,
  CalendarClock,
  ChevronRight,
  Pencil,
  PhoneMissed,
  ThumbsUp,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { useId, useState } from "react";

import { useLeakageDoor } from "../leakage/leakage-door";
import { LEAKAGE_HREF, LEAKAGE_SALE_HREF } from "../leakage/leaky-pipe";
import { deskRequest, type LeadPage } from "../leads/leads-client";
import { shortCount } from "../performance/short-count";
import { useDesktopUi } from "../shell/calm/desktop-ui";
import { useDesk } from "../ui/desk";
import { late } from "../ui/late";
import { ReadyParts } from "../ui/ready-parts";
import { useHomeRead } from "./home-load";
import { sideParam, type FloorSide } from "./home-side";
import styles from "./money-card.module.css";
import { COUNT_ONLY, LATE_LEADS } from "./overdue";
import { inr, readRevenueTargets, type RevenueTargets } from "./revenue-client";
import { RiskFire } from "./risk-fire";
import { leadsHref } from "./seller-home";

const DealSheet = late(() =>
  import("./money-deal-sheet").then((module) => module.DealSheet),
);
/** What a tap on the card opens. */
const DEAL = [DealSheet];

/** 5 wins in every 100 leads, until the owner gives another rule. */
export const CLOSE_RATE = 5 / 100;
/** ₹1 lakh a win, until the workspace sets its own. */
export const DEFAULT_DEAL = 100_000;

/** The team's leads by stage: all of them, and those past their next step. */
export type LeadCounts = {
  all: Record<string, number>;
  late: Record<string, number>;
};

export type Money = {
  /** Rupees one win is worth in the estimate. */
  deal: number;
  slipping: {
    worth: number;
    leads: number;
    notConnected: number;
    late: number;
  };
  coming: {
    worth: number;
    leads: number;
    interested: number;
    followUp: number;
  };
};

/** Both figures from the team's leads and the typical deal, each lead once. */
export function moneyIn(
  { all, late }: LeadCounts,
  typicalDeal: number | null | undefined,
): Money {
  const count = (from: Record<string, number>, key: string) =>
    Math.max(0, from[key] ?? 0);
  const deal = typicalDeal && typicalDeal > 0 ? typicalDeal : DEFAULT_DEAL;
  const worth = (leads: number) => Math.round(leads * CLOSE_RATE * deal);
  const lateAll = Object.keys(late).reduce(
    (sum, key) => sum + count(late, key),
    0,
  );
  const notConnected = count(all, "not_connected");
  const interested = count(all, "interested");
  const followUp = count(all, "follow_up");
  const slipping = notConnected + lateAll - count(late, "not_connected");
  const coming = Math.max(
    0,
    interested +
      followUp -
      count(late, "interested") -
      count(late, "follow_up"),
  );
  return {
    deal,
    slipping: {
      worth: worth(slipping),
      leads: slipping,
      notConnected,
      late: lateAll,
    },
    coming: { worth: worth(coming), leads: coming, interested, followUp },
  };
}

async function readCounts(
  side: FloorSide,
  fresh: boolean,
  signal: AbortSignal,
): Promise<LeadCounts> {
  const read = (more: string) =>
    deskRequest<LeadPage>(
      `/leads?scope=team${sideParam(side)}${more}${fresh ? "&fresh=1" : ""}&offset=${COUNT_ONLY}`,
      { signal },
    ).then((page) => page.stage_counts ?? {});
  const [all, late] = await Promise.all([read(""), read(LATE_LEADS)]);
  return { all, late };
}

/** Both figures at one size: the longer amount decides. */
export function moneySize(amounts: string[]): "mid" | "long" | undefined {
  const longest = Math.max(0, ...amounts.map((amount) => amount.length));
  if (longest > 8) return "long";
  return longest > 6 ? "mid" : undefined;
}

type Half = "slipping" | "coming";

type Cell = {
  key: string;
  half: Half;
  name: string;
  Icon: LucideIcon;
  count: number | null;
  query: Record<string, string>;
};

const HALVES: { key: Half; name: string }[] = [
  { key: "slipping", name: "Slipping away" },
  { key: "coming", name: "Can still come" },
];

const cellsOf = (money: Money | null): Cell[] => [
  {
    key: "not_connected",
    half: "slipping",
    name: "Not connected",
    Icon: PhoneMissed,
    count: money?.slipping.notConnected ?? null,
    query: { tab: "all", stage: "not_connected" },
  },
  {
    key: "late",
    half: "slipping",
    name: "Overdue",
    Icon: AlarmClock,
    count: money?.slipping.late ?? null,
    query: { tab: "all", due: "late" },
  },
  {
    key: "interested",
    half: "coming",
    name: "Interested",
    Icon: ThumbsUp,
    count: money?.coming.interested ?? null,
    query: { tab: "all", stage: "interested" },
  },
  {
    key: "follow_up",
    half: "coming",
    name: "Follow-up",
    Icon: CalendarClock,
    count: money?.coming.followUp ?? null,
    query: { tab: "all", stage: "follow_up" },
  },
];

/** One glass in two panes that part along a curve down the middle, drawn in the
 *  box's own measure so it fits any width. */
const PANES: Record<Half, string> = {
  slipping: "M0 0H.535C.535 .46 .447 .54 .447 1H0Z",
  coming: "M.553 0H1V1H.465C.465 .54 .553 .46 .553 0Z",
};

function Card({
  money,
  side,
  report = false,
  onDeal,
}: {
  /** Null while it is counted: the same card, its figures still to come. */
  money: Money | null;
  side: FloorSide;
  /** Revenue leakage is there for this person: the title and the line open it. */
  report?: boolean;
  /** Opens the way to change the typical deal, for people who may. */
  onDeal?: () => void;
}) {
  const id = useId().replace(/\W/g, "");
  // The fire is a phone's: a computer's Home stays calm.
  const burns = !useDesk() && Boolean(money?.slipping.leads);
  const amounts = HALVES.map(({ key }) => (money ? inr(money[key].worth) : ""));
  const rule = `Estimate · 5 wins in 100, ${inr(money?.deal ?? DEFAULT_DEAL)} a win`;
  return (
    <section
      className={styles.card}
      aria-labelledby={`${id}-title`}
      aria-busy={money ? undefined : true}
      data-money=""
      data-burns=""
    >
      <div className={styles.head}>
        <h2 id={`${id}-title`}>
          {report && money ? (
            <Link
              className={styles.why}
              data-sx-feature="home_money_open_leakage"
              title="Revenue leakage"
              href={LEAKAGE_HREF}
            >
              Money in your leads
              <ChevronRight size={18} strokeWidth={2.4} aria-hidden="true" />
            </Link>
          ) : (
            "Money in your leads"
          )}
        </h2>
        {onDeal && report ? (
          <Link
            className={styles.rule}
            data-sx-feature="home_money_change_deal"
            aria-label={`${rule}. Change what a win is worth`}
            href={LEAKAGE_SALE_HREF}
          >
            {rule}
            <Pencil size={14} strokeWidth={2.2} aria-hidden="true" />
          </Link>
        ) : onDeal ? (
          <button
            type="button"
            className={styles.rule}
            data-sx-feature="home_money_change_deal"
            aria-label={`${rule}. Change what a win is worth`}
            onClick={onDeal}
          >
            {rule}
            <Pencil size={14} strokeWidth={2.2} aria-hidden="true" />
          </button>
        ) : (
          <p className={styles.rule}>{rule}</p>
        )}
      </div>
      <div className={styles.glass}>
        <svg className={styles.shapes} width="0" height="0" aria-hidden="true">
          {HALVES.map(({ key }) => (
            <clipPath
              key={key}
              id={`${id}-${key}`}
              clipPathUnits="objectBoundingBox"
            >
              <path d={PANES[key]} />
            </clipPath>
          ))}
        </svg>
        {HALVES.map(({ key }) => (
          <span
            key={key}
            className={styles.pane}
            data-half={key}
            style={{ clipPath: `url(#${id}-${key})` }}
            aria-hidden="true"
          >
            {key === "slipping" && burns ? <RiskFire /> : null}
          </span>
        ))}
        {HALVES.map(({ key, name }, index) => (
          <p
            key={key}
            className={styles.sum}
            data-half={key}
            data-ignite={key === "slipping" ? "" : undefined}
          >
            <strong data-size={moneySize(amounts)}>
              {amounts[index] || <i />}
            </strong>
            <span>{name}</span>
          </p>
        ))}
      </div>
      <ul className={styles.cells}>
        {cellsOf(money).map(({ key, half, name, Icon, count, query }) => {
          const words = (
            <>
              <span className={styles.figure}>
                <Icon size={20} strokeWidth={2} aria-hidden="true" />
                <b>{count === null ? <i /> : shortCount(count)}</b>
              </span>
              <span className={styles.name}>{name}</span>
            </>
          );
          return (
            <li key={key} data-half={half} data-cell={key}>
              {count ? (
                <Link
                  data-sx-feature={
                    key === "not_connected"
                      ? "home_revenue_at_risk_open_side"
                      : "home_money_open_list"
                  }
                  href={leadsHref(side, query)}
                >
                  {words}
                </Link>
              ) : (
                <span>{words}</span>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** The card's place while Home has read nothing yet. */
export function MoneyOutline() {
  return <Card money={null} side="all" />;
}

/** Owners and managers only: the team's leads are theirs to see. It stays away
 *  while no lead is waiting in any of the four groups, or when the read fails. */
export function MoneyCard({ side }: { side: FloorSide }) {
  // The New layout's lists on a computer leave older leads out: so do these.
  const fresh = useDesktopUi();
  const counts = useHomeRead(
    `money:${side}${fresh ? ":fresh" : ""}`,
    (signal) => readCounts(side, fresh, signal),
  );
  const targets = useHomeRead("revenue:targets", (signal) =>
    readRevenueTargets(undefined, signal),
  );
  const report = useLeakageDoor();
  const [saved, setSaved] = useState<RevenueTargets | null>(null);
  // Null until it is asked for once: the sheet's code waits for that.
  const [changing, setChanging] = useState<boolean | null>(null);
  // What was saved here stands until the next read has it too.
  const known =
    saved && saved.revision >= (targets.value?.revision ?? 0)
      ? saved
      : targets.value;
  if (!counts.value) return counts.failed ? null : <MoneyOutline />;
  if (!known && !targets.failed) return <MoneyOutline />;
  const money = moneyIn(counts.value, known?.typical_deal);
  if (!money.slipping.leads && !money.coming.leads) return null;
  return (
    <>
      <Card
        money={money}
        side={side}
        report={report}
        onDeal={known?.can_manage ? () => setChanging(true) : undefined}
      />
      {known?.can_manage ? <ReadyParts parts={DEAL} /> : null}
      {known?.can_manage && changing !== null ? (
        <DealSheet
          open={changing}
          onClose={() => setChanging(false)}
          targets={known}
          counts={counts.value}
          onSaved={setSaved}
        />
      ) : null}
    </>
  );
}
