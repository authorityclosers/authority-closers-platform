"use client";

/** The company's own UPI address and the name on it. Owners and admins only. */

import { useState } from "react";

import { HeroCall } from "../../dashboard/hero-call";
import { saveMoneySettings, type MoneySettings } from "./money-client";
import { isUpi } from "./money-words";
import { sayFailed } from "./person-sheet";
import styles from "./person-sheet.module.css";

export function UpiForm({
  setup,
  onSaved,
}: {
  setup: MoneySettings;
  onSaved: (next: MoneySettings) => void;
}) {
  const [upi, setUpi] = useState(setup.upi ?? setup.suggested_upi ?? "");
  const [payee, setPayee] = useState(setup.payee ?? setup.company);
  const [busy, setBusy] = useState(false);
  const fits = isUpi(upi);
  const same = upi.trim() === setup.upi && payee.trim() === setup.payee;
  // Emptied: the company takes its address off, and no QR is made any more.
  const off = !upi.trim() && setup.upi !== null;
  const ready = !busy && !same && (off || (fits && payee.trim() !== ""));
  return (
    <form
      className={styles.view}
      onSubmit={(event) => {
        event.preventDefault();
        if (!ready) return;
        setBusy(true);
        saveMoneySettings(
          setup,
          off
            ? { upi: null, payee: null }
            : { upi: upi.trim(), payee: payee.trim() },
        )
          .then(onSaved, (error) => sayFailed("Not saved", error))
          .finally(() => setBusy(false));
      }}
    >
      <label className={styles.field}>
        <span>Your company’s UPI address</span>
        <input
          autoCapitalize="none"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          inputMode="email"
          placeholder="yourshop@bank"
          value={upi}
          onChange={(event) => setUpi(event.target.value)}
        />
        {upi && !fits ? <small>It looks like name@bank</small> : null}
      </label>
      <label className={styles.field}>
        <span>Name on that account</span>
        <input
          autoComplete="off"
          maxLength={60}
          value={payee}
          onChange={(event) => setPayee(event.target.value)}
        />
      </label>
      <p className={styles.note}>
        Money goes from their bank straight to this account. Pay ₹1 to it once
        to be sure.
      </p>
      <HeroCall
        type="submit"
        phone={false}
        disabled={!ready}
        data-sx-feature="money_upi_save"
      >
        {same ? "Saved" : off ? "Take it off" : "Save"}
      </HeroCall>
    </form>
  );
}
