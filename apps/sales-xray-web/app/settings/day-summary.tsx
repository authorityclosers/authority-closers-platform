"use client";

/**
 * The team's day on your phone at 7 in the evening, as a switch in the
 * Settings list itself: one tap, with nothing to look for. The same switch as
 * Phone & alerts has (owner-alerts), for owners and admins.
 */
import { ChartColumn } from "lucide-react";
import { useEffect, useState } from "react";

import { identityOf } from "../calls-cache";
import {
  OwnerAlertsError,
  readOwnerAlerts,
  saveOwnerAlerts,
  summaryWhen,
  type OwnerAlerts,
} from "../dashboard/owner-alerts-client";
import { inPhoneApp } from "../leads/native-phone";
import { notify } from "../notice-center";
import { keepData, useKept } from "../shell/kept-data";
import { haptic, tick } from "../ui/haptics";
import switchStyles from "../ui/state-switch.module.css";
import { useWorkspaceAccess } from "../workspace-access";
import { noPhoneWords } from "./notifications-client";
import styles from "./settings-index.module.css";

/** Monday to Saturday, as Phone & alerts turns it on. */
const WORK_WEEK = [0, 1, 2, 3, 4, 5];
const KEPT = "settings:day-summary";

export function DaySummaryRow() {
  const who = identityOf(useWorkspaceAccess()?.context);
  const kept = useKept<OwnerAlerts>(who, KEPT);
  const [read, setRead] = useState<OwnerAlerts | null>(null);
  // The knob answers the tap; the server's word follows.
  const [asked, setAsked] = useState<boolean | null>(null);
  const view = read ?? kept ?? null;
  const on = asked ?? Boolean(view?.summary_days.length);

  useEffect(() => {
    const controller = new AbortController();
    readOwnerAlerts(controller.signal).then(
      (next) => {
        if (controller.signal.aborted) return;
        setRead(next);
        if (who) keepData(who, KEPT, next);
      },
      () => {
        // The switch stays where it was; Phone & alerts says what is wrong.
      },
    );
    return () => controller.abort();
  }, [who]);

  const turn = async () => {
    if (!view || asked !== null) return;
    const next = !on;
    tick();
    setAsked(next);
    try {
      // The four alerts are the whole company's and are saved along: as they
      // are this moment, not as this list last showed them.
      const now = await readOwnerAlerts();
      const saved = await saveOwnerAlerts({
        first_call: now.first_call,
        missed_call: now.missed_call,
        no_follow_up: now.no_follow_up,
        seller_idle: now.seller_idle,
        summary_days: next ? WORK_WEEK : [],
      });
      setRead(saved);
      if (who) keepData(who, KEPT, saved);
      haptic("success");
      if (next && saved.phones === 0)
        notify({
          id: "day-summary",
          tone: "info",
          title: "It comes to your phone",
          message: noPhoneWords(inPhoneApp()),
        });
    } catch (error) {
      haptic("error");
      notify({
        id: "day-summary",
        tone: "error",
        title: "That wasn’t saved",
        message:
          error instanceof OwnerAlertsError && error.status < 500
            ? error.message
            : "Check your connection and try again.",
      });
    } finally {
      setAsked(null);
    }
  };

  return (
    <li className={styles.row} data-section="day-summary">
      <span className={styles.tile} data-tone="company" aria-hidden="true">
        <ChartColumn size={18} strokeWidth={2} />
      </span>
      <span className={styles.name}>
        Daily summary
        <small className={styles.sub}>
          {view?.summary_days.length && on
            ? summaryWhen(view.summary_days)
            : "7 PM, on your phone"}
        </small>
      </span>
      <button
        data-sx-feature="settings_notice_daily_summary"
        data-sx-kind="managed"
        type="button"
        role="switch"
        aria-checked={on}
        aria-label="Daily summary at 7 PM"
        aria-busy={asked !== null || undefined}
        disabled={!view}
        className={switchStyles.switch}
        onClick={() => void turn()}
      >
        <span aria-hidden="true" />
      </button>
    </li>
  );
}
