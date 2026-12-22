"use client";

import { ShieldCheck } from "lucide-react";
import Link from "next/link";

import styles from "./new-analysis-hero.module.css";

/** The first-call guide's place in the page (guide-overlay.tsx; v1.96 device
 *  polish): over the call's voice on a phone, a right column on a wide screen,
 *  so the guide never floats over the page. Empty, it takes no room. */
export function NewAnalysisHero() {
  return <div className={styles.guideSlot} data-guide-slot="" />;
}

/** Said only when analysis can't run: what is left, and where to get more. */
export function NewAnalysisFooter({
  allowanceLabel,
  moreMinutesHref,
}: {
  allowanceLabel: string | null;
  /** Set when a signed-in seller is out of minutes: where to get more. */
  moreMinutesHref?: string;
}) {
  if (!allowanceLabel) return null;
  return (
    <p className={styles.footer}>
      <ShieldCheck size={16} aria-hidden="true" />
      <span>{allowanceLabel}</span>
      {moreMinutesHref ? (
        <Link
          data-sx-feature="analysis_hero_get_more_minutes"
          className={styles.moreMinutes}
          href={moreMinutesHref}
        >
          Get more minutes
        </Link>
      ) : null}
    </p>
  );
}
