"use client";

/**
 * The leakage report's own rules, for owners and managers: what one sale is
 * worth, how long a lead gets to buy, when it has gone quiet, how late a
 * promised call may be, how many tries before giving up and the holidays. One Save
 * sends only what was changed, on the revision it was read at; when somebody
 * else saved first, the newest values come in under the person's own changes.
 */
import { ChevronRight, Minus, Plus } from "lucide-react";
import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";

import { PriceDiffers } from "../dashboard/price-list";
import { inr } from "../dashboard/revenue-client";
import { LeadsError } from "../leads/leads-client";
import { amountOf } from "../leads/pipeline/amount";
import { notify } from "../notice-center";
import { DaysOff } from "../organisation/setup/days-off";
import { clock, dayWords } from "../organisation/setup/work-hours-card";
import { DidntLoad } from "../ui/didnt-load";
import { Button } from "../ui/kit";
import { Sheet } from "../ui/sheet";
import {
  LEAKAGE_CHANGED,
  readLeakageSettings,
  saveLeakageSettings,
  type LeakageSettingsChange,
} from "./leakage-settings-client";
import styles from "./leakage-settings.module.css";
import type { LeakageBasis, LeakageSettings } from "./leakage-types";
import { rupeesInFull } from "./reason-words";

/** Where work hours are set, open on their card. */
export const WORK_HOURS_HREF = "/settings/lead-rules?part=hours";

const OUTCOME_DAYS = [15, 30, 45, 60, 90];
const GRACE = [15, 30, 60, 90, 120, 180, 240, 480];
const QUIET = { least: 2, most: 60 };
const TRIES = { most: 20, first: 5 };
/** The server takes up to ₹10 crore for one sale. */
const MOST_A_SALE = 100_000_000;
const GROUPED = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });

/** The form's own shape while the settings are read. */
const GHOST: LeakageSettings = {
  schema: "lead-desk/1",
  revision: 0,
  outcome_days: 45,
  grace_minutes: 60,
  quiet_days: 7,
  routine_tries: null,
  typical_deal: null,
  hours: { set: true, days: [], start: "10:00", end: "19:00", days_off: [] },
  can_manage: false,
};

/** "45 min", "1 h", "1 h 30 min". */
const lateWords = (minutes: number) => {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return [hours ? `${hours} h` : "", rest ? `${rest} min` : ""]
    .filter(Boolean)
    .join(" ");
};

/** Only what differs from what is saved: that is all that is sent. */
export function changedOnly(
  saved: LeakageSettings,
  draft: LeakageSettingsChange,
): LeakageSettingsChange {
  const change: LeakageSettingsChange = {};
  if (
    draft.outcome_days !== undefined &&
    draft.outcome_days !== saved.outcome_days
  )
    change.outcome_days = draft.outcome_days;
  if (
    draft.grace_minutes !== undefined &&
    draft.grace_minutes !== saved.grace_minutes
  )
    change.grace_minutes = draft.grace_minutes;
  if (draft.quiet_days !== undefined && draft.quiet_days !== saved.quiet_days)
    change.quiet_days = draft.quiet_days;
  if (
    draft.routine_tries !== undefined &&
    draft.routine_tries !== (saved.routine_tries ?? 0)
  )
    change.routine_tries = draft.routine_tries;
  if (
    draft.typical_deal !== undefined &&
    draft.typical_deal !== (saved.typical_deal ?? 0)
  )
    change.typical_deal = draft.typical_deal;
  if (
    draft.days_off !== undefined &&
    [...draft.days_off].sort().join() !==
      [...saved.hours.days_off].sort().join()
  )
    change.days_off = [...draft.days_off].sort();
  return change;
}

function Steps({
  label,
  words,
  less,
  more,
  feature,
}: {
  label: string;
  words: string;
  /** Null at the end of the way. */
  less: (() => void) | null;
  more: (() => void) | null;
  feature: string;
}) {
  return (
    <div className={styles.line} role="group" aria-label={label}>
      <span className={styles.name}>{label}</span>
      <span className={styles.stepper}>
        <button
          type="button"
          data-sx-feature={feature}
          aria-label={`${label}: less`}
          disabled={!less}
          onClick={less ?? undefined}
        >
          <Minus size={18} strokeWidth={2.2} aria-hidden="true" />
        </button>
        <output aria-live="polite">{words}</output>
        <button
          type="button"
          data-sx-feature={feature}
          aria-label={`${label}: more`}
          disabled={!more}
          onClick={more ?? undefined}
        >
          <Plus size={18} strokeWidth={2.2} aria-hidden="true" />
        </button>
      </span>
    </div>
  );
}

