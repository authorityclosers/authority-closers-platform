"use client";

/**
 * The most a number's messages may cost in a month. The server counts and
 * refuses (whatsapp/budget.py); here a manager sets it and sees how much of it
 * is used, by our own estimate.
 */
import { TriangleAlert } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import { waCall, type WaNumber, type WaStatus } from "../leads/whatsapp-client";
import { limitWords, nearWords, typedRupees } from "../leads/whatsapp-money";
import reach from "../leads/whatsapp-reach.module.css";
import { notify } from "../notice-center";
import screens from "./app-screens.module.css";
import styles from "./whatsapp-limit.module.css";

const PICKS = [200, 500, 1000];
const shown = (rupees: number) => rupees.toLocaleString("en-IN");

/** Most of the month's limit is used: one line where a manager can raise it. */
export function LimitLine({
  number,
  named = false,
}: {
  number: WaNumber;
  /** Several numbers: say which. */
  named?: boolean;
}) {
  const words = number.monthlyLimit ? nearWords(number.monthlyLimit) : null;
  if (!words) return null;
  return (
    <section className={reach.line} aria-label="Monthly limit">
      <p className={reach.words}>
        <TriangleAlert size={20} aria-hidden="true" />
        <span>{named ? `${number.displayNumber}: ${words}` : words}</span>
      </p>
    </section>
  );
}

export function MonthlyLimit({
  number,
  onSaved,
  dock,
}: {
  number: WaNumber;
  onSaved: (next: WaStatus) => void;
  /** The screens' own Save and Discard. */
  dock: (state: {
    dirty: boolean;
    busy: boolean;
    ready: boolean;
    onSave: () => void;
    onDiscard: () => void;
  }) => ReactNode;
}) {
  const limit = number.monthlyLimit;
  const [draft, setDraft] = useState<{ none: boolean; text: string } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const hint = useId();
  if (!limit) return null;
  const { rupees } = limit;
  const edit = draft ?? {
    none: rupees === null,
    text: rupees === null ? "" : shown(rupees),
  };
  const amount = edit.none ? null : typedRupees(edit.text);
  const invalid = !edit.none && edit.text.trim() !== "" && amount === null;
  // An emptied field is an edit too: only the button takes the limit off.
  const dirty = edit.none
    ? rupees !== null
    : amount === null || amount !== rupees;
  const under = amount !== null && dirty && amount < limit.used;
  const save = async () => {
    setBusy(true);
    try {
      onSaved(
        await waCall<WaStatus>(`/whatsapp/numbers/${number.id}/monthly-limit`, {
          method: "PUT",
          body: JSON.stringify({
            rupees: amount,
            revision: limit.revision,
            commandId: crypto.randomUUID(),
          }),
        }),
      );
      setDraft(null);
    } catch (error) {
      notify({
        id: "wa-monthly-limit",
        tone: "error",
        title: "Limit not saved",
        message: error instanceof Error ? error.message : "Try again.",
      });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <LimitLine number={number} />
      <section className={screens.form} data-card="" aria-label="Monthly limit">
        <p className={styles.used}>{limitWords(limit)}</p>
        <label className={screens.field}>
          <span>Most to spend in a month</span>
          <span className={styles.amount}>
            <span aria-hidden="true">₹</span>
            <input
              data-sx-feature="settings_whatsapp_limit_amount"
              inputMode="numeric"
              autoComplete="off"
              maxLength={11}
              value={edit.text}
              placeholder="No limit"
              disabled={busy}
              aria-invalid={invalid}
              aria-describedby={hint}
              onChange={(event) =>
                setDraft({ none: false, text: event.target.value })
              }
            />
          </span>
        </label>
        <div className={styles.picks} role="group" aria-label="Quick picks">
          {PICKS.map((pick) => (
            <button
              key={pick}
              type="button"
              className={styles.pick}
              data-sx-feature="settings_whatsapp_limit_pick"
              aria-pressed={!edit.none && amount === pick}
              disabled={busy}
              onClick={() => setDraft({ none: false, text: shown(pick) })}
            >
              ₹{shown(pick)}
            </button>
          ))}
          <button
            type="button"
            className={styles.pick}
            data-sx-feature="settings_whatsapp_limit_none"
            aria-pressed={edit.none}
            disabled={busy}
            onClick={() => setDraft({ none: true, text: "" })}
          >
            No limit
          </button>
        </div>
        <p id={hint} className={styles.hint} role="status">
          {invalid
            ? "Type whole rupees, from 1 to 10,00,000."
            : under
              ? "More than this is used already, so nothing more goes out this month."
              : null}
        </p>
      </section>
      <p className={screens.quiet}>
        At the limit, messages stop until the next month. This is our estimate
        with tax; Meta’s bill is the final one.
      </p>
      {dock({
        dirty,
        busy,
        ready: edit.none || amount !== null,
        onSave: () => void save(),
        onDiscard: () => setDraft(null),
      })}
    </>
  );
}
