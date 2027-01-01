/**
 * Persistent in-memory cache for LightboxShell state across page navigations.
 * Prevents shell flickering, state resets, and duplicate fetches during client transitions.
 */

import type { Allowance } from "../acquisition-client";
import type { CallTone } from "../call-status";
import type { LeadList } from "../leads/lists/lists";

export interface ShellSummaryCounts {
  total: number;
  processing: number;
  completed: number;
  needsAttention: number;
}

export interface ShellWorkspace {
  tenant_id: string;
  name: string;
}

export interface ShellRecentCall {
  id: string;
  name: string;
  date: string;
  /** Label revision, so a rename from the sidebar is never a stale write. */
  revision?: number;
  /** Where the call is now, for the status dot. */
  tone?: CallTone;
  status?: string;
  /** Present when the list can include other people's calls. */
  owner?: { personId: string; name: string };
}

export interface ShellStoreState {
  collapsed: boolean;
  workspaces: ShellWorkspace[];
  selectedTenantId: string | null;
  selectedTenantAccountKey: string | null;
  counts: ShellSummaryCounts | null;
  recentCalls: ShellRecentCall[];
  recentCallsContextKey: string | null;
  recentFetchedAt: number | null;
  /** The account's analysis minutes, for pages that do not pass their own. */
  allowance: Allowance | null;
  allowanceContextKey: string | null;
  profileName: string | null;
  recentsOpen: boolean;
  /** Timestamp (ms) of the last successful workspace/profile fetch, or null. */
  fetchedAt: number | null;
}

let globalState: ShellStoreState = {
  collapsed: false,
  workspaces: [],
  selectedTenantId: null,
  selectedTenantAccountKey: null,
  counts: null,
  recentCalls: [],
  recentCallsContextKey: null,
  recentFetchedAt: null,
  allowance: null,
  allowanceContextKey: null,
  profileName: null,
  recentsOpen: true,
  fetchedAt: null,
};

// Initialize collapsed from localStorage once on client
if (typeof window !== "undefined") {
  try {
    const saved = localStorage.getItem("sx.sidebar.collapsed");
    if (saved !== null) {
      globalState.collapsed = saved === "true";
    }
  } catch {}
}

/** The pre-paint attribute that draws a collapsed sidebar from the first frame. */
export const SIDEBAR_ATTRIBUTE = "data-sx-sidebar";

/**
 * For the root layout, before the page paints: a sidebar the person
 * collapsed is drawn collapsed at once (it used to open, then slide shut
 * after the app started).
 */
export function sidebarInitScript(): string {
  return `(function(){try{if(localStorage.getItem("sx.sidebar.collapsed")==="true")document.documentElement.setAttribute(${JSON.stringify(SIDEBAR_ATTRIBUTE)},"collapsed")}catch(e){}})();`;
}

/**
 * The desktop layout switch `desktop_calm` (BUILD-PLAN S0). `html[data-ui]` is
 * "calm" only on a window at least 900 px wide whose layout resolves to calm,
 * so CSS scoped to `[data-ui="calm"]` can never reach a phone. Resolution:
 * the global kill (seen by the app, remembered in DESKTOP_UI_OFF_COOKIE) →
 * the viewer's testing cookie (`?ui=calm|classic`, `?ui=auto` clears it) →
 * the person's own pick (Layout: Classic / New, kept on their settings and
 * mirrored in PERSON_UI_COOKIE) → the company default, mirrored in
 * WORKSPACE_UI_COOKIE → classic.
 */
export const DESKTOP_UI_ATTRIBUTE = "data-ui";
export const DESKTOP_UI_COOKIE = "sx-ui";
export const PERSON_UI_COOKIE = "sx-ui-me";
export const WORKSPACE_UI_COOKIE = "sx-ui-ws";
export const DESKTOP_UI_OFF_COOKIE = "sx-ui-off";
export const DESKTOP_UI_MEDIA = "(min-width: 900px)";
/** The viewer's and the person's cookies last a year; the workspace mirror a month. */
export const DESKTOP_UI_COOKIE_DAYS = 365;

/** For the root layout, before the page paints: html[data-ui] from the switch. */
export function desktopUiInitScript(): string {
  const names = JSON.stringify({
    attr: DESKTOP_UI_ATTRIBUTE,
    viewer: DESKTOP_UI_COOKIE,
    person: PERSON_UI_COOKIE,
    workspace: WORKSPACE_UI_COOKIE,
    off: DESKTOP_UI_OFF_COOKIE,
    media: DESKTOP_UI_MEDIA,
    age: DESKTOP_UI_COOKIE_DAYS * 86400,
  });
  return `(function(){try{var n=${names},d=document.documentElement,m=/[?&]ui=(calm|classic|auto)(?:&|#|$)/.exec(location.search),t="; Path=/; SameSite=Lax"+(location.protocol==="https:"?"; Secure":"");if(m)document.cookie=n.viewer+"="+(m[1]==="auto"?"; Max-Age=0":m[1]+"; Max-Age="+n.age)+t;var c=document.cookie,r=function(k){var x=new RegExp("(?:^|; )"+k+"=(calm|classic|1)(?:;|$)").exec(c);return x?x[1]:null},o=r(n.viewer),p=r(n.person),w=r(n.workspace),ui=r(n.off)==="1"?"classic":o||p||w||"classic",wide=typeof matchMedia==="function"&&matchMedia(n.media).matches;d.setAttribute(n.attr,ui==="calm"&&wide?"calm":"classic")}catch(e){}})();`;
}

/** Keep the pre-paint attribute in step with the person's choice. */
export function markSidebar(collapsed: boolean) {
  if (collapsed)
    document.documentElement.setAttribute(SIDEBAR_ATTRIBUTE, "collapsed");
  else document.documentElement.removeAttribute(SIDEBAR_ATTRIBUTE);
}

export function getShellState(): ShellStoreState {
  return globalState;
}

export function updateShellState(
  patch: Partial<ShellStoreState>,
): ShellStoreState {
  globalState = { ...globalState, ...patch };
  return globalState;
}

export function recentCallsForContext(
  state: Pick<ShellStoreState, "recentCalls" | "recentCallsContextKey">,
  contextKey: string | null,
): ShellRecentCall[] {
  return contextKey !== null && state.recentCallsContextKey === contextKey
    ? state.recentCalls
    : [];
}

/** Sent when a call is created, renamed away or finishes: Recents refetch. */
export const RECENTS_CHANGED_EVENT = "sales-xray:recents-changed";

/** Pages dispatch this to open the sidebar's account switcher. */
export const OPEN_SWITCHER_EVENT = "sales-xray:open-switcher";

/** Pages dispatch this to open the + sheet (Add a lead, a call or a task), as the phone's
 *  + does: the Leads header's + on a computer (Dipak's handoff, item 41). */
export const OPEN_ADD_EVENT = "sales-xray:open-add";

/** The side Leads shows now (Inbound or Cold), for Add lead's default wherever it
 *  opens from (phone QA, 1 Nov 2026, ph2-21: from the Cold list it said Inbound). */
let viewedSide: "inbound" | "cold" = "inbound";
export const setViewedLeadsSide = (side: "inbound" | "cold") => {
  viewedSide = side;
};
export const viewedLeadsSide = () => viewedSide;

/** The list Leads shows now, when it is not Sales: Add puts the person there,
 *  in that list's own word, wherever it opens from. */
let viewedList: LeadList | null = null;
export const setViewedLeadList = (list: LeadList | null) => {
  viewedList = list;
};
export const viewedLeadList = () => viewedList;
