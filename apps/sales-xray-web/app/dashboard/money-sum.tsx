"use client";

/**
 * How one of the money card's two figures comes about, opened under it by a tap:
 * the leads it counts, each count opening its list, less those counted already;
 * times the two values that are an estimate, which people who may can change;
 * and what that makes, to the rupee. Where nothing can still come it says why.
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
import { useSyncExternalStore } from "react";

import { LEAKAGE_HREF } from "../leakage/leaky-pipe";
import type { FloorSide } from "./home-side";
import { amount, exactly, isExact, noneComing, type Money } from "./money-math";
import styles from "./money-sum.module.css";
import { leadsHref } from "./seller-home";

export type Half = "slipping" | "coming";

export const HALVES: { key: Half; name: string }[] = [
  { key: "slipping", name: "Slipping away" },
  { key: "coming", name: "Can still come" },
];

export type MoneyList = {
  key: "late" | "not_connected" | "interested" | "follow_up";
  half: Half;
  name: string;
  Icon: LucideIcon;
  count: number | null;
  query: Record<string, string>;
  /** Its name in the app's own measurements. */
  feature: string;
};

/** To Call's own late leads: no test lead is among them. */
const LATE = { tab: "all", due: "late" };

/** The four lists the two figures are counted from. */
export const listsOf = (money: Money | null): MoneyList[] => {
  // The list a count opens leaves out what the count left out.
  const inStage = (stage: string) => ({
    tab: "all",
    stage,
    ...(money?.noTest ? { test: "none" } : {}),
  });
  return [
    {
      key: "not_connected",
      half: "slipping",
      name: "Not connected",
      Icon: PhoneMissed,
      count: money?.slipping.notConnected ?? null,
      query: inStage("not_connected"),
      feature: "home_revenue_at_risk_open_side",
    },
    {
      key: "late",
      half: "slipping",
      name: "Overdue",
      Icon: AlarmClock,
      count: money?.slipping.late ?? null,
      query: LATE,
      feature: "home_money_open_list",
    },
    {
      key: "interested",
      half: "coming",
      name: "Interested",
      Icon: ThumbsUp,
      count: money?.coming.interested ?? null,
      query: inStage("interested"),
      feature: "home_money_open_list",
    },
    {
      key: "follow_up",
      half: "coming",
      name: "Follow-up",
      Icon: CalendarClock,
      count: money?.coming.followUp ?? null,
      query: inStage("follow_up"),
      feature: "home_money_open_list",
    },
  ];
};

/** What stands in place of "₹0": why there is nothing. */
export function noneWord(half: Half, money: Money): string {
  if (half === "slipping") return "Nothing";
  return money.coming.late ? "All late" : "None yet";
}

const OPENED = "sx:money-opened";
const asking = new Set<() => void>();
const listen = (say: () => void) => {
  asking.add(say);
  return () => {
    asking.delete(say);
  };
};
let openedHere = false;
const opened = () => {
  if (openedHere) return true;
  try {
    return window.localStorage.getItem(OPENED) !== null;
  } catch {
    return false;
  }
};

/** Whether a figure was ever opened on this device: until then a light passes
 *  over the two, so they are seen to be buttons. */
export function useMoneyOpened(): [boolean, () => void] {
  const known = useSyncExternalStore(listen, opened, () => true);
  return [
    known,
    () => {
      if (opened()) return;
      openedHere = true;
      try {
        window.localStorage.setItem(OPENED, "1");
      } catch {
        // Not kept: known until the app is closed.
      }
      asking.forEach((say) => say());
    },
  ];
}

/** Tests only: this device has opened nothing. */
export function forgetMoneyOpened() {
  openedHere = false;
}

const WHOLE = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });
const count = (value: number) => WHOLE.format(value);

