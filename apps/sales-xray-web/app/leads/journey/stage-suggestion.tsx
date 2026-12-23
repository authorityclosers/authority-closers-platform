"use client";

/**
 * A lead's next stage, suggested from what its last call said ("visit the site on
 * Saturday" → Site visit booked). Offered with one tap on the lead and in the
 * after-call picker; a person always confirms, nothing moves by itself.
 */

import { Sparkles } from "lucide-react";
import { useState } from "react";

import { Button } from "../../ui/kit";
import {
  LeadsError,
  moveToStage,
  type LeadDetail,
  type StageSuggestion,
} from "../leads-client";
import { notifyLeadEvidenceChanged } from "../use-phone-evidence-refresh";
import styles from "./stage-suggestion.module.css";

const quote = (why: string) => (why.length > 90 ? `${why.slice(0, 89)}…` : why);

/** On the lead: "From the last call: “…”  [Move to Site visit booked]". */
export function SuggestedStage({
  detail,
  onChanged,
}: {
  detail: LeadDetail;
  onChanged: (next: LeadDetail) => void;
}) {
  const suggestion = detail.stage_suggestion;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The move taken up while it waits on this phone (sync/write-queue.ts).
  const [kept, setKept] = useState<string | null>(null);
  const offer = `${detail.lead.lead_id}:${suggestion?.step}`;
  if (!suggestion || !detail.can_edit || kept === offer) return null;
  return (
    <div className={styles.suggested} data-kind={suggestion.kind}>
      <Sparkles size={15} aria-hidden="true" />
      <span className={styles.text}>
        <small>From the last call</small>
        <span>“{quote(suggestion.why)}”</span>
        {error ? (
          <small className={styles.error} role="alert">
            {error}
          </small>
        ) : null}
      </span>
      {/* Outlined: the Call band is the lead page's one filled action (tester
          report 209, production 1.58, 14 Nov 2026: "two filled primary buttons
          on one screen"). */}
      <Button
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            const to = await moveToStage(detail.lead, suggestion.step);
            if (to.detail) onChanged(to.detail);
            else {
              // Moved, and read again as soon as it answers.
              onChanged({ ...detail, lead: to.lead, stage_suggestion: null });
              notifyLeadEvidenceChanged(to.lead.lead_id);
            }
          } catch (reason) {
            // Kept on this phone, it goes by itself; the waiting changes' own
            // card says so, as after the stage sheet.
            if (reason instanceof LeadsError && reason.kept) setKept(offer);
            else
              setError(
                reason instanceof LeadsError
                  ? reason.message
                  : "Not moved. Try again.",
              );
          } finally {
            setBusy(false);
          }
        }}
      >
        Move to {suggestion.label}
      </Button>
    </div>
  );
}

/** In the after-call picker: the suggestion as one tap that picks the stage. */
export function SuggestionHint({
  suggestion,
  active,
  onUse,
}: {
  suggestion: StageSuggestion;
  active: boolean;
  onUse: () => void;
}) {
  return (
    <button
      type="button"
      className={styles.hint}
      data-kind={suggestion.kind}
      aria-pressed={active}
      onClick={onUse}
    >
      <Sparkles size={14} aria-hidden="true" />
      <span>
        Suggested from the call: <strong>{suggestion.label}</strong>
        <small> “{quote(suggestion.why)}”</small>
      </span>
    </button>
  );
}
