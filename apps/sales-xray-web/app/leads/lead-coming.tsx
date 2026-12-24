"use client";

/**
 * What a tap on a lead shows while the lead's code is still on its way (a slow
 * connection, or a phone that saves data and loads nothing ahead): the page's
 * own outline at once, with a way back, the phone's own Back too. The real
 * page takes over its place in the Back history when it comes (back-close.ts).
 */
import { ArrowLeft, X } from "lucide-react";
import { useEffect, useLayoutEffect } from "react";
import { createPortal } from "react-dom";

import { useDesktopUi } from "../shell/calm/desktop-ui";
import { useBackClose } from "../ui/back-close";
import { Sheet } from "../ui/sheet";
import styles from "./lead-coming.module.css";
import { LeadOpeningSkeleton } from "./lead-opening-skeleton";
import { readLeadAhead } from "./leads-client";

let standing = 0;
/** Is a lead's outline on screen now? Read while the real lead is first drawn,
 *  so it takes the outline's place instead of rising a second time. */
export const leadComingStands = () => standing > 0;

type Props = {
  inline?: boolean;
  framed?: "page" | "sheet";
  leadId: string | null;
  onClose: () => void;
};

export function LeadComing({
  inline,
  framed = "page",
  leadId,
  onClose,
}: Props) {
  // The lead is read while its code comes or its page is drawn, not after.
  const calm = useDesktopUi();
  useEffect(() => {
    if (leadId) readLeadAhead(leadId, calm);
  }, [leadId, calm]);
  // Beside a computer's list the pane comes in its own place.
  if (inline || !leadId || typeof document === "undefined") return null;
  return framed === "sheet" ? (
    <OverHome onClose={onClose} />
  ) : (
    <Page onClose={onClose} />
  );
}

/** Over Home: the lead's own sheet (its size, X, grabber and drag to close). */
function OverHome({ onClose }: Pick<Props, "onClose">) {
  useLayoutEffect(() => {
    standing += 1;
    return () => {
      standing -= 1;
    };
  }, []);
  return (
    <Sheet
      open
      title="Lead"
      hideTitle
      closeButton={false}
      onClose={onClose}
      className={styles.sheet}
    >
      <div className={styles.over}>
        <button
          data-sx-feature="leads_lead_coming_close"
          type="button"
          className={styles.overClose}
          aria-label="Close"
          onClick={onClose}
        >
          <X size={18} aria-hidden="true" />
        </button>
        <div className={styles.overBar} aria-hidden="true" />
        <LeadOpeningSkeleton />
      </div>
    </Sheet>
  );
}

function Page({ onClose }: Pick<Props, "onClose">) {
  useBackClose(true, onClose);
  return createPortal(
    <section className={styles.page} aria-label="Lead">
      <div className={styles.bar}>
        <button
          data-sx-feature="leads_lead_coming_close"
          type="button"
          className={styles.close}
          aria-label="Back"
          onClick={onClose}
        >
          <ArrowLeft size={24} aria-hidden="true" />
        </button>
      </div>
      <div className={styles.body}>
        <LeadOpeningSkeleton />
      </div>
    </section>,
    document.body,
  );
}
