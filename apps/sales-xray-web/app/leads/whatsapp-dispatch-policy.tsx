"use client";

import { useId, useRef, useState } from "react";

import { notify } from "../notice-center";
import { cardStyles, Group, StatusPill, SwitchRow } from "./app-card";
import {
  waCall,
  type WaDispatchPolicy,
  type WaNumber,
  type WaStatus,
} from "./whatsapp-client";

const MODES = [
  ["MANUAL_ONLY", "Only what people send"],
  ["DRY_RUN", "Nobody, just test"],
  ["ALLOWLIST_ONLY", "Test phones only"],
  ["LIVE", "Everyone"],
] as const;

function policyKey(id: string, policy: WaDispatchPolicy | undefined) {
  return JSON.stringify([
    id,
    policy?.revision,
    policy?.mode,
    policy?.allowlist,
    policy?.paused,
    policy?.enforced,
    policy?.globalStop,
  ]);
}

/** One number's send limit as it is edited, and saving it. */
export function useDispatchPolicy(
  number: WaNumber,
  onSaved: (status: WaStatus) => void,
) {
  const current = number.dispatchPolicy;
  const sending = useRef(false);
  const [checked, setChecked] = useState({ id: number.id, policy: current });
  const [mode, setMode] = useState<WaDispatchPolicy["mode"]>(
    current?.mode ?? "DRY_RUN",
  );
  const [phones, setPhones] = useState(current?.allowlist.join("\n") ?? "");
  const [paused, setPaused] = useState(current?.paused ?? true);
  const [reason, setReason] = useState("review");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [invalid, setInvalid] = useState("");
  const dirty =
    mode !== (checked.policy?.mode ?? "DRY_RUN") ||
    phones !== (checked.policy?.allowlist.join("\n") ?? "") ||
    paused !== (checked.policy?.paused ?? true);
  const changed =
    policyKey(checked.id, checked.policy) !== policyKey(number.id, current);
  function loadLatest() {
    setChecked({ id: number.id, policy: current });
    setMode(current?.mode ?? "DRY_RUN");
    setPhones(current?.allowlist.join("\n") ?? "");
    setPaused(current?.paused ?? true);
    setReason("review");
    setConfirmed(false);
    setSaved(false);
    setInvalid("");
  }
  // Reconcile before rendering controls; an edited draft requires explicit discard.
  if (changed && !dirty && !busy) loadLatest();
  async function save() {
    if (sending.current || changed) return;
    const allowlist =
      mode === "ALLOWLIST_ONLY"
        ? phones
            .split(/[\n,]/)
            .map((s) => s.trim())
            .filter(Boolean)
        : (checked.policy?.allowlist ?? []);
    if (
      allowlist.some((s) => !/^\+[1-9][0-9]{7,14}$/.test(s)) ||
      (mode === "ALLOWLIST_ONLY" && !allowlist.length)
    ) {
      setInvalid("Use full phone numbers with + and the country code.");
      return;
    }
    setInvalid("");
    sending.current = true;
    setBusy(true);
    try {
      const next = await waCall<WaStatus>(
        `/whatsapp/numbers/${number.id}/dispatch-policy`,
        {
          method: "PUT",
          body: JSON.stringify({
            mode,
            allowlist,
            paused,
            reason,
            revision: checked.policy?.revision ?? 0,
            commandId: crypto.randomUUID(),
            confirmLive: confirmed,
          }),
        },
      );
      const mine = next.numbers.find(
        (item) => item.id === number.id,
      )?.dispatchPolicy;
      if (mine) {
        setChecked({ id: number.id, policy: mine });
        setMode(mine.mode);
        setPhones(mine.allowlist.join("\n"));
        setPaused(mine.paused);
      }
      onSaved(next);
      setSaved(true);
      setConfirmed(false);
    } catch (error) {
      notify({
        id: "wa-send-controls",
        tone: "error",
        title: "Controls not saved",
        message: error instanceof Error ? error.message : "Try again.",
      });
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  return {
    current,
    mode,
    setMode: (next: WaDispatchPolicy["mode"]) => {
      setMode(next);
      setConfirmed(false);
    },
    phones,
    setPhones,
    paused,
    setPaused,
    reason,
    setReason,
    confirmed,
    setConfirmed,
    busy,
    saved,
    invalid,
    dirty,
    changed,
    loadLatest,
    save,
  };
}

/** Owners/admins set one number's send limit; primary action: Save controls. */
export function WhatsAppDispatchPolicy({
  number,
  onSaved,
}: {
  number: WaNumber;
  onSaved: (status: WaStatus) => void;
}) {
  const errorId = useId();
  const {
    current,
    mode,
    setMode,
    phones,
    setPhones,
    paused,
    setPaused,
    reason,
    setReason,
    confirmed,
    setConfirmed,
    busy,
    saved,
    invalid,
    dirty,
    changed,
    loadLatest,
    save,
  } = useDispatchPolicy(number, onSaved);
  return (
    <Group title="Who can get messages">
      <StatusPill
        tone={current?.globalStop || current?.paused ? "warn" : "neutral"}
      >
        {current?.globalStop
          ? "All sends stopped"
          : !current?.enforced
            ? "Saved for rollout"
            : current?.paused
              ? "Sends paused"
              : (MODES.find(([key]) => key === current.mode)?.[1] ??
                "Sends paused")}
      </StatusPill>
      <p className={cardStyles.quietText}>
        {current?.enforced
          ? "These limits apply to replies, tests and automatic messages."
          : "Current send rules stay in place until the release team turns these controls on."}{" "}
        Consent and WhatsApp rules still apply.
      </p>
      <fieldset
        disabled={busy || changed}
        style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}
      >
        <div className={cardStyles.fields}>
          <SwitchRow
            label="Pause this number"
            hint="Stop replies and automatic messages from this number."
            checked={paused}
            onChange={setPaused}
          />
          <label className={cardStyles.field}>
            <span className={cardStyles.fieldLabel}>
              <strong>Send to</strong>
            </span>
            <select
              value={mode ?? "DRY_RUN"}
              onChange={(event) =>
                setMode(event.target.value as WaDispatchPolicy["mode"])
              }
              style={{
                minHeight: 48,
                width: "100%",
                font: "inherit",
                color: "var(--sx-ink)",
                background: "var(--sx-surface)",
                border: "1px solid var(--sx-line)",
                borderRadius: "var(--sx-radius-sm)",
                padding: "10px",
              }}
            >
              {MODES.map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          {mode === "ALLOWLIST_ONLY" ? (
            <label className={cardStyles.field}>
              <span className={cardStyles.fieldLabel}>
                <strong>Test phone numbers</strong>
                <small>
                  One full number per line, with + and the country code.
                </small>
              </span>
              <textarea
                rows={3}
                value={phones}
                onChange={(event) => setPhones(event.target.value)}
                aria-invalid={Boolean(invalid)}
                aria-describedby={invalid ? errorId : undefined}
              />
              {invalid ? (
                <small id={errorId} role="alert">
                  {invalid}
                </small>
              ) : null}
            </label>
          ) : null}
          <label className={cardStyles.field}>
            <span className={cardStyles.fieldLabel}>
              <strong>Reason for change</strong>
            </span>
            <select
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              style={{
                minHeight: 48,
                width: "100%",
                font: "inherit",
                color: "var(--sx-ink)",
                background: "var(--sx-surface)",
                border: "1px solid var(--sx-line)",
                borderRadius: "var(--sx-radius-sm)",
                padding: "10px",
              }}
            >
              <option value="review">Safety review</option>
              <option value="test">Testing</option>
              <option value="rollout">Ready to use</option>
              <option value="incident">Fix a problem</option>
            </select>
          </label>
          {mode === "LIVE" && !paused && dirty ? (
            <SwitchRow
              label="Allow live sends"
              hint="I checked this number, consent and templates."
              checked={confirmed}
              onChange={setConfirmed}
            />
          ) : null}
        </div>
      </fieldset>
      {changed && dirty ? (
        <div className={cardStyles.saveBar}>
          <span role="status">
            These controls changed. Your edits are kept. Load the latest
            controls to discard your edits before saving.
          </span>
          <button
            type="button"
            className={cardStyles.secondary}
            style={{ minHeight: 48 }}
            disabled={busy}
            onClick={loadLatest}
          >
            Load latest controls
          </button>
        </div>
      ) : null}
      {dirty || saved ? (
        <div
          className={cardStyles.saveBar}
          style={{
            paddingBottom: "max(10px, env(safe-area-inset-bottom, 0px))",
          }}
        >
          <span role="status">
            {dirty ? "Save to apply these controls." : "Controls saved."}
          </span>
          {dirty ? (
            <button
              type="button"
              className={cardStyles.primary}
              style={{ minHeight: 48 }}
              disabled={
                busy || changed || (mode === "LIVE" && !paused && !confirmed)
              }
              aria-busy={busy}
              onClick={() => void save()}
            >
              Save controls
            </button>
          ) : null}
        </div>
      ) : null}
    </Group>
  );
}
