"use client";

/** What the owner is asked where a commission is of the profit: what an order
 *  cost, and, once, that one brought none. A seller never sees these. */

import { useState } from "react";

import { displayName } from "../../../display-name";
import { sayFailed } from "../person-sheet";
import sheet from "../person-sheet.module.css";
import {
  sayCost,
  sayRead,
  type CommissionPage,
  type CostAsk,
  type NoProfit,
} from "./commission-client";
import { signed } from "./commission-words";
import styles from "./commission.module.css";
import { speech, typedRupees, writtenRupees } from "./profit-words";

export function CostForm({
  order,
  guess,
  onSaved,
}: {
  order: { lead_id: string; due_id: string };
  guess: number | null;
  onSaved: (next: CommissionPage) => void;
}) {
  const say = speech();
  const [text, setText] = useState(guess === null ? "" : writtenRupees(guess));
  const [busy, setBusy] = useState(false);
  const cost = typedRupees(text);
  const save = async () => {
    if (cost === null) return;
    setBusy(true);
    try {
      onSaved(await sayCost(order, cost));
    } catch (error) {
      sayFailed("Not saved", error);
      setBusy(false);
    }
  };
  return (
    <form
      className={styles.cost}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <label className={sheet.field}>
        <span>{say.all}</span>
        <input
          inputMode="decimal"
          autoComplete="off"
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      </label>
      {guess !== null ? <p>{say.guess}</p> : null}
      <button
        type="submit"
        className={sheet.quiet}
        disabled={busy || cost === null}
        aria-busy={busy || undefined}
        data-sx-feature="commission_cost_save"
      >
        {busy ? say.saving : say.save}
      </button>
    </form>
  );
}

export function WhatItCost({
  ask,
  onSaid,
}: {
  ask: CostAsk;
  onSaid: (next: CommissionPage) => void;
}) {
  const say = speech();
  return (
    <section className={styles.ask} aria-label={say.ask}>
      <strong>{say.ask}</strong>
      <p>
        {say.asked(
          displayName(ask.name),
          signed(ask.agreed),
          signed(ask.received),
        )}
        {ask.what ? ` ${ask.what}` : null}
      </p>
      <CostForm order={ask} guess={ask.guess} onSaved={onSaid} />
    </section>
  );
}

export function NothingEarned({
  order,
  onRead,
}: {
  order: NoProfit;
  onRead: (next: CommissionPage) => void;
}) {
  const say = speech();
  const [busy, setBusy] = useState(false);
  const read = async () => {
    setBusy(true);
    try {
      onRead(await sayRead(order.due_id));
    } catch (error) {
      sayFailed("Not saved", error);
      setBusy(false);
    }
  };
  return (
    <section
      className={styles.ask}
      aria-label={say.none(displayName(order.name))}
    >
      <strong>{say.none(displayName(order.name))}</strong>
      <p>{say.noneWhy(signed(order.agreed))}</p>
      <div className={sheet.steps}>
        <button
          type="button"
          disabled={busy}
          data-sx-feature="commission_no_profit_read"
          onClick={() => void read()}
        >
          {say.read}
        </button>
      </div>
    </section>
  );
}
