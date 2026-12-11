// Ported from Vitals OS (Vitals Technology Pvt Ltd) ui-shell/kit, eb359fae4, for Authority Closers Sales X-Ray under the owner's instruction of 11 Dec 2026.
"use client";

import { Check, LoaderCircle } from "lucide-react";

import { Button } from "../ui/kit";
import { PRIMARY } from "./page-kit";
import styles from "./page-actions.module.css";

export function countChanges<T extends object>(saved: T, current: T) {
  const before = saved as Record<string, unknown>;
  const after = current as Record<string, unknown>;
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
    (key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]),
  ).length;
}

export function SaveBar({
  changes,
  busy = false,
  error,
  blocked,
  onSave,
  onDiscard,
  always = false,
  note,
  saveLabel = "Save changes",
}: {
  changes: number;
  busy?: boolean;
  error?: string;
  blocked?: string;
  onSave: () => void;
  onDiscard?: () => void;
  always?: boolean;
  note?: string;
  saveLabel?: string;
}) {
  if (!changes && !busy && !error && !always) return null;
  return (
    <section
      className={styles.saveBar}
      aria-label="Unsaved changes"
      aria-busy={busy}
    >
      <div className={styles.saveText}>
        <span>
          {busy
            ? "Saving…"
            : changes === 1
              ? "1 unsaved change"
              : changes
                ? `${changes} unsaved changes`
                : (note ?? "Everything is saved")}
        </span>
        {error || blocked ? (
          <span className={styles.message} role={error ? "alert" : "status"}>
            {error ?? blocked}
          </span>
        ) : null}
      </div>
      <div className={styles.actions}>
        {onDiscard && changes ? (
          <Button variant="ghost" disabled={busy} onClick={onDiscard}>
            Discard
          </Button>
        ) : null}
        <Button
          variant="primary"
          disabled={busy || !!blocked || (!changes && !always)}
          onClick={onSave}
          {...PRIMARY}
        >
          {busy ? (
            <LoaderCircle
              size={16}
              className={styles.spinner}
              aria-hidden="true"
            />
          ) : (
            <Check size={16} aria-hidden="true" />
          )}
          {saveLabel}
        </Button>
      </div>
    </section>
  );
}
