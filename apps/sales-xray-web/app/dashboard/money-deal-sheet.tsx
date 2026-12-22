"use client";

/**
 * What one win is worth: one amount, and what both of the money card's figures
 * become with it, before it is saved. It is the workspace's typical deal, the
 * same one Team controls keeps, so the month's target reads it too.
 */

import { useState } from "react";

import { amountOf } from "../leads/pipeline/blocks";
import { LeadsError } from "../leads/leads-client";
import { notify } from "../notice-center";
import { Button } from "../ui/kit";
import { Sheet } from "../ui/sheet";
import styles from "./money-card.module.css";
import { DEFAULT_DEAL, moneyIn, type LeadCounts } from "./money-card";
import {
  inr,
  saveRevenueSettings,
  type RevenueTargets,
} from "./revenue-client";

const GROUPED = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });
const QUICK = [25_000, 50_000, 100_000, 200_000];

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
  const now = targets.typical_deal || DEFAULT_DEAL;
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  // Each opening starts from the deal in use.
  const [was, setWas] = useState(false);
  if (open !== was) {
    setWas(open);
    setSaving(false);
    if (open) setText(GROUPED.format(now));
  }
  const deal = amountOf(text);
  const money = moneyIn(counts, deal ?? now);
  const save = async () => {
    if (!deal || saving) return;
    if (deal === targets.typical_deal) return onClose();
    setSaving(true);
    try {
      onSaved(
        await saveRevenueSettings(
          targets.revision,
          targets.sellers_set_own,
          deal,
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
      title="What is one win worth?"
      wide="center"
      footer={
        <Button
          variant="primary"
          className={styles.save}
          data-sx-feature="home_money_deal_save"
          disabled={!deal || saving}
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
        <label className={styles.amount}>
          <span aria-hidden="true">₹</span>
          <input
            data-sx-feature="home_money_deal_amount"
            aria-label="What one win is worth, in rupees"
            inputMode="decimal"
            autoComplete="off"
            value={text}
            aria-invalid={text.trim() !== "" && deal === null}
            onChange={(event) => setText(event.target.value)}
          />
        </label>
        <div className={styles.quick} role="group" aria-label="Quick amounts">
          {QUICK.map((value) => (
            <button
              key={value}
              type="button"
              data-sx-feature="home_money_deal_quick"
              aria-pressed={deal === value}
              onClick={() => setText(GROUPED.format(value))}
            >
              {inr(value)}
            </button>
          ))}
        </div>
        <dl className={styles.becomes}>
          <div data-half="slipping">
            <dt>Slipping away</dt>
            <dd>{inr(money.slipping.worth)}</dd>
          </div>
          <div data-half="coming">
            <dt>Can still come</dt>
            <dd>{inr(money.coming.worth)}</dd>
          </div>
        </dl>
        <p className={styles.counted}>
          5 wins in 100 leads. A lead that is late counts once, as slipping.
        </p>
      </form>
    </Sheet>
  );
}
