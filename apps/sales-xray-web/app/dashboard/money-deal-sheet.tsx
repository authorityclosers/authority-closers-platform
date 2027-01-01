"use client";

/**
 * The estimate behind the money card: what one win is worth and how many of 100
 * leads buy, and what both figures become with them, before it is saved. The
 * worth is the workspace's typical deal, the same one Team controls keeps, so
 * the month's target reads it too; where its own sales say what one is worth, that
 * is told here, and the usual sale still stands under it to change. The share is
 * this card's own.
 */

import { useState } from "react";

import { amountOf } from "../leads/pipeline/amount";
import { LeadsError } from "../leads/leads-client";
import { notify } from "../notice-center";
import { Button } from "../ui/kit";
import { Sheet } from "../ui/sheet";
import styles from "./money-card.module.css";
import {
  dealOf,
  DEFAULT_WINS,
  exactly,
  figureOf,
  moneyIn,
  type LeadCounts,
} from "./money-math";
import { noneWord } from "./money-sum";
import { PriceDiffers } from "./price-list";
import {
  inr,
  saveRevenueSettings,
  type RevenueTargets,
} from "./revenue-client";

const GROUPED = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });
const QUICK = [25_000, 50_000, 100_000, 200_000];
const QUICK_WINS = [2, 5, 10, 20];

/** "8" → 8; null for anything but a whole number from 1 to 100. */
const winsOf = (text: string) => {
  const value = /^\d{1,3}$/.test(text.trim()) ? Number(text) : 0;
  return value >= 1 && value <= 100 ? value : null;
};

export function DealSheet({
  open,
  onClose,
  targets,
  counts,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  targets: RevenueTargets;
  counts: LeadCounts;
  onSaved: (saved: RevenueTargets) => void;
}) {
  const { deal: now, from, canType } = dealOf(targets);
  // An older server keeps no share of its own: then only the worth is asked.
  const asksWins = targets.wins_in_100 !== undefined;
  const winsNow = targets.wins_in_100 || DEFAULT_WINS;
  const [text, setText] = useState("");
  // An amount typed or tapped here is theirs, also when it is the one shown.
  const [picked, setPicked] = useState(false);
  const pick = (next: string) => {
    setText(next);
    setPicked(true);
  };
  const [winsText, setWinsText] = useState("");
  const [saving, setSaving] = useState(false);
  // Each opening starts from the deal in use.
  const [was, setWas] = useState(false);
  if (open !== was) {
    setWas(open);
    setSaving(false);
    setPicked(false);
    if (open) {
      setText(
        canType
          ? now
            ? GROUPED.format(now)
            : ""
          : targets.typical_deal
            ? GROUPED.format(targets.typical_deal)
            : "",
      );
      setWinsText(String(winsNow));
    }
  }
  const typed = amountOf(text);
  const deal = canType ? typed : now;
  // Under its own sales' average the usual sale may stay empty, and while
  // nobody knows one the share can be set alone.
  const reads = typed !== null || (!text.trim() && (!canType || now === null));
  const wins = asksWins ? winsOf(winsText) : winsNow;
  const money = moneyIn(counts, deal ?? now, wins ?? winsNow);
  const save = async () => {
    if (!reads || !wins || saving) return;
    // What stands there untouched is not theirs.
    const typical = picked ? typed : targets.typical_deal;
    if (typical === targets.typical_deal && wins === winsNow) return onClose();
    setSaving(true);
    try {
      onSaved(
        await saveRevenueSettings(
          targets.revision,
          targets.sellers_set_own,
          typical,
          asksWins && wins !== winsNow ? wins : undefined,
        ),
      );
      onClose();
    } catch (reason) {
      setSaving(false);
      notify({
        id: "revenue-settings",
        tone: "error",
        title: "Not saved",
        message: reason instanceof LeadsError ? reason.message : "Try again.",
      });
    }
  };
  return (
    <Sheet
      data-sx-feature="home_money_deal_sheet"
      open={open}
      onClose={onClose}
      title="Your estimate"
      wide="center"
      footer={
        <Button
          variant="primary"
          className={styles.save}
          data-sx-feature="home_money_deal_save"
          disabled={!reads || !wins || saving}
          onClick={() => void save()}
        >
          {saving ? "Saving" : "Save"}
        </Button>
      }
    >
      <form
        className={styles.deal}
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <h3 className={styles.ask}>One win is worth</h3>
        {from ? <p className={styles.from}>{from}</p> : null}
        {canType ? (
          <>
            <label className={styles.amount}>
              <span aria-hidden="true">₹</span>
              <input
                data-sx-feature="home_money_deal_amount"
                aria-label="What one win is worth, in rupees"
                inputMode="decimal"
                autoComplete="off"
                placeholder="45,000"
                value={text}
                aria-invalid={!reads}
                onChange={(event) => pick(event.target.value)}
              />
            </label>
            <div
              className={styles.quick}
              role="group"
              aria-label="Quick amounts"
            >
              {QUICK.map((value) => (
                <button
                  key={value}
                  type="button"
                  data-sx-feature="home_money_deal_quick"
                  aria-pressed={deal === value}
                  onClick={() => pick(GROUPED.format(value))}
                >
                  {inr(value)}
                </button>
              ))}
            </div>
          </>
        ) : (
          <>
            <p className={styles.told}>{now ? exactly(now) : null}</p>
            <h3 className={styles.ask}>Your usual sale</h3>
            <p className={styles.from}>
              Used while fewer than 5 sales have an amount
            </p>
            <label className={styles.amount}>
              <span aria-hidden="true">₹</span>
              <input
                data-sx-feature="home_money_deal_amount"
                aria-label="Your usual sale, in rupees"
                inputMode="decimal"
                autoComplete="off"
                placeholder="45,000"
                value={text}
                aria-invalid={!reads}
                onChange={(event) => pick(event.target.value)}
              />
            </label>
          </>
        )}
        {/* What a broker earns is no price of a piece. */}
        {targets.one_sale && !targets.one_sale.earned ? (
          <PriceDiffers targets={targets} onSaved={onSaved} />
        ) : null}
        {asksWins ? (
          <>
            <h3 className={styles.ask}>Leads that buy, of 100</h3>
            <label className={styles.amount} data-short="">
              <input
                data-sx-feature="home_money_wins_amount"
                aria-label="How many of 100 leads buy"
                inputMode="numeric"
                autoComplete="off"
                value={winsText}
                aria-invalid={winsText.trim() !== "" && wins === null}
                onChange={(event) => setWinsText(event.target.value)}
              />
            </label>
            <div
              className={styles.quick}
              role="group"
              aria-label="Quick shares"
            >
              {QUICK_WINS.map((value) => (
                <button
                  key={value}
                  type="button"
                  data-sx-feature="home_money_wins_quick"
                  aria-pressed={wins === value}
                  onClick={() => setWinsText(String(value))}
                >
                  {value}
                </button>
              ))}
            </div>
          </>
        ) : null}
        <dl className={styles.becomes}>
          <div data-half="slipping">
            <dt>Slipping away</dt>
            <dd>
              {money.slipping.leads
                ? figureOf(money.slipping)
                : noneWord("slipping", money)}
            </dd>
          </div>
          <div data-half="coming">
            <dt>Can still come</dt>
            <dd>
              {money.coming.leads
                ? figureOf(money.coming)
                : noneWord("coming", money)}
            </dd>
          </div>
        </dl>
      </form>
    </Sheet>
  );
}
