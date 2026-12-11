"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, type ReactNode } from "react";

import { LeadSetup } from "../../desktop/leads/lead-setup";
import { useCalmLeadCounts } from "../../leads/calm/sidebar-counts";
import { useWorkspaceAccess } from "../../workspace-access";
import { can } from "../../organisation/roles";
import { ReviewRailLink } from "../../review/review-badge";
import {
  areaFor,
  calmAreas,
  calmPanel,
  type CalmAreaKey,
  type CalmViewer,
} from "./calm-areas";
import { CalmPanel } from "./calm-panel";
import { CalmRail, type CalmRailProps } from "./calm-rail";
import styles from "./calm-shell.module.css";

export type CalmSidebarProps = Omit<
  CalmRailProps,
  "areas" | "lit" | "onExpand"
> & {
  viewer: CalmViewer;
  /** The address shown (a tapped place's while it loads). */
  pathname: string | null;
  homeHref: string;
  uploadHref: string;
  /** Show or hide the side panel (the shell's "[" toggle). */
  toggle: () => void;
  /** The workspace switch (the panel's head until S1b). */
  head?: ReactNode;
  leadViews?: ReactNode;
  /** Gold reviewers' Review row reads (signed in, loaded). */
  reviewLive: boolean;
  onAddLead?: () => void;
};

function Sidebar({
  search,
  viewer,
  pathname,
  homeHref,
  uploadHref,
  toggle,
  head,
  leadViews,
  reviewLive,
  onAddLead,
  collapsed,
  ...rail
}: CalmSidebarProps & { search: string }) {
  const options = { homeHref, uploadHref };
  const areas = calmAreas(viewer, options);
  const area = areaFor(pathname, search);
  // An area this role has no place in (a seller on a Manage address) lights
  // nothing; the panel keeps Home's shortcuts.
  const lit: CalmAreaKey | null = areas.some((item) => item.key === area)
    ? area
    : null;
  const access = useWorkspaceAccess();
  const tenant = access?.context?.tenantId;
  const person = access?.context?.personId;
  const scope =
    viewer.kind === "organisation" && can(viewer.role, "team.view")
      ? "team"
      : "mine";
  const manages =
    viewer.kind === "organisation" && can(viewer.role, "leads.manage");
  const side = new URLSearchParams(search).get("side");
  const counts = useCalmLeadCounts({
    identity:
      lit === "leads" && viewer.kind === "organisation" && tenant && person
        ? `${tenant}:${person}`
        : null,
    scope,
    side: side === "inbound" || side === "cold" ? side : null,
    canTest: manages,
    canBin: viewer.kind === "organisation" && can(viewer.role, "leads.delete"),
  });
  return (
    <>
      <CalmRail
        {...rail}
        areas={areas}
        lit={lit}
        collapsed={collapsed}
        onExpand={() => {
          if (collapsed) toggle();
        }}
      />
      <CalmPanel
        sections={calmPanel(lit, viewer, options)}
        pathname={pathname}
        search={search}
        collapsed={collapsed}
        head={head}
        extra={
          <ReviewRailLink
            live={reviewLive}
            className={styles.row}
            activeClassName=""
            nameStyle={{}}
          />
        }
        // No Setup guide row until the guide has its own page: "/settings"
        // was a dead click from Leads (owner, 11 Dec: "clicks go waste").
        setupHref={null}
        onAddLead={onAddLead}
        leadCounts={counts}
        leadViews={lit === "leads" ? leadViews : undefined}
        leadFoot={
          lit === "leads" && manages && tenant && person ? (
            <LeadSetup key={tenant + ":" + person} />
          ) : undefined
        }
      />
    </>
  );
}

function LiveSidebar(props: CalmSidebarProps) {
  const search = useSearchParams()?.toString() ?? "";
  return <Sidebar {...props} search={search} />;
}

/**
 * The calm desktop's sidebar: the rail and the lit area's panel, inside the
 * shell's <aside> (BUILD-PLAN S1a). The query is read under Suspense, as
 * useSearchParams asks; until then the path alone decides.
 */
export function CalmSidebar(props: CalmSidebarProps) {
  return (
    <Suspense fallback={<Sidebar {...props} search="" />}>
      <LiveSidebar {...props} />
    </Suspense>
  );
}
