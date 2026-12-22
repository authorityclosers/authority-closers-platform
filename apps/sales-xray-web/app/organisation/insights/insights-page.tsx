"use client";

import { CALLS_PAGE_NAME } from "../../calls-page-name";
import { Lock } from "lucide-react";
import { useLayoutEffect, useState, useSyncExternalStore } from "react";

import { AcquisitionShell } from "../../acquisition-shell";
import { Empty } from "../../ui/kit";
import { useWorkspaceAccess } from "../../workspace-access";
import { useCanHere } from "../../workspace-role";
import {
  addressQuery,
  filtersFrom,
  queryOf,
  viewFrom,
  type Filters,
  type View,
} from "./insights-data";
import {
  InsightsSkeleton,
  InsightsView,
  type InsightsSeed,
} from "./insights-view";

const INSIGHTS_PLACE = "/organisation/insights";

function searchParamsOf(search: string): Record<string, string> {
  return Object.fromEntries(new URLSearchParams(search));
}

/**
 * What the address asks for, read once the page is shown (while it is drawn
 * the browser can still be on the page before it). Back from a call, the page
 * starts again on what it first opened with, while the address has the filters
 * and the view chosen on it since: those are shown again.
 */
function askedStore() {
  let asked: { search: string | null } | null = null;
  const note = () => {
    // The phone apps' addresses end in a slash.
    const { pathname, search } = window.location;
    const here = pathname.replace(/\/$/, "") === INSIGHTS_PLACE;
    asked ??= { search: here ? search : null };
  };
  return {
    note,
    read: () => asked,
    watch: (changed: () => void) => {
      note();
      changed();
      return () => undefined;
    },
  };
}

function useAsked(openedWith: Filters, openedOn: View) {
  const [store] = useState(askedStore);
  // Before the view under it writes the address from what it opened with.
  useLayoutEffect(() => store.note(), [store]);
  const asked = useSyncExternalStore(store.watch, store.read, store.read);
  const params =
    typeof asked?.search === "string" ? searchParamsOf(asked.search) : null;
  return {
    filters: params ? filtersFrom(params) : openedWith,
    view: params ? viewFrom(params) : openedOn,
    sure: asked !== null,
  };
}

/** The shell around Insights; a workspace switch reads the new organisation. */
export function InsightsPage({
  filters: openedWith,
  view: openedOn,
  initial,
  initialCalls,
}: {
  filters: Filters;
  view: View;
  initial: InsightsSeed;
  initialCalls: InsightsSeed;
}) {
  const { filters, view, sure } = useAsked(openedWith, openedOn);
  const access = useWorkspaceAccess();
  const tenantId = access?.context?.tenantId ?? null;
  // Insights are the team's figures, for those who see the team (roles.ts
  // "team.view"): anyone else reads a calm line, and nothing is read.
  const canHere = useCanHere();
  const seesTeam = canHere("team.view") !== false;
  // The server's reads belong to the workspace selected when the page loaded,
  // and only to the first view of it: after a switch every view reads fresh,
  // keeps the address's period and outcome, and drops person and team (they
  // belong to the other organisation).
  const [first, setFirst] = useState<string | null>(null);
  const [switched, setSwitched] = useState(false);
  if (first === null && tenantId) setFirst(tenantId);
  if (first !== null && tenantId !== null && tenantId !== first && !switched)
    setSwitched(true);
  const seeded =
    !switched &&
    tenantId !== null &&
    (first === null || tenantId === first) &&
    queryOf(filters) === queryOf(openedWith);
  const current = switched
    ? {
        ...filtersFrom(searchParamsOf(window.location.search)),
        person: null,
        team: null,
      }
    : filters;
  return (
    <AcquisitionShell
      authenticated={access?.authenticated === true}
      loading={!access}
      homeHref="/"
      active="insights"
      mobileFit={false}
    >
      {/* No organisation row or hub tabs here: they repeated "Insights" and
          were cut on tablets (sx-redesign judge, 21 Nov 2026); the sidebar
          and the top bar say where you are. */}
      <>
        {!seesTeam ? (
          <Empty
            data-sx-feature="org_insights_back_to_organisation_open"
            icon={Lock}
            title="Only owners and managers can see Insights"
            text={`Your own calls and coaching stay in ${CALLS_PAGE_NAME} and Coaching.`}
            action={{ label: "Back to Results", href: "/reports" }}
          />
        ) : tenantId && (sure || initial) ? (
          <InsightsView
            key={`${tenantId}${addressQuery(filters, view)}`}
            filters={current}
            view={view}
            initial={seeded ? initial : null}
            initialCalls={seeded ? initialCalls : null}
          />
        ) : access?.authenticated === false ? (
          <InsightsView
            key="signed-out"
            filters={filters}
            initial={{ status: 401, body: null }}
          />
        ) : (
          <InsightsSkeleton />
        )}
      </>
    </AcquisitionShell>
  );
}
