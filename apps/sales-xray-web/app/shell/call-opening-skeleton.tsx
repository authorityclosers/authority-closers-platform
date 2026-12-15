"use client";

import { AcquisitionShell } from "../acquisition-shell";
import { useWorkspaceAccess } from "../workspace-access";
import { ReportGhost } from "./report-ghost";
import styles from "./page-skeleton.module.css";

/**
 * A saved call while its route or session loads. The studio shows the same
 * outline, in the same wrapper, while it opens the call ("opening").
 */
export function CallOpeningSkeletonContent() {
  return (
    <div
      className={`xray-app simple-app ${styles.frame}`}
      data-stage="opening"
      aria-busy="true"
    >
      <div className={`studio-main ${styles.frame}`}>
        {/* The report's own shape, the same one the page keeps while its
            details load, so opening never swaps outlines (UX review, 16 Dec
            2026). */}
        <ReportGhost />
      </div>
    </div>
  );
}

export function CallOpeningSkeleton() {
  const access = useWorkspaceAccess();
  return (
    <AcquisitionShell
      authenticated={access?.authenticated === true}
      loading={!access}
      active="calls"
      pageName="Report"
      mobileFit
    >
      <CallOpeningSkeletonContent />
    </AcquisitionShell>
  );
}