function Block({
  title,
  note,
  children,
}: {
  title: string;
  note?: string;
  children: ReactNode;
}) {
  return (
    <section className={styles.block} aria-label={title}>
      <h3>{title}</h3>
      {children}
      {note ? <p>{note}</p> : null}
    </section>
  );
}

type SaleBasis = Pick<
  LeakageBasis,
  | "value"
  | "value_from"
  | "value_stays"
  | "value_earned"
  | "value_low"
  | "value_high"
>;

/** Which figure counts now, in few words. */
function saleNote(basis?: SaleBasis): string {
  const own = basis?.value_from === "own" && basis.value !== null;
  const { value_low: low, value_high: high } = basis ?? {};
  if (own && low && high)
    return `The middle of your own sales counts${basis.value_stays ? " until you set it" : " now"}, here and on Home: ${inr(basis.value!)}. They run from ${rupeesInFull(low)} to ${rupeesInFull(high)}.`;
  if (own)
    return basis.value_stays
      ? `Your own average counts until you set it, here and on Home: ${inr(basis.value!)}.`
      : `Your own average counts now, here and on Home: ${inr(basis.value!)}.`;
  if (basis?.value_earned)
    return "What you earn on one sale. Home's estimate uses it too.";
  return basis?.value_stays
    ? "Home's estimate uses it too."
    : "Used here and on Home until 5 of your sales have an amount.";
}

