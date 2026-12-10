"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState, type ReactNode } from "react";

import { readSides } from "../../leads/leads-client";
import { useWorkspaceAccess } from "../../workspace-access";
import { OLDER_CHANGED } from "./older/older-client";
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
  const key =
    lit === "leads" && tenant && person ? `${tenant}:${person}:${scope}` : null;
  const [older, setOlder] = useState<{
    key: string;
    count: number | undefined;
  } | null>(null);
  useEffect(() => {
    if (!key) return;
    let current: AbortController | undefined;
    const read = () => {
      current?.abort();
      const next = new AbortController();
      current = next;
      void readSides(scope, next.signal, true).then(
        (value) => {
          if (!next.signal.aborted) setOlder({ key, count: value.older });
        },
        () => undefined,
      );
    };
    read();
    window.addEventListener(OLDER_CHANGED, read);
    return () => {
      current?.abort();
      window.removeEventListener(OLDER_CHANGED, read);
    };
  }, [key, scope]);
  const manages =
    viewer.kind === "organisation" && can(viewer.role, "leads.manage");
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
        // The Setup guide sits at the panel's foot for those who set the
        // workspace up, everywhere but Home (A, Final round 3).
        setupHref={
          manages && lit !== "home" && lit !== null ? "/settings" : null
        }
        onAddLead={onAddLead}
        older={older?.key === key ? older.count : undefined}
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