export function MoneySum({
  half,
  money,
  side,
  report,
  dealFrom,
  onChange,
}: {
  half: Half;
  money: Money;
  side: FloorSide;
  /** Revenue leakage is there for this person. */
  report: boolean;
  /** Where the worth of one win comes from. */
  dealFrom?: string;
  /** Opens the two values of the estimate, for people who may change them. */
  onChange?: () => void;
}) {
  const { leads, worth, own } = money[half];
  const others = Math.max(0, leads - own.leads);
  const twice = half === "slipping" ? money.slipping.both : money.coming.late;
  const lists = listsOf(money)
    .filter((list) => list.half === half)
    // The longer reason first: what is late, what is interested.
    .sort((a, b) => Number(b.key === "late") - Number(a.key === "late"));
  const name = HALVES.find(({ key }) => key === half)!.name;
  return (
    <div className={styles.sum} data-half={half} data-money-sum={half}>
      <h3>Counted from your leads</h3>
      <ul>
        {lists.map((list, index) => {
          const words = (
            <>
              <list.Icon size={20} strokeWidth={2} aria-hidden="true" />
              <span>{list.name}</span>
              <b>
                {index && list.count ? "+ " : ""}
                {count(list.count ?? 0)}
              </b>
            </>
          );
          return (
            <li key={list.key} data-part={list.key}>
              {list.count ? (
                <Link
                  className={styles.row}
                  data-sx-feature={list.feature}
                  href={leadsHref(side, list.query)}
                >
                  {words}
                  <ChevronRight
                    size={18}
                    strokeWidth={2.2}
                    aria-hidden="true"
                  />
                </Link>
              ) : (
                <span className={styles.row}>{words}</span>
              )}
            </li>
          );
        })}
        {twice && leads ? (
          <li data-part="twice">
            <span className={styles.row}>
              <span>
                {half === "slipping"
                  ? "In both, counted once"
                  : "Late, so under Slipping away"}
              </span>
              <b>− {count(twice)}</b>
            </span>
          </li>
        ) : null}
        {leads ? (
          <li data-part="leads">
            <span className={styles.row}>
              <span>{leads === 1 ? "Lead" : "Leads"}</span>
              <b>= {count(leads)}</b>
            </span>
          </li>
        ) : null}
      </ul>
      {/* While nobody knows an amount the card's title asks for one. */}
      {leads && worth === null ? null : leads && worth !== null ? (
        <>
          <div className={styles.head}>
            <h3>Our estimate</h3>
            {onChange ? (
              <button
                type="button"
                className={styles.change}
                data-sx-feature="home_money_change_deal"
                aria-label="Change the estimate"
                onClick={onChange}
              >
                <Pencil size={14} strokeWidth={2.2} aria-hidden="true" />
                Change
              </button>
            ) : null}
          </div>
          <ul>
            {own.leads ? (
              <li data-part="own">
                <span className={styles.row}>
                  <span>
                    {count(own.leads)} with {own.leads === 1 ? "its" : "their"}{" "}
                    own amount
                  </span>
                  <b>{exactly(own.amount)}</b>
                </span>
              </li>
            ) : null}
            {own.leads && others && money.deal ? (
              <li data-part="others">
                <span className={styles.row}>
                  <span>
                    {count(others)} × {exactly(money.deal)}
                    {dealFrom ? <small>{dealFrom}</small> : null}
                  </span>
                  <b>+ {exactly(others * money.deal)}</b>
                </span>
              </li>
            ) : null}
            <li data-part="wins">
              <span className={styles.row}>
                <span>Leads that buy</span>
                <b>× {money.wins} in 100</b>
              </span>
            </li>
            {own.leads || !money.deal ? null : (
              <li data-part="deal">
                <span className={styles.row}>
                  <span>
                    One win is worth
                    {dealFrom ? <small>{dealFrom}</small> : null}
                  </span>
                  <b>× {exactly(money.deal)}</b>
                </span>
              </li>
            )}
          </ul>
          <p className={styles.total} data-part="worth">
            <span>{name}</span>
            <strong>
              = {exactly(worth)}
              {isExact(worth) ? null : <small>about {amount(worth)}</small>}
            </strong>
          </p>
        </>
      ) : (
        <p className={styles.none}>
          {half === "coming"
            ? noneComing(money.coming)
            : "No lead is late or not connected."}
        </p>
      )}
      {!leads && half === "coming" && money.slipping.late ? (
        <Link
          className={styles.why}
          data-sx-feature="home_money_open_list"
          href={leadsHref(side, LATE)}
        >
          See the late leads
          <ChevronRight size={18} strokeWidth={2.2} aria-hidden="true" />
        </Link>
      ) : report ? (
        <Link
          className={styles.why}
          data-sx-feature="home_money_why"
          href={LEAKAGE_HREF}
        >
          Why, and what to do
          <ChevronRight size={18} strokeWidth={2.2} aria-hidden="true" />
        </Link>
      ) : null}
    </div>
  );
}
