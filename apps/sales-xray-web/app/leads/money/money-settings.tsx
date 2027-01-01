"use client";

/**
 * Where the money goes, and reminders that go by themselves: off until a
 * manager switches them on, each day on or off by itself.
 */

import { ChevronRight, Percent, Undo2 } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { useIPhoneApp } from "../../in-app-client";
import { notify } from "../../notice-center";
import { Sheet } from "../../ui/sheet";
import {
  newCommand,
  readMoneySettings,
  saveMoneySettings,
  undoList,
  type MoneyPageData,
  type MoneySettings,
  type Step,
} from "./money-client";
import { sayFailed } from "./person-sheet";
import knob from "../../ui/knob.module.css";
import styles from "./person-sheet.module.css";
import { UpiForm } from "./upi-form";

const STEPS: { key: Step; label: string }[] = [
  { key: "before", label: "2 days before" },
  { key: "day", label: "On the day" },
  { key: "after3", label: "3 days late" },
  { key: "after7", label: "7 days late" },
];

export function MoneySettingsSheet({
  open,
  setup,
  lastList,
  offersCommission = false,
  onClose,
  onSaved,
  onChanged,
}: {
  /** The owner, before commission is on: the way to its set-up. */
  offersCommission?: boolean;
  open: boolean;
  setup: MoneySettings;
  lastList: MoneyPageData["last_list"];
  onClose: () => void;
  onSaved: (next: MoneySettings) => void;
  onChanged: () => void;
}) {
  const iPhoneApp = useIPhoneApp();
  const [busy, setBusy] = useState(false);
  const save = async (next: { ladder?: boolean; steps?: Step[] }) => {
    if (busy) return;
    setBusy(true);
    try {
      onSaved(await saveMoneySettings(setup, next));
    } catch (error) {
      sayFailed("Not saved", error);
      // Someone else may have changed it: what stands now is shown.
      await readMoneySettings().then(onSaved, () => undefined);
    } finally {
      setBusy(false);
    }
  };
  const ready = setup.whatsapp === "ready";
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Reminders and UPI"
      className={styles.sheet}
      data-sx-feature="money_settings"
    >
      <div className={styles.view}>
        {setup.can_manage ? (
          <section className={styles.part} aria-label="Reminders">
            <label className={styles.yes}>
              <span>
                <strong>Remind by itself</strong>
                <small>{"On WhatsApp, 10\u00a0am to 7\u00a0pm"}</small>
              </span>
              <input
                type="checkbox"
                role="switch"
                className={knob.knob}
                checked={setup.ladder}
                disabled={busy || (!ready && !setup.ladder)}
                data-sx-feature="money_settings_ladder"
                onChange={(event) =>
                  void save({ ladder: event.target.checked })
                }
              />
            </label>
            {ready || setup.ladder ? (
              <>
                <div
                  className={styles.steps}
                  role="group"
                  aria-label="When"
                  data-off={setup.ladder ? undefined : ""}
                >
                  {STEPS.map(({ key, label }) => {
                    const on = setup.steps.includes(key);
                    return (
                      <button
                        key={key}
                        type="button"
                        aria-pressed={on}
                        disabled={busy || (on && setup.steps.length === 1)}
                        data-sx-feature="money_settings_step"
                        data-sx-kind="toggle"
                        onClick={() =>
                          void save({
                            steps: STEPS.map((step) => step.key).filter(
                              (step) =>
                                step === key ? !on : setup.steps.includes(step),
                            ),
                          })
                        }
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
                {setup.sample ? (
                  <div className={styles.chat} data-small="">
                    <div className={styles.bubble}>
                      <p>{setup.sample}</p>
                    </div>
                  </div>
                ) : null}
                <p className={styles.note}>
                  Only to people who agreed to WhatsApp. Never after they write
                  STOP, and never before a day they promised.
                </p>
              </>
            ) : null}
            {ready ? null : (
              <Link className={styles.quiet} href="/settings/apps/whatsapp">
                {setup.whatsapp === "no_number"
                  ? "Connect your company’s WhatsApp first"
                  : "Make a payment reminder first"}
              </Link>
            )}
          </section>
        ) : null}
        {setup.can_set_upi && !iPhoneApp ? (
          <section className={styles.part} aria-label="UPI">
            <UpiForm key={setup.revision} setup={setup} onSaved={onSaved} />
          </section>
        ) : null}
        {setup.can_set_upi && !iPhoneApp && setup.pay_link !== undefined ? (
          <Link
            className={styles.quiet}
            href="/settings/apps/razorpay"
            data-sx-feature="money_settings_razorpay"
          >
            {setup.pay_link
              ? "Razorpay is connected"
              : "Connect Razorpay for payment links"}
            <ChevronRight size={18} aria-hidden="true" />
          </Link>
        ) : null}
        {offersCommission && !iPhoneApp ? (
          <Link
            className={styles.quiet}
            href="/leads/money/commission"
            data-sx-feature="money_settings_commission"
          >
            <Percent size={18} aria-hidden="true" />
            Set up sellers’ commission
          </Link>
        ) : null}
        {setup.can_manage && lastList ? (
          <button
            type="button"
            className={styles.quiet}
            disabled={busy}
            data-sx-feature="money_settings_undo_list"
            onClick={() => {
              setBusy(true);
              undoList(lastList.file_id, newCommand())
                .then(
                  () => {
                    notify({
                      id: "money-list",
                      tone: "success",
                      title: `${lastList.name} is taken back`,
                      message: "What was paid stays",
                      timeout: 5000,
                    });
                    onChanged();
                    onClose();
                  },
                  (error) => sayFailed("Not taken back", error),
                )
                .finally(() => setBusy(false));
            }}
          >
            <Undo2 size={18} aria-hidden="true" />
            <span>Take back {lastList.name}</span>
          </button>
        ) : null}
      </div>
    </Sheet>
  );
}