export function LeakageSettingsSheet({
  open,
  onClose,
  onSaved,
  basis,
}: {
  open: boolean;
  onClose: () => void;
  /** Saved: the report should be read again. */
  onSaved?: (saved: LeakageSettings) => void;
  /** What the report stands on now, for what one sale is worth. */
  basis?: SaleBasis;
}) {
  const [saved, setSaved] = useState<LeakageSettings | null>(null);
  const [draft, setDraft] = useState<LeakageSettingsChange>({});
  // Typed as it is said: "45000", "45,000", "1.5 L".
  const [sale, setSale] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [round, setRound] = useState(0);
  // Each opening starts from what is saved now.
  const [was, setWas] = useState(false);
  if (open !== was) {
    setWas(open);
    if (open) {
      setSaved(null);
      setDraft({});
      setSale(null);
      setFailed(false);
      setSaving(false);
    }
  }
  useEffect(() => {
    if (!open) return;
    const ending = new AbortController();
    readLeakageSettings(ending.signal).then(
      (next) => {
        if (ending.signal.aborted) return;
        setSaved(next);
        setFailed(false);
      },
      () => {
        if (!ending.signal.aborted) setFailed(true);
      },
    );
    return () => ending.abort();
  }, [open, round]);

  const now = saved ?? GHOST;
  const set = (part: LeakageSettingsChange) =>
    setDraft((before) => ({ ...before, ...part }));
  const days = draft.outcome_days ?? now.outcome_days;
  const grace = draft.grace_minutes ?? now.grace_minutes;
  const quiet = draft.quiet_days ?? now.quiet_days;
  const tries = draft.routine_tries ?? now.routine_tries ?? 0;
  const off = draft.days_off ?? now.hours.days_off;
  const typed =
    sale ?? (now.typical_deal ? GROUPED.format(now.typical_deal) : "");
  const amount = typed.trim() === "" ? 0 : amountOf(typed);
  // A bigger sale saved elsewhere (in the set-up, on Home) is not wrong here.
  const wrong = sale !== null && (amount === null || amount > MOST_A_SALE);
  const change = saved
    ? changedOnly(saved, {
        ...draft,
        ...(sale === null || wrong ? {} : { typical_deal: amount ?? 0 }),
      })
    : {};
  const changed = Object.keys(change).length > 0;
  const graceBefore = GRACE.filter((value) => value < grace).at(-1);
  const graceAfter = GRACE.find((value) => value > grace);

  const save = async () => {
    if (!saved || saving || wrong) return;
    if (!changed) return onClose();
    setSaving(true);
    try {
      const next = await saveLeakageSettings(saved.revision, change);
      setSaved(next);
      onSaved?.(next);
      onClose();
    } catch (reason) {
      // Somebody saved first: their values come in, this person's stay on top.
      if (reason instanceof LeadsError && reason.status === 409)
        setRound((before) => before + 1);
      notify({
        id: "leakage-settings",
        tone: "error",
        title: "Not saved",
        message: reason instanceof LeadsError ? reason.message : "Try again.",
      });
    } finally {
      setSaving(false);
    }
  };

  const again = () => {
    setFailed(false);
    setRound((before) => before + 1);
  };

  return (
    <Sheet
      data-sx-feature="leakage_settings_sheet"
      open={open}
      onClose={onClose}
      title="Change how it's worked out"
      footer={
        failed && saved ? (
          // Somebody saved first and their values didn't come: read again
          // before anything can be saved on top of them.
          <div className={styles.again} role="alert">
            <p>
              The newest settings didn&apos;t load. What you changed is still
              here.
            </p>
            <Button
              variant="primary"
              className={styles.save}
              data-sx-feature="leakage_settings_again"
              onClick={again}
            >
              Try again
            </Button>
          </div>
        ) : failed ? undefined : (
          <Button
            variant="primary"
            className={styles.save}
            data-sx-feature="leakage_settings_save"
            disabled={!saved || !changed || wrong || saving}
            onClick={() => void save()}
          >
            {saving ? "Saving" : "Save"}
          </Button>
        )
      }
    >
      {failed && !saved ? (
        <DidntLoad
          what="These settings"
          note="Nothing was changed."
          onRetry={again}
        />
      ) : (
        <form
          className={styles.form}
          aria-busy={saved ? undefined : true}
          inert={!saved || saving}
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <Block title="One sale is worth" note={saleNote(basis)}>
            <label className={styles.amount}>
              <span aria-hidden="true">₹</span>
              <input
                data-sx-feature="leakage_settings_sale"
                aria-label="What one sale is worth, in rupees"
                inputMode="decimal"
                autoComplete="off"
                maxLength={24}
                placeholder="45,000"
                value={typed}
                aria-invalid={wrong || undefined}
                onChange={(event) => setSale(event.target.value)}
              />
            </label>
            {/* The list is saved by itself, so these settings and the report
                are read again. What a broker earns is no price of a piece. */}
            {basis?.value_earned ? null : (
              <PriceDiffers
                onSaved={() => {
                  setRound((before) => before + 1);
                  window.dispatchEvent(new Event(LEAKAGE_CHANGED));
                }}
              />
            )}
          </Block>
          <Block
            title="Days a lead gets to buy"
            note="Set it to how long a sale usually takes."
          >
            <div
              className={styles.pills}
              role="group"
              aria-label="Days a lead gets to buy"
            >
              {OUTCOME_DAYS.map((value) => (
                <button
                  key={value}
                  type="button"
                  data-sx-feature="leakage_settings_outcome_days"
                  aria-pressed={days === value}
                  onClick={() => set({ outcome_days: value })}
                >
                  {value}
                </button>
              ))}
            </div>
          </Block>
          <div className={styles.lines}>
            <Steps
              label="Quiet after"
              words={`${quiet} days`}
              feature="leakage_settings_quiet_days"
              less={
                quiet > QUIET.least
                  ? () => set({ quiet_days: quiet - 1 })
                  : null
              }
              more={
                quiet < QUIET.most ? () => set({ quiet_days: quiet + 1 }) : null
              }
            />
            <Steps
              label="A promised call may be late by"
              words={lateWords(grace)}
              feature="leakage_settings_grace"
              less={
                graceBefore ? () => set({ grace_minutes: graceBefore }) : null
              }
              more={
                graceAfter ? () => set({ grace_minutes: graceAfter }) : null
              }
            />
            <Steps
              label="Tries before giving up"
              words={tries ? String(tries) : "Not set"}
              feature="leakage_settings_tries"
              less={tries ? () => set({ routine_tries: tries - 1 }) : null}
              more={
                tries < TRIES.most
                  ? () =>
                      set({ routine_tries: tries ? tries + 1 : TRIES.first })
                  : null
              }
            />
          </div>
          {now.hours.set ? (
            <Block title="Holidays" note="No wait counts on these days.">
              <DaysOff
                days={off}
                onChange={(next) => set({ days_off: next })}
              />
            </Block>
          ) : null}
          <Link
            className={styles.hours}
            href={WORK_HOURS_HREF}
            data-sx-feature="leakage_settings_work_hours"
          >
            <span className={styles.name}>Work hours</span>
            <span className={styles.set}>
              {now.hours.set
                ? `${dayWords(now.hours.days)}, ${clock(now.hours.start)}–${clock(now.hours.end)}`
                : "Not set"}
            </span>
            <ChevronRight size={18} aria-hidden="true" />
          </Link>
        </form>
      )}
    </Sheet>
  );
}
