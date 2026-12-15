"use client";

import { controlChoiceValue } from "../ui/kit";
import {
  Building2,
  Check,
  CircleUserRound,
  Minus,
  Plus,
  Users,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import {
  onSale,
  type Allowance,
  type Interval,
  type Hosted,
  type MePlan,
  type Order,
  type Plan,
} from "../billing/contract";
import { count, minutes, money, planPrice } from "../billing/money";
import { dismissNotice, notify } from "../notice-center";
import type { DisplayTopUpPack } from "./plans-catalogue-fixture";
import { PurchaseShell } from "./purchase-shell";
import { CheckoutDrawer } from "./checkout-drawer";
import type { Buyer } from "../billing/billing-api";
import { AnimatedCountUp } from "./animated-count-up";
import styles from "./plans.module.css";
import { callLimitMinutes } from "../call-limit";

export type PlanSelection = {
  planKey: string;
  interval: Interval;
  seats: number;
  buyer?: Buyer;
};

export type PurchaseQuote = {
  selection: PlanSelection;
  subtotalPaise: number;
  gstPaise: number;
  totalPaise: number;
  renewsAt: string;
};

export type TopUpPack = DisplayTopUpPack;

const ENTERPRISE_CONTACT =
  "mailto:admin@authorityclosers.com?subject=Sales%20X-Ray%20Enterprise";

function minimumSeats(plan: Plan) {
  if (plan.key === "organisation") return Math.max(2, plan.seatMin ?? 2);
  return plan.key === "enterprise" ? 50 : (plan.seatMin ?? 1);
}

export type PlansScreenProps = {
  plans: Plan[];
  gstRate: number;
  mePlan?: MePlan | null;
  quote?: PurchaseQuote | null;
  onSelectionChange?: (selection: PlanSelection) => void;
  onBuy?: (selection: PlanSelection) => void;
  onBuyTopUp?: (pack: TopUpPack) => void;
  busy?: boolean;
  error?: string | null;
  paidOrder?: Order | null;
  checkoutOrder?: Order | null;
  checkoutProvider?: Hosted["provider"];
  allowance?: Allowance | null;
  topUpPacks?: TopUpPack[];
};

/**
 * Screen presentation for the subscription purchase ladder.
 * Built strictly to the owner order:
 * - Dedicated purchase shell: no app sidebar, no header, no account menu, just close/back.
 * - The ladder (Personal, Organisation, Enterprise) with distinctive icons.
 * - Monthly / Yearly (10% off) toggle.
 * - Seat stepper: Organisation 2–49, Enterprise 50+.
 * - Everything fits in one viewport at 1440 and 390 px.
 * - Checkout opens as a side panel (drawer), never at the page bottom.
 * - Top-ups removed from /plans (live in Settings → Plan & billing).
 * - Success: animated minute count-up, receipt link, and "Start an analysis".
 */
function formatAllowanceHours(mins: number): string {
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0
    ? `${count(hours)} h ${count(remMins)} min`
    : `${count(hours)} h`;
}

function formatCurrentPlanAllowance(availableSeconds: number): string {
  const mins = minutes(availableSeconds);
  if (mins > 60) {
    return `${count(mins)} min (${formatAllowanceHours(mins)}) left`;
  }
  return `${count(mins)} minutes left`;
}

function formatSuccessAllowance(availableSeconds: number): string {
  const mins = minutes(availableSeconds);
  if (mins > 60) {
    return `${count(mins)} min (${formatAllowanceHours(mins)}) available on your account.`;
  }
  return `${count(mins)} analysis minutes available on your account.`;
}

export function PlansScreen({
  plans,
  gstRate,
  mePlan,
  quote,
  onSelectionChange,
  onBuy,
  onBuyTopUp,
  busy = false,
  error,
  paidOrder,
  checkoutOrder,
  checkoutProvider,
  allowance,
}: PlansScreenProps) {
  const [interval, setInterval] = useState<Interval>("month");
  const [seatCounts, setSeatCounts] = useState<Record<string, number>>({});
  const [selectedPlanKey, setSelectedPlanKey] = useState<string | null>(null);
  const [selectedTopUp, setSelectedTopUp] = useState<TopUpPack | null>(null);
  const [mobileTab, setMobileTab] = useState<string>("organisation");
  const summaryRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!error) return;
    const id = "plans-purchase-error";
    notify({
      id,
      tone: "error",
      title: "Purchase unavailable",
      message: error,
    });
    return () => dismissNotice(id);
  }, [error]);

  const plan = plans.find((item) => item.key === selectedPlanKey);
  const seatsFor = (item: Plan) =>
    Math.max(minimumSeats(item), seatCounts[item.key] ?? minimumSeats(item));
  const seats = plan ? seatsFor(plan) : 1;
  const selection: PlanSelection | null = plan
    ? { planKey: plan.key, interval, seats }
    : null;

  const quoted =
    quote &&
    selection &&
    quote.selection.planKey === selection.planKey &&
    quote.selection.interval === interval &&
    quote.selection.seats === seats
      ? quote
      : null;

  const confirmedOrder =
    checkoutOrder &&
    (selectedTopUp
      ? checkoutOrder.kind === "top_up" &&
        checkoutOrder.packKey === selectedTopUp.key &&
        checkoutOrder.planKey === selectedTopUp.planKey
      : selection &&
        checkoutOrder.kind === "subscription" &&
        checkoutOrder.planKey === selection.planKey &&
        checkoutOrder.interval === interval &&
        checkoutOrder.seats === seats)
      ? checkoutOrder
      : null;

  const paid = paidOrder?.status === "paid" ? paidOrder : null;

  const choosePlan = (key: string) => {
    setSelectedTopUp(null);
    setSelectedPlanKey(key);
    setMobileTab(key);
    const item = plans.find((i) => i.key === key);
    if (item) {
      onSelectionChange?.({
        planKey: key,
        interval,
        seats: seatsFor(item),
      });
    }
  };

  const changeInterval = (next: Interval) => {
    setInterval(next);
    if (selection) onSelectionChange?.({ ...selection, interval: next });
  };

  const changeSeats = (key: string, next: number) => {
    const item = plans.find((plan) => plan.key === key);
    if (!item) return;
    const bounded = Math.max(minimumSeats(item), next);
    setSeatCounts((prev) => ({ ...prev, [key]: bounded }));
    if (selectedPlanKey === key) {
      onSelectionChange?.({ planKey: key, interval, seats: bounded });
    }
  };

  const handlePay = (buyer?: Buyer) => {
    if (selectedTopUp) {
      onBuyTopUp?.(selectedTopUp);
    } else if (selection) {
      onBuy?.({ ...selection, ...(buyer ? { buyer } : {}) });
    }
  };

  const closeCheckout = () => {
    setSelectedPlanKey(null);
    setSelectedTopUp(null);
  };

  return (
    <PurchaseShell backHref="/">
      <div className={styles.page} data-plans-screen>
        {paid ? (
          <section className={`${styles.panel} ${styles.result}`} role="status">
            <div className={styles.successIconWrap}>
              <Check size={28} className={styles.iconGood} aria-hidden="true" />
            </div>
            <h1>Payment successful</h1>
            <p className={styles.successSummary}>
              <b>{paid.planName}</b> ·{" "}
              {money(paid.amount.minor, paid.amount.currency)} paid
            </p>
            {paid.minutes !== null ? (
              <AnimatedCountUp targetMinutes={paid.minutes} />
            ) : null}
            <p className={styles.successAllowance}>
              {allowance?.unlimited
                ? `Unlimited · ${count(minutes(allowance.committedSeconds))} min used or reserved by analyses.`
                : allowance
                  ? formatSuccessAllowance(allowance.availableSeconds)
                  : "Your updated analysis minutes are being confirmed."}
            </p>
            <div className={styles.actions}>
              <Link
                data-sx-feature="plans_main_start_an_analysis"
                className={styles.primary}
                href="/analysis/new"
              >
                Start an analysis
              </Link>
              <Link
                data-sx-feature="plans_main_billing_open"
                className={styles.ghost}
                href="/account#billing"
              >
                View receipt &amp; billing
              </Link>
              <Link
                data-sx-feature="plans_main_go_to_dashboard"
                className={styles.ghost}
                href="/"
              >
                Go to dashboard
              </Link>
            </div>
          </section>
        ) : (
          <div className={styles.viewportLadderContainer}>
            {/* Header row with Title and Cycle Switcher */}
            <div className={styles.ladderTopRow}>
              <div className={styles.ladderHeading}>
                <h1>Choose your subscription</h1>
                <p className={styles.hint}>
                  Select the plan that fits your sales rhythm. Upgrade,
                  downgrade, or cancel anytime.
                </p>
              </div>

              {mePlan ? (
                <div className={styles.trial}>
                  <span>
                    <b>Current: {mePlan.plan.name}</b> ·{" "}
                    {mePlan.allowance.unlimited ? (
                      `Unlimited · ${count(minutes(mePlan.allowance.committedSeconds))} min used or reserved by analyses.`
                    ) : (
                      // One unit: "(2 h 22 min)" broke after "(2" on a 320 px phone.
                      <span className={styles.noBreak}>
                        {formatCurrentPlanAllowance(
                          mePlan.allowance.availableSeconds,
                        )}
                      </span>
                    )}
                  </span>
                </div>
              ) : null}

              {/* Monthly / Yearly (10% off) toggle */}
              <div className={styles.billingCycleToggle}>
                <div
                  className={styles.seg}
                  role="group"
                  aria-label="Billing frequency"
                >
                  <button
                    data-sx-feature="plans_main_monthly"
                    data-sx-kind="change"
                    data-sx-value="monthly"
                    type="button"
                    aria-pressed={interval === "month"}
                    disabled={busy}
                    onClick={() => changeInterval("month")}
                  >
                    Monthly
                  </button>
                  <button
                    data-sx-feature="plans_main_yearly"
                    data-sx-kind="change"
                    data-sx-value="yearly"
                    type="button"
                    aria-pressed={interval === "year"}
                    disabled={busy}
                    onClick={() => changeInterval("year")}
                  >
                    Yearly <small>save 10%</small>
                  </button>
                </div>
              </div>
            </div>

            {/* Mobile Plan Tab Switcher (Visible only at <=768px for 1-viewport fit on 390px) */}
            <div
              className={styles.mobilePlanTabs}
              role="tablist"
              aria-label="Select plan"
            >
              {plans.map((item) => (
                <button
                  data-sx-feature="plans_catalogue_plan_select"
                  data-sx-value={controlChoiceValue(
                    [
                      "solo",
                      "organisation",
                      "dedicated",
                      "starter",
                      "team",
                      "enterprise",
                      "personal",
                      "growth",
                    ],
                    item.key,
                  )}
                  data-sx-kind="change"
                  key={item.key}
                  type="button"
                  role="tab"
                  aria-selected={mobileTab === item.key}
                  className={styles.mobilePlanTabBtn}
                  data-active={mobileTab === item.key}
                  onClick={() => setMobileTab(item.key)}
                >
                  {item.name}
                  {item.key === "organisation" ? (
                    <span className={styles.tabStar}> ★</span>
                  ) : null}
                </button>
              ))}
            </div>

            {/* The 3-card Plan Ladder */}
            <div className={styles.plansGrid}>
              {plans.map((item) => {
                const isPersonal = item.key === "personal";
                const isOrganisation = item.key === "organisation";
                const isEnterprise = item.key === "enterprise";
                const team = !isPersonal;
                const defaultMin = minimumSeats(item);
                const number = seatsFor(item);
                const price = planPrice(item, interval);
                const itemSubtotal = price === null ? null : price * number;
                const itemGst =
                  itemSubtotal === null
                    ? null
                    : team
                      ? Math.round(itemSubtotal * gstRate)
                      : 0;
                const itemTotal =
                  itemSubtotal === null ? null : itemSubtotal + (itemGst ?? 0);
                const current = mePlan?.plan.key === item.key;
                const available = onSale(item) && price !== null;
                // Enterprise is "talk to us" until it is on sale (owner, 30 Sep 2026).
                const talkToUs = isEnterprise && !available;
                const isSelected = selectedPlanKey === item.key;
                const isMobileActive = mobileTab === item.key;

                return (
                  <article
                    key={item.key}
                    className={styles.planCard}
                    data-plan={item.key}
                    data-selected={isSelected}
                    data-current={current || undefined}
                    data-mobile-active={isMobileActive}
                  >
                    {isOrganisation ? (
                      <span
                        className={`${styles.planBadge} ${styles.popularBadge}`}
                      >
                        Most popular
                      </span>
                    ) : current ? (
                      <span
                        className={`${styles.planBadge} ${styles.currentBadge}`}
                      >
                        Current plan
                      </span>
                    ) : null}

                    <div className={styles.cardHeader}>
                      <div className={styles.cardIconWrap}>
                        {isPersonal && (
                          <CircleUserRound
                            size={22}
                            className={styles.cardIcon}
                            aria-hidden="true"
                          />
                        )}
                        {isOrganisation && (
                          <Users
                            size={22}
                            className={styles.cardIcon}
                            aria-hidden="true"
                          />
                        )}
                        {isEnterprise && (
                          <Building2
                            size={22}
                            className={styles.cardIcon}
                            aria-hidden="true"
                          />
                        )}
                      </div>
                      <div>
                        <h3 className={styles.cardTitle}>{item.name}</h3>
                        <p className={styles.tagline}>
                          {isPersonal &&
                            "For individual sales closers and consultants"}
                          {isOrganisation && "For high-performing sales teams"}
                          {isEnterprise && "For enterprise sales organizations"}
                        </p>
                      </div>
                    </div>

                    <div className={styles.priceBlock}>
                      <p className={styles.price}>
                        {talkToUs
                          ? "Custom"
                          : price === null
                            ? "Price unavailable"
                            : money(price)}
                      </p>
                      <span className={styles.priceSub}>
                        {talkToUs ? (
                          "50+ seats · priced for your team"
                        ) : (
                          <>
                            {team ? "per seat / " : "/ "}
                            {interval === "month" ? "month" : "year"} ·{" "}
                            {team ? "+ 18% GST" : "GST included"}
                          </>
                        )}
                      </span>
                    </div>

                    {/* Seat Stepper for Organisation & Enterprise */}
                    {team && !talkToUs ? (
                      <div className={styles.seatsArea}>
                        <div className={styles.seatsHeader}>
                          <span className={styles.seatsLabel}>
                            Seats ({isOrganisation ? "2–49" : "50+"})
                          </span>
                          <div
                            className={styles.stepper}
                            role="group"
                            aria-label={`Seats for ${item.name}`}
                          >
                            <button
                              data-sx-feature="plans_seats_adjust"
                              data-sx-value="decrease"
                              type="button"
                              aria-label={`Decrease seats for ${item.name}`}
                              disabled={busy || number <= defaultMin}
                              onClick={() => changeSeats(item.key, number - 1)}
                            >
                              <Minus size={14} aria-hidden="true" />
                            </button>
                            <output aria-live="polite">{number}</output>
                            <button
                              data-sx-feature="plans_seats_adjust"
                              data-sx-value="increase"
                              type="button"
                              aria-label={`Increase seats for ${item.name}`}
                              disabled={
                                busy ||
                                (item.seatMax !== null &&
                                  number >= item.seatMax)
                              }
                              onClick={() => changeSeats(item.key, number + 1)}
                            >
                              <Plus size={14} aria-hidden="true" />
                            </button>
                          </div>
                        </div>

                        {itemTotal !== null ? (
                          <div className={styles.liveTotalLine}>
                            <span>
                              {number} {number === 1 ? "seat" : "seats"} ·{" "}
                              <b>{money(itemTotal)}</b> a{" "}
                              {interval === "month" ? "month" : "year"} incl.
                              GST
                            </span>
                          </div>
                        ) : null}
                      </div>
                    ) : null}

                    {/* Feature list */}
                    <ul className={styles.featureList}>
                      {isEnterprise ? (
                        <li>
                          <Check
                            size={14}
                            className={styles.iconGood}
                            aria-hidden="true"
                          />
                          <span>Everything in Organisation</span>
                        </li>
                      ) : null}

                      {item.includedMinutes !== null ? (
                        <li>
                          <Check
                            size={14}
                            className={styles.iconGood}
                            aria-hidden="true"
                          />
                          <span>
                            {talkToUs
                              ? `${count(item.includedMinutes)} pooled analysis minutes per seat / mo`
                              : `${count(item.includedMinutes * (team ? number : 1))} ${team ? "pooled " : ""}analysis minutes / mo`}
                          </span>
                        </li>
                      ) : null}

                      {item.longestCallMinutes !== null ? (
                        <li>
                          <Check
                            size={14}
                            className={styles.iconGood}
                            aria-hidden="true"
                          />
                          <span>
                            {/* One text node: Android's accessibility tree drops a
                                lone " ", and TalkBack read "up to60". */}
                            {`Calls up to ${callLimitMinutes(item.longestCallMinutes)} minutes long`}
                          </span>
                        </li>
                      ) : null}

                      {isPersonal && (
                        <li>
                          <Check
                            size={14}
                            className={styles.iconGood}
                            aria-hidden="true"
                          />
                          <span>1 user seat</span>
                        </li>
                      )}

                      {isOrganisation && (
                        <li>
                          <Check
                            size={14}
                            className={styles.iconGood}
                            aria-hidden="true"
                          />
                          <span>Team dashboard &amp; shared call library</span>
                        </li>
                      )}

                      {isEnterprise && (
                        <>
                          <li>
                            <Check
                              size={14}
                              className={styles.iconGood}
                              aria-hidden="true"
                            />
                            <span>Priority support</span>
                          </li>
                          <li>
                            <Check
                              size={14}
                              className={styles.iconGood}
                              aria-hidden="true"
                            />
                            <span>Onboarding session for the team</span>
                          </li>
                        </>
                      )}
                    </ul>

                    {talkToUs ? (
                      <a
                        data-sx-feature="plans_main_talk_to_us"
                        className={styles.planActionBtn}
                        data-primary
                        href={ENTERPRISE_CONTACT}
                      >
                        Talk to us
                      </a>
                    ) : (
                      <button
                        data-sx-feature="plans_main_choose_plan"
                        type="button"
                        className={styles.planActionBtn}
                        data-primary={!current || undefined}
                        disabled={busy || current || !available}
                        onClick={() => choosePlan(item.key)}
                      >
                        {current
                          ? "Current plan"
                          : !available
                            ? "Unavailable"
                            : `Get ${item.name}`}
                      </button>
                    )}
                  </article>
                );
              })}
            </div>

            {/* Bottom Satisfaction Guarantee */}
            <footer className={styles.ladderFooter}>
              <span className={styles.ladderGuarantee}>
                <b>Satisfaction guarantee:</b> Full refund within 7 days if none
                of this payment&apos;s minutes were used.
              </span>
            </footer>
          </div>
        )}

        {/* Checkout Drawer (Side panel, never at page bottom) */}
        <CheckoutDrawer
          key={selectedPlanKey ?? selectedTopUp?.key ?? "none"}
          open={Boolean(selectedPlanKey || selectedTopUp)}
          onClose={closeCheckout}
          item={
            selectedPlanKey && plan
              ? {
                  type: "plan",
                  plan,
                  interval,
                  seats,
                }
              : selectedTopUp
                ? {
                    type: "top_up",
                    pack: selectedTopUp,
                  }
                : null
          }
          gstRate={gstRate}
          busy={busy}
          confirmedOrder={confirmedOrder}
          checkoutProvider={confirmedOrder ? checkoutProvider : undefined}
          quoted={quoted}
          onPay={handlePay}
          onBuyerChange={() => selection && onSelectionChange?.(selection)}
          summaryRef={summaryRef}
        />
      </div>
    </PurchaseShell>
  );
}
