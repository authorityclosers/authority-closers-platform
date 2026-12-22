"use client";

/** /outreach (v1.95, owner 22 Nov 2026): "what the owner sent", in the app frame. */

import { AcquisitionShell } from "../acquisition-shell";
import { SignedOutWelcome } from "../shell/signed-out-welcome";
import { PageHeader } from "../ui/kit";
import { useWorkspaceAccess } from "../workspace-access";
import { OutreachGhost, OutreachView } from "./outreach-view";
import styles from "./outreach.module.css";

const TITLE = "Outreach";

/** The page's own shape while it opens, so nothing moves when it arrives. */
export function OutreachSkeleton() {
  return (
    <AcquisitionShell
      authenticated={false}
      loading
      active="leads"
      pageName={TITLE}
    >
      {/* The laptop's top bar names the page; the heading is for phones. */}
      <div className={styles.pageTitle}>
        <PageHeader title={TITLE} titleInBar />
      </div>
      <div className={styles.page}>
        <div className={styles.period}>
          <span className={styles.ghostPeriod} aria-hidden="true" />
        </div>
        <div className={styles.figures} aria-hidden="true">
          {["Reached", "Replied", "No reply", "Past a limit"].map((label) => (
            <span key={label} className={styles.figure}>
              <span className={styles.figureLabel}>{label}</span>
              <strong className={styles.figureValue} data-wait="">
                0
              </strong>
              <small className={styles.figureNote}>&nbsp;</small>
            </span>
          ))}
        </div>
        <div className={styles.picks}>
          <span className={styles.ghostPick} aria-hidden="true" />
        </div>
        <OutreachGhost />
      </div>
    </AcquisitionShell>
  );
}

export function OutreachRoute() {
  const access = useWorkspaceAccess();
  const authenticated =
    access?.authenticated === true &&
    access.status === "ready" &&
    !!access.context;
  if (!authenticated) {
    const loading =
      !access || access.authenticated === null || access.status === "loading";
    return loading ? (
      <OutreachSkeleton />
    ) : (
      <AcquisitionShell
        authenticated={access?.authenticated === true}
        active="leads"
        pageName={TITLE}
      >
        <SignedOutWelcome
          title="Sign in to see outreach"
          text="Every call and message to your leads, and whose it was."
        />
      </AcquisitionShell>
    );
  }
  return (
    <AcquisitionShell authenticated active="leads" pageName={TITLE}>
      {/* The laptop's top bar names the page; the heading is for phones. */}
      <div className={styles.pageTitle}>
        <PageHeader title={TITLE} titleInBar />
      </div>
      <OutreachView
        key={`${access.context?.personId}:${access.context?.tenantId}`}
      />
    </AcquisitionShell>
  );
}
