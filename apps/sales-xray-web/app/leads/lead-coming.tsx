"use client";

/**
 * What a tap on a lead shows while the lead's code is still on its way (a slow
 * connection, or a phone that saves data and loads nothing ahead): the page's
 * own outline at once, with a way back. It leaves the
 * phone's Back history alone: the real page takes that up when it comes.
 */
import { ArrowLeft, X } from "lucide-react";
import { createPortal } from "react-dom";

import styles from "./lead-coming.module.css";
import { LeadOpeningSkeleton } from "./lead-opening-skeleton";

export function LeadComing({
  inline,
  framed = "page",
  leadId,
  onClose,
}: {
  inline?: boolean;
  framed?: "page" | "sheet";
  leadId: string | null;
  onClose: () => void;
}) {
  // Beside a computer's list the pane comes in its own place.
  if (inline || !leadId || typeof document === "undefined") return null;
  const over = framed === "sheet";
  const inside = (
    <>
      <div className={styles.bar}>
        <button
          data-sx-feature="leads_lead_coming_close"
          type="button"
          className={styles.close}
          aria-label={over ? "Close" : "Back"}
          onClick={onClose}
        >
          {over ? (
            <X size={20} aria-hidden="true" />
          ) : (
            <ArrowLeft size={24} aria-hidden="true" />
          )}
        </button>
      </div>
      <div className={styles.body}>
        <LeadOpeningSkeleton />
      </div>
    </>
  );
  return createPortal(
    over ? (
      <div className={styles.scrim}>
        <section className={styles.sheet} aria-label="Lead">
          {inside}
        </section>
      </div>
    ) : (
      <section className={styles.page} aria-label="Lead">
        {inside}
      </section>
    ),
    document.body,
  );
}
