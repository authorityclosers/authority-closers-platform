"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "../ui/kit";
import { Sheet } from "../ui/sheet";
import { DidntLoad, useLoadDeadline } from "../ui/didnt-load";
import { LeadsError, commandId } from "./leads-client";
import {
  BUYER_LABELS,
  buyerFieldValue,
  readBuyerRequirements,
  reviewBuyerRequirements,
  type BuyerProfile,
  type BuyerRequirements,
  type BuyerView,
} from "./buyer-profile-client";
import styles from "./buyer-profile-card.module.css";

export function BuyerCallReview({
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
  const [view, setView] = useState<BuyerRequirements | null>(null);
  const [selected, setSelected] = useState<Record<string, string>>({});
  const [readError, setReadError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const attempt = useRef<{ body: string; id: string } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    readBuyerRequirements(value.lead_id, controller.signal).then(
      (next) => {
        if (controller.signal.aborted) return;
        if (next.revision !== value.revision) {
          setConflict(true);
          setReadError(
            "This lead changed. Reload before reviewing the buyer profile.",
          );
          return;
        }
        setView(next);
        setSelected({});
        setReadError("");
      },
      (error) => {
        if (!controller.signal.aborted)
          setReadError(error instanceof Error ? error.message : "Try again.");
      },
    );
    return () => controller.abort();
  }, [value.lead_id, value.revision, retry]);
  const late = useLoadDeadline(!view && !readError);
  const apply = async () => {
    if (
      locked.current ||
      !view?.can_review ||
      !Object.keys(selected).length ||
      conflict
    )
      return;
    const candidates = Object.fromEntries(
      Object.entries(selected).sort(([a], [b]) => a.localeCompare(b)),
    );
    const body = JSON.stringify(candidates);
    if (attempt.current?.body !== body)
      attempt.current = { body, id: commandId() };
    locked.current = true;
    setBusy(true);
    setSaveError("");
    try {
      onSaved(
        await reviewBuyerRequirements(value, candidates, attempt.current.id),
      );
      onClose();
    } catch (error) {
      setConflict(error instanceof LeadsError && error.status === 409);
      setSaveError(
        error instanceof Error
          ? error.message
          : "The requirements could not be applied. Try again.",
      );
    } finally {
      locked.current = false;
      setBusy(false);
    }
  };
  return (
    <Sheet
      open
      title="Review call requirements"
      description="Check the buyer's words and choose which fields to update. Your other fields stay as saved."
      onClose={() => {
        if (!locked.current) onClose();
      }}
      footer={
        <>
          <Button disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={
              busy ||
              !view?.can_review ||
              !Object.keys(selected).length ||
              conflict
            }
            onClick={() => void apply()}
          >
            {busy ? "Applying…" : "Apply selected"}
          </Button>
        </>
      }
    >
      <div className={styles.form} aria-busy={busy}>
        {readError || late ? (
          <DidntLoad
            what="Call requirements"
            note={readError || "The request is taking longer than expected."}
            onRetry={() => {
              setReadError("");
              setRetry((old) => old + 1);
            }}
          />
        ) : null}
        {!view && !readError && !late ? (
          <p role="status">Loading saved call requirements…</p>
        ) : null}
        {view?.limited ? (
          <p className={styles.hint}>
            Showing requirements from the 100 most recent saved items.
          </p>
        ) : null}
        {view && !view.items.length ? (
          <p>
            No saved call requirements to review yet. You can edit the buyer
            profile directly.
          </p>
        ) : null}
        {view?.items.map((item) => (
          <fieldset
            key={item.object_id}
            className={styles.requirement}
            disabled={busy || conflict || !view.can_review}
          >
            <label>
              <input
                type="checkbox"
                checked={Boolean(selected[item.object_id])}
                onChange={(event) => {
                  const checked = event.target.checked;
                  setSelected((old) => {
                    const next = { ...old };
                    if (checked) next[item.object_id] = item.token;
                    else delete next[item.object_id];
                    return next;
                  });
                }}
              />
              {item.label}
            </label>
            <p className={styles.hint}>
              Saved call · {new Date(item.at).toLocaleString()}
            </p>
            {item.evidence.map((span) => (
              <blockquote className={styles.quote} key={span.segment_id}>
                <p>{span.quote}</p>
                <cite>
                  {Math.floor(span.start_ms / 1000)}–
                  {Math.ceil(span.end_ms / 1000)}s
                </cite>
              </blockquote>
            ))}
            <dl className={styles.details}>
              {(Object.keys(item.values) as (keyof BuyerProfile)[]).map(
                (key) => (
                  <div key={key}>
                    <dt>{BUYER_LABELS[key]}</dt>
                    <dd>
                      Saved: {buyerFieldValue(key, value.profile)}
                      <br />
                      From call:{" "}
                      {buyerFieldValue(key, {
                        ...value.profile,
                        ...item.values,
                      })}
                    </dd>
                  </div>
                ),
              )}
            </dl>
          </fieldset>
        ))}
        {saveError ? <p role="alert">{saveError}</p> : null}
        {conflict ? (
          <Button onClick={onReload}>Close review and reload</Button>
        ) : null}
      </div>
    </Sheet>
  );
}
