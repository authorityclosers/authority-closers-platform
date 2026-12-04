"use client";

import { Field } from "../ui/kit";
import {
  BHK,
  BUYER_CHOICES,
  BUYER_LABELS,
  type BuyerProfile,
} from "./buyer-profile-client";
import styles from "./buyer-profile-card.module.css";

export function BuyerProfileFields({
  draft,
  busy,
  set,
}: {
  draft: BuyerProfile;
  busy: boolean;
  set: <K extends keyof BuyerProfile>(key: K, next: BuyerProfile[K]) => void;
}) {
  return (
    <>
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
              aria-label={BUYER_LABELS[key]}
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
      {(["preferred_location", "current_location", "occupation"] as const).map(
        (key) => (
          <Field key={key} label={BUYER_LABELS[key]}>
            <input
              value={draft[key] ?? ""}
              maxLength={200}
              disabled={busy}
              onChange={(event) => set(key, event.target.value || null)}
            />
          </Field>
        ),
      )}
    </>
  );
}
