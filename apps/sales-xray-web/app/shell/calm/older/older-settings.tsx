"use client";

import { controlChoiceValue } from "../../../ui/kit";
import {
  CalendarClock,
  Clock3,
  Info,
  ListChecks,
  LockKeyhole,
  Phone,
  RotateCcw,
  UsersRound,
} from "lucide-react";
import { useEffect, useState } from "react";

import { LeadsError } from "../../../leads/leads-client";
import { notify } from "../../../notice-center";
import { Button, SkeletonRow } from "../../../ui/kit";
import { useWorkspaceAccess } from "../../../workspace-access";
import {
  DAYS,
  olderChanged,
  readOlderPreview,
  saveOlder,
  undoOlder,
  type OlderDays,
  type OlderPreview,
} from "./older-client";
import styles from "./older.module.css";
import typeStyles from "../calm-type.module.css";

const ACTIVITY = [
  [Clock3, "It came in"],
  [RotateCcw, "The same person enquired again"],
  [Phone, "Someone called"],
  [ListChecks, "Its stage changed"],
  [UsersRound, "It was given to someone"],
  [CalendarClock, "A follow-up was set"],
] as const;

const OPTIONS = [...DAYS, null] as const;
const count = (number: number) => number.toLocaleString("en-IN");
const label = (days: OlderDays | null) =>
  days === null ? "Never" : `${days} days`;

export function OlderSettings() {
  const access = useWorkspaceAccess();
  const context = access?.status === "ready" ? access.context : null;
  return context ? (
    <Settings key={`${context.tenantId}:${context.personId}`} />
  ) : null;
}

function Settings() {
  const [preview, setPreview] = useState<OlderPreview | null>(null);
  const [failed, setFailed] = useState(false);
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [undo, setUndo] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void readOlderPreview(controller.signal).then(setPreview, () => {
      if (!controller.signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, [version]);

  async function setDays(days: OlderDays | null) {
    setBusy(true);
    try {
      const saved = await saveOlder(days);
      if (saved.applied) {
        setPreview((current) =>
          current ? { ...current, older_after_days: days } : null,
        );
        setUndo(saved.run_id);
        setVersion((value) => value + 1);
        olderChanged();
      }
    } catch (error) {
      notify({
        id: "older-setting",
        title: "Could not save this setting",
        message: error instanceof LeadsError ? error.message : undefined,
        tone: "error",
      });
    } finally {
      setBusy(false);
    }
  }

  async function restore(runId: string) {
    setBusy(true);
    try {
      await undoOlder(runId);
      setUndo(null);
      setVersion((value) => value + 1);
      olderChanged();
    } catch (error) {
      notify({
        id: "older-setting",
        title: "Could not undo this setting",
        message: error instanceof LeadsError ? error.message : undefined,
        tone: "error",
      });
    } finally {
      setBusy(false);
    }
  }

  const value = preview?.older_after_days ?? null;
  const matching = value === null ? 0 : (preview?.by_days[value] ?? 0);
  return (
    <main className={styles.settings}>
      <header className={styles.settingsHeading}>
        <h1 className={typeStyles.title}>Keep lists fresh</h1>
        <p>Leads nobody has touched for a while move into Leads › Older.</p>
      </header>
      {preview ? (
        <div className={styles.settingsGrid}>
          <div className={styles.settingsStack}>
            <section className={styles.card}>
              <h2 className={typeStyles.headline}>
                When a lead moves to Older
              </h2>
              <p>This setting applies to the whole company.</p>
              <label className={styles.settingControl}>
                Move a lead to Older after
                <select
                  data-sx-feature="shell_calm_older_days_before_a_lead"
                  value={value ?? "never"}
                  disabled={!preview.can_edit || busy}
                  onChange={(event) => {
                    const next = OPTIONS.find(
                      (days) => String(days ?? "never") === event.target.value,
                    );
                    if (next !== undefined) void setDays(next);
                  }}
                  aria-label="Days before a lead moves to Older"
                >
                  {OPTIONS.map((days) => (
                    <option
                      key={days ?? "never"}
                      value={days ?? "never"}
                      data-sx-value={controlChoiceValue(
                        {
                          "14": "days_14",
                          "30": "days_30",
                          "60": "days_60",
                          "90": "days_90",
                          never: "never",
                        },
                        String(days ?? "never"),
                      )}
                    >
                      {label(days)}
                    </option>
                  ))}
                </select>
                without anything happening.
              </label>
              <p className={styles.preview} aria-live="polite">
                <Info size={17} aria-hidden="true" />
                <span>
                  With {label(value).toLowerCase()},{" "}
                  <strong>{count(matching)}</strong> of{" "}
                  <strong>{count(preview.open)}</strong> open leads move to
                  Older. The leads stay as they are.
                </span>
              </p>
              <p className={styles.optionsTitle}>
                How many would move with each choice
              </p>
              <ul className={styles.options}>
                {OPTIONS.map((days) => {
                  const total =
                    days === null ? 0 : (preview.by_days[days] ?? 0);
                  return (
                    <li
                      key={days ?? "never"}
                      data-current={value === days || undefined}
                    >
                      <span>
                        {label(days)}
                        {value === days ? (
                          <span className={styles.now}>Now</span>
                        ) : null}
                      </span>
                      <strong>{count(total)}</strong>
                      <progress
                        value={total}
                        max={Math.max(1, preview.open)}
                        aria-label={`${count(total)} of ${count(preview.open)} open leads`}
                      />
                    </li>
                  );
                })}
              </ul>
              <footer className={styles.permission}>
                <LockKeyhole size={14} aria-hidden="true" />
                <span>
                  Owners and admins can change this setting. Managers can view
                  it.
                </span>
                {undo ? (
                  <button
                    data-sx-feature="shell_calm_older_undo"
                    type="button"
                    className={styles.subtle}
                    disabled={busy}
                    onClick={() => void restore(undo)}
                  >
                    Undo
                  </button>
                ) : null}
              </footer>
            </section>
            <section className={styles.card}>
              <h2 className={typeStyles.headline}>
                Older leads come back by themselves
              </h2>
              <p>
                When something happens to a lead, it returns to your work lists.
                To bring one back now, open it and choose Bring back to set a
                follow-up for today.
              </p>
            </section>
          </div>
          <section className={`${styles.card} ${styles.activity}`}>
            <h2 className={typeStyles.headline}>What keeps a lead fresh</h2>
            <ul>
              {ACTIVITY.map(([Icon, words]) => (
                <li key={words}>
                  <span>
                    <Icon size={16} aria-hidden="true" />
                  </span>
                  {words}
                </li>
              ))}
            </ul>
            <h3>Never moves to Older</h3>
            <p>
              A lead with a follow-up ahead. Won, lost, junk, archived and test
              leads stay in their own views.
            </p>
          </section>
        </div>
      ) : failed ? (
        <div className={styles.card}>
          <p>This setting could not load.</p>
          <Button
            data-sx-feature="shell_calm_older_try_again"
            onClick={() => {
              setFailed(false);
              setVersion((value) => value + 1);
            }}
          >
            Try again
          </Button>
        </div>
      ) : (
        <SkeletonRow />
      )}
    </main>
  );
}
