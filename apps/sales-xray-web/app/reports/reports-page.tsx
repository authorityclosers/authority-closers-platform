"use client";

/**
 * Results, /reports: every kind of report in one place (reports-hub.tsx).
 * Named Results so the app has one "Reports", the Reports tab's page
 * (Orchestrator, 14 Nov 2026: the palette listed two).
 */

import { useState } from "react";

import { AcquisitionShell } from "../acquisition-shell";
import { useHomeOutline, useSalesRole } from "../dashboard/dashboard-body";
import { retryHome } from "../dashboard/home-load";
import { useOverdueRead } from "../dashboard/overdue";
import { useCampaignsDoor } from "../campaigns/campaigns-door";
import { useLeakageDoor } from "../leakage/leakage-door";
import { useMapDoor, useMapStood } from "../map/map-door";
import { SignedOutWelcome } from "../shell/signed-out-welcome";
import { PageHeader } from "../ui/kit";
import { useWorkspaceAccess } from "../workspace-access";
import {
  MY_OVERDUE,
  ReportsHub,
  useReportsData,
  type ReportsData,
} from "./reports-hub";
import styles from "./reports.module.css";

const NOTHING_YET: ReportsData = {};

/** The page itself with every figure's place kept: its rows never move when
 *  the numbers arrive. */
export function ReportsSkeleton() {
  // Hydration-stable: a server draws a seller's page, as Home's outline does.
  const manager = useHomeOutline() === "manager";
  const map = useMapStood();
  return (
    <AcquisitionShell
      authenticated={false}
      loading
      active="dashboard"
      pageName="Results"
    >
      <div className={styles.pageHead}>
        <PageHeader title="Results" titleInBar />
      </div>
      <div inert aria-busy="true">
        <ReportsHub
          manager={manager}
          data={NOTHING_YET}
          leakage={manager ? "still" : false}
          map={map}
        />
      </div>
    </AcquisitionShell>
  );
}

function Hub() {
  const manager = useSalesRole() === "manager";
  const data = useReportsData(manager);
  const overdue = useOverdueRead(true, manager ? undefined : MY_OVERDUE);
  const leakage = useLeakageDoor();
  const campaigns = useCampaignsDoor();
  // Known as the page opened, or it waits for the next time: no row jumps in.
  const door = useMapDoor();
  const [map] = useState(door);
  return (
    <ReportsHub
      manager={manager}
      data={{
        ...data,
        overdue: overdue.count,
        ...(overdue.before === null
          ? {}
          : {
              before: { ...data.before, overdue: overdue.before },
              again: () => {
                data.again?.();
                retryHome();
              },
            }),
      }}
      leakage={leakage}
      campaigns={campaigns}
      map={map}
    />
  );
}

export function ReportsRoute() {
  const access = useWorkspaceAccess();
  const authenticated =
    access?.authenticated === true &&
    access.status === "ready" &&
    !!access.context;
  if (!authenticated) {
    const loading =
      !access || access.authenticated === null || access.status === "loading";
    return loading ? (
      <ReportsSkeleton />
    ) : (
      <AcquisitionShell
        authenticated={access?.authenticated === true}
        active="dashboard"
        pageName="Results"
      >
        <SignedOutWelcome
          title="Sign in to see your reports"
          text="Call reports, coaching and your pipeline's numbers, in one place."
        />
      </AcquisitionShell>
    );
  }
  return (
    <AcquisitionShell authenticated active="dashboard" pageName="Results">
      <div className={styles.pageHead}>
        <PageHeader title="Results" titleInBar />
      </div>
      <Hub key={`${access.context?.personId}:${access.context?.tenantId}`} />
    </AcquisitionShell>
  );
}
