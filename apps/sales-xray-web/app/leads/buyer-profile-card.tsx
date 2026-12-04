"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Button, Field, Panel } from "../ui/kit";
import { Sheet } from "../ui/sheet";
import { DidntLoad, useLoadDeadline } from "../ui/didnt-load";
import { commandId, LeadsError } from "./leads-client";
import {
  BHK,
  BUYER_CHOICES,
  BUYER_LABELS,
  buyerBudget,
  readBuyerProfile,
  saveBuyerProfile,
  undoBuyerProfile,
  type BuyerProfile,
  type BuyerView,
} from "./buyer-profile-client";
import styles from "./buyer-profile-card.module.css";

function BuyerForm({
  value,
  onSaved,
  onClose,
  onReload,
}: {
  value: BuyerView;
  onSaved: (next: BuyerView) => void;
  onClose: () => void;
  onReload: () => void;
}) {
  const form = useId();
  const [draft, setDraft] = useState(value.profile);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const attempt = useRef<{ key: string; id: string } | null>(null);
  const set = <K extends keyof BuyerProfile>(key: K, next: BuyerProfile[K]) =>
    setDraft((old) => ({ ...old, [key]: next }));
  const save = async () => {
    if (lock.current) return;
    const patch: Partial<BuyerProfile> = {};
    for (const key of Object.keys(draft) as (keyof BuyerProfile)[]) {
      if (JSON.stringify(draft[key]) !== JSON.stringify(value.profile[key]))
        Object.assign(patch, { [key]: draft[key] });
    }
    if (!Object.keys(patch).length) {
      onClose();
      return;
    }
    if (
      draft.budget_min !== null &&
      draft.budget_max !== null &&
      draft.budget_min > draft.budget_max
    ) {
      setError("Minimum budget must not exceed maximum budget.");
      return;
    }
    const key = JSON.stringify(patch);
    if (attempt.current?.key !== key)
      attempt.current = { key, id: commandId() };
    lock.current = true;
    setBusy(true);
    setError("");
    setConflict(false);
    try {
      onSaved(await saveBuyerProfile(value, patch, attempt.current.id));
      onClose();
    } catch (failure) {
      setConflict(failure instanceof LeadsError && failure.status === 409);
      setError(
        failure instanceof Error
          ? failure.message
          : "Buyer profile could not be saved. Try again.",
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  return (
    <Sheet
      open
      title="Edit buyer profile"
      description="Keep what the buyer has told you. Empty fields stay unknown."
      onClose={() => {
        if (!lock.current) onClose();
      }}
      footer={
        <div className={styles.actions}>
          <Button disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form={form} disabled={busy}>
            {busy ? "Saving…" : "Save buyer profile"}
          </Button>
        </div>
      }
    >
      <form
        id={form}
        className={styles.form}
        aria-busy={busy}
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <fieldset disabled={busy} className={styles.bhk}>
          <legend>BHK preference</legend>
          {BHK.map(([key, label]) => (
            <label key={key}>
              <input
                type="checkbox"
                checked={draft.bhk_preferences.includes(key)}
                onChange={(event) =>
                  set(
                    "bhk_preferences",
                    event.target.checked
                      ? [...draft.bhk_preferences, key]
                      : draft.bhk_preferences.filter((item) => item !== key),
                  )
                }
              />
              {label}
            </label>
          ))}
        </fieldset>
        <p className={styles.hint}>
          Budgets use whole rupees. 80 lakh = 8000000; 1 crore = 10000000.
        </p>
        {(["budget_min", "budget_max"] as const).map((key) => (
          <Field key={key} label={BUYER_LABELS[key]}>
            <input
              type="number"
              min={0}
              max={1000000000000}
              step={1}
              inputMode="numeric"
              disabled={busy}
              value={draft[key] ?? ""}
              onChange={(event) =>
                set(
                  key,
                  event.target.value === "" ? null : Number(event.target.value),
                )
              }
            />
          </Field>
        ))}
        {(Object.keys(BUYER_CHOICES) as (keyof typeof BUYER_CHOICES)[]).map(
          (key) => (
            <Field key={key} label={BUYER_LABELS[key]}>
              <select
                value={draft[key] ?? ""}
                disabled={busy}
                onChange={(event) => set(key, event.target.value || null)}
              >
                <option value="">Not known</option>
                {BUYER_CHOICES[key].map(([choice, label]) => (
                  <option key={choice} value={choice}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
          ),
        )}
        {(
          ["preferred_location", "current_location", "occupation"] as const
        ).map((key) => (
          <Field key={key} label={BUYER_LABELS[key]}>
            <input
              value={draft[key] ?? ""}
              maxLength={200}
              disabled={busy}
              onChange={(event) => set(key, event.target.value || null)}
            />
          </Field>
        ))}
        {error ? <p role="alert">{error}</p> : null}
        {conflict ? (
          <>
            <p className={styles.hint}>
              Close this draft and load the saved profile before editing again.
            </p>
            <Button onClick={onReload}>Close draft and reload</Button>
          </>
        ) : null}
      </form>
    </Sheet>
  );
}

export function BuyerProfileCard({
  leadId,
  revision,
  onChanged,
}: {
  leadId: string;
  revision: number;
  onChanged: () => void;
}) {
  const [value, setValue] = useState<BuyerView | null>(null);
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [retry, setRetry] = useState(0);
  const [editing, setEditing] = useState<BuyerView | null>(null);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const undoAttempt = useRef<{ event: string | null; id: string } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    readBuyerProfile(leadId, controller.signal).then(
      (next) => {
        if (!controller.signal.aborted) {
          setValue((old) =>
            !old || next.revision >= old.revision ? next : old,
          );
          setLoaded(true);
          setError("");
        }
      },
      (failure) => {
        if (!controller.signal.aborted) {
          setError(failure instanceof Error ? failure.message : "Try again.");
          setLoaded(true);
        }
      },
    );
    return () => controller.abort();
  }, [leadId, revision, retry]);
  const late = useLoadDeadline(!loaded);
  const changed = (next: BuyerView) => {
    setValue(next);
    setError("");
    onChanged();
  };
  const undo = async () => {
    if (!value || lock.current) return;
    if (undoAttempt.current?.event !== value.event_id)
      undoAttempt.current = { event: value.event_id, id: commandId() };
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      changed(await undoBuyerProfile(value, undoAttempt.current!.id));
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Buyer profile could not be restored.",
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const profile = value?.profile;
  return (
    <Panel title="Buyer profile">
      <div className={styles.body}>
        {error || late ? (
          <DidntLoad
            what="Buyer profile"
            note={error || "The request is taking longer than expected."}
            onRetry={() => {
              setLoaded(false);
              setError("");
              setRetry((old) => old + 1);
            }}
          />
        ) : null}
        {!loaded && !late ? <p role="status">Loading buyer profile…</p> : null}
        {profile ? (
          <>
            <dl className={styles.details}>
              <div>
                <dt>BHK preference</dt>
                <dd>
                  {BHK.filter(([key]) => profile.bhk_preferences.includes(key))
                    .map(([, label]) => label)
                    .join(", ") || "Not known"}
                </dd>
              </div>
              <div>
                <dt>Budget</dt>
                <dd>{buyerBudget(profile)}</dd>
              </div>
              {(
                Object.keys(BUYER_CHOICES) as (keyof typeof BUYER_CHOICES)[]
              ).map((key) => (
                <div key={key}>
                  <dt>{BUYER_LABELS[key]}</dt>
                  <dd>
                    {BUYER_CHOICES[key].find(
                      ([choice]) => choice === profile[key],
                    )?.[1] || "Not known"}
                  </dd>
                </div>
              ))}
              {(
                [
                  "preferred_location",
                  "current_location",
                  "occupation",
                ] as const
              ).map((key) => (
                <div key={key}>
                  <dt>{BUYER_LABELS[key]}</dt>
                  <dd>{profile[key] || "Not known"}</dd>
                </div>
              ))}
            </dl>
            {Object.values(value.field_sources).includes("form") ? (
              <p className={styles.hint}>
                Includes answers from the lead form.
              </p>
            ) : null}
            {value.can_edit ? (
              <div className={styles.actions}>
                <Button
                  disabled={busy || Boolean(error)}
                  onClick={() => setEditing(value)}
                >
                  Edit buyer profile
                </Button>
                {value.can_undo ? (
                  <Button
                    disabled={busy || Boolean(error)}
                    onClick={() => void undo()}
                  >
                    {busy ? "Restoring…" : "Undo latest profile edit"}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </>
        ) : null}
        {editing ? (
          <BuyerForm
            value={editing}
            onSaved={changed}
            onClose={() => setEditing(null)}
            onReload={() => {
              setEditing(null);
              setLoaded(false);
              setRetry((old) => old + 1);
            }}
          />
        ) : null}
      </div>
    </Panel>
  );
}
