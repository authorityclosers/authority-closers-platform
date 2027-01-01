"use client";

/**
 * Sales Xray CRM at /leads (code name Lead Desk; owner order 16 Oct 2026).
 *
 * A seller's desk copied from NeoDove's telecalling app: Start calling serves
 * one lead at a time, and every call ends on "Was the call connected?".
 *
 * Owner, 22 Oct 2026 ("pathetic", "a design flaw"): one page, one strip of
 * stage tabs. To call is the desk; Open, New, Couldn't reach, Follow up,
 * Interested, Won and Lost come from the organisation's own stages, with
 * real counts, and switch in place (the address follows without a page
 * move). Owners and admins pick whose leads in one small chip. The switches
 * are small chips, an empty list is one line, Start calling sits in a bar
 * above the tab bar on phones, and Team, Lead sources, Lead stages, Import
 * and Test leads live in the ⋯ menu. Adding one lead is the tab bar's +.
 *
 * The desk refreshes itself whenever the app or tab comes back to the front
 * and every minute while it is open. A phone alert opens its lead through
 * /leads#lead=<id> (ids only, after "#"); pull down to refresh.
 */

import { LeadComing } from "./lead-coming";
import { leadSearchCommands } from "./search-commands";
import {
  ArrowDownWideNarrow,
  Building2,
  Ellipsis,
  ListTodo,
  NotebookPen,
  PhoneCall,
  Plus,
  Settings as SettingsIcon,
} from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { AcquisitionShell } from "../acquisition-shell";
import { useDesktopUi } from "../shell/calm/desktop-ui";
import { OlderNotice } from "../shell/calm/older/older-notice";
import { useCommandSource, type CommandSource } from "../ui/command-registry";

import { SignedOutWelcome } from "../shell/signed-out-welcome";
import { useIPhoneApp } from "../in-app-client";
import { hashWords } from "../last-hash";
import { settingsPath } from "../settings/settings-sections";
import { leavingOverlay, OVERLAY_FORWARD_EVENT } from "../ui/back-close";
import { Badge, Button, Empty, PageHeader, SkeletonRow } from "../ui/kit";
import { late } from "../ui/late";
import { ReadyParts } from "../ui/ready-parts";
import { useWorkspaceAccess } from "../workspace-access";
import { requestWorkspace } from "../call-ownership";
import { identityOf, sessionOf } from "../calls-cache";
import { savingData } from "../shell/route-prefetch";
import { afterFirstPaint, markFirstPaint } from "../shell/after-first-paint";
import type { AddWay } from "./capture-dialogs";
import { AlertsCard } from "./alerts-card";
import { PhoneLogCard } from "./phone-log-card";

import { ANDROID_DOWNLOAD_READY } from "./phone-app-flag";
import { ActionSheet } from "./action-sheet";
import { useTabAgain } from "../shell/tab-again";
import { backToOpener } from "./back-to-opener";
import { openerAt, setLeadOpener, type LeadOpener } from "./lead-opener";
import { IN_APP_CALL, InAppCallHint, useInPhoneApp } from "./call-hint";
import { deskWithMoves, useLeadMoves } from "./lead-moves";
import { preloadFirstLeads } from "./list-cache";
import {
  cachedDesk,
  rememberDesk,
  deskFor,
  deskReadFailed,
} from "./desk-cache";
import {
  DeskView,
  DrawnAt,
  toCallNow,
  whyLine,
  type RowActions,
} from "./desk-view";
import { PullMark, usePullToRefresh } from "../shell/pull-refresh";
import { readJourney, type JourneyView } from "./journey/journey-client";
import {
  LEAD_ADDED_EVENT,
  takeHandedLead,
  type HandedLead,
} from "./lead-handoff";
import type { LeadIntent } from "./lead-sheet";
import { publishBadge } from "./leads-badge";
import { forgetPulse, onPulse, QUIET_MINUTES } from "./pulse";
import { useImportAsked } from "./import-asked";
import { ExportLeadsSheet } from "./export-leads";
import { filterOf } from "./manage-bar";
import { LeadsMenu, type LeadsMenuItem } from "./leads-menu";
import { ArrivedPick, LeadsPerDaySheet } from "./arrived-pick";
import { askContacts, CONTACTS_SILENT } from "./contacts-answer";
import { TagPick } from "./tag-pick";
import { useSideSwap } from "./side-swap";
import { useMarkSeen } from "./arrival";
import { notify } from "../notice-center";
import { screenChanged, track } from "../telemetry";

import { NUDGE_PARAM, useNudgeCard } from "./nudge-card";
import { StartWhenAsked } from "./start-when-asked";
import {
  LEADS_PATH,
  LeadsError,
  linkedAfterCall,
  linkedLead,
  linkedPaid,
  readDesk,
  readLeads,
  readTeam,
  searchDesk,
  asksForBlankLead,
  takeBlankLeadAsk,
  sharedLead,
  type Desk,
  type LeadRow,
  type PickedContact,
  type RepView,
  likelyNext,
  moreParams,
  readLeadAhead,
  readNextAhead,
  setAheadScope,
  type ListDue,
  type ListMade,
  type ListMore,
  type ListMoved,
  type ListSince,
  type ListSort,
  type FollowUpWhen,
  type LeadSide,
  type WorkView,
} from "./leads-client";
import { MessageSetup } from "./message-context";
import {
  markPushLink,
  pushLinkDone,
  useChatLink,
  useReportLink,
} from "./push-links";
import { linkWords, onLinkWords } from "./lead-link";
import { forgetUnknown, onPhoneSignal } from "./native-phone";
import { INSIDE_LEADS, insideWait, LeadsSkeleton } from "./leads-skeleton";
import { useServerSeedAllowed } from "../initial-session";
import { sidesFor, type ServerLeads } from "./leads-seed";
import { legacyLeadSettings } from "./legacy-settings";
import { useDesk } from "../ui/desk";
import { DeskKeys, type DeskPlaces } from "../ui/desk-keys";
import { DeskCardWait } from "../ui/desk-card/desk-card";
import { DeskLead } from "./desk-lead";
import { ListView, TEST, type Scope } from "./list-view";

import { FinishRow } from "./finish-row";
import { NewLeadCard, useArrival } from "./new-lead-card";
import { dueWords } from "./task-words";

import { asScope, type ViewSpec } from "./saved-views";
import { KIND_ORDER, kindPicked, StagePicked, stageTabs } from "./stage-tabs";
import { TakingSwitch } from "./taking-switch";
import { can as roleCan } from "../organisation/roles";
import { listScope, OPENING_STAGE, OPENING_WORK } from "./opening";
import {
  CallBand,
  bandQueueCount,
  callNextView,
  FilterButton,
  LeadSearch,
  StageChips,
  StagePicker,
  resolveStep,
  ViewTabs,
  WorkHead,
  WorkSplit,
  emptyWords,
  lastView,
  listTitle,
  pickableStages,
  pipelinesFor,
  rememberView,
  keepsView,
  notLoadedText,
  stagesPipeline,
  viewName,
  tabCount,
  useWide,
} from "./work-views";
import {
  continueWords,
  keepPaused,
  nextInRound,
  readPaused,
  roundDone,
  startFrom,
  triedLately,
  NO_ROUND,
  type PausedRound,
  type RoundBook,
  type RoundNumbers,
} from "./call-round";
import { FloorSides } from "../dashboard/floor-sides";
import { one } from "../ui/one/one";
import { SideSelector } from "../ui/side-selector";
import { stageName, stageTone } from "./journey/stage-look";
import { ViewTools } from "./view-switch";
import { PipelinePicker } from "./pipeline-picker";
import { several, usePipelines } from "./use-pipelines";

/** To call's pipeline, remembered per seller and workspace on this device. */
const toCallKey = (contextKey: string) => `sx:to-call-pipeline:${contextKey}`;

/** The open lead in the address, ?lead=<id>, or none, on the current entry. */
function writeLeadAddress(leadId: string | null) {
  const next = new URLSearchParams(window.location.search);
  if ((next.get("lead") ?? null) === leadId) return;
  if (leadId) next.set("lead", leadId);
  else next.delete("lead");
  const query = next.toString();
  window.history.replaceState(
    window.history.state,
    "",
    `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`,
  );
  // The lead page is its own screen in the app's analytics.
  screenChanged();
}
function storedToCall(contextKey: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(toCallKey(contextKey));
  } catch {
    return null;
  }
}
import {
  ActiveFilters,
  FilterChip,
  FilterSheet,
  SortPick,
  SortViewSheet,
  filterNames,
  filtersOn as countFilters,
  type LeadFilters,
} from "./lead-filters";
import {
  addressIsOurs,
  isLastCompanys,
  listAddressWaits,
  listWords,
  onOverlayEntry,
  pickFollows,
  useListAddress,
  writeListAddress,
} from "./list-address";
import { displayName } from "../display-name";
import type { LeadFace } from "./list-view";
import styles from "./leads.module.css";
import {
  OPEN_ADD_EVENT,
  setViewedLeadList,
  setViewedLeadsSide,
} from "../shell/shell-store";
import { useOpenList } from "./lists/list-memory";
import { ListSwitch } from "./lists/list-switch";
import listStyles from "./lists/list-switch.module.css";
import {
  addWords,
  emptyListWords,
  LIST_VIEWS,
  listHeading,
  many,
  listViewName,
  NO_LISTS,
  noReplyYet,
  salesOnly,
  stageInRow,
  viewsKept,
} from "./lists/lists";
import { usePhoneHead } from "../shell/phone-head";
import { cameFromTheApp } from "../shell/step-back";
import { LEADS_SIDES_WAIT_MS, useSideNumbers } from "./side-numbers";
import type { ListSide } from "./opening-cookie";
import { openingSide, rememberSide, usualSide } from "./side-memory";

/** Where "/" goes: the search in the bar above, which finds leads too. */
const KEYS: DeskPlaces = {
  search: '[data-sx-feature="shell_lightbox_command_open"]',
};

type Manage = "team" | "sources" | "stages" | "numbers";

// The desk reads itself again when the app comes back, and every minute that
// something on it has changed (pulse.ts), or that can't be known; at the latest
// in the fifth quiet minute (QUIET_MINUTES).
const REFRESH_GAP_MS = 15 * 1000;
/** Where no side is known yet, the outline waits this long for the numbers that
 *  decide it; without them both sides show together. */
const SIDE_DECIDES_MS = 8000;
const subscribeHydrated = () => () => undefined;

/** The address of a view on this page: the desk, a stage (in one pipeline, when
 * picked; whose leads and a search, when set), or a settings page. A stage's
 * address is the whole view, so a refresh or a shared link keeps it. */
function viewHref(
  view: string,
  pipeline: string | null = null,
  filters: {
    who?: Scope | null;
    q?: string;
    more?: ListMore;
    seller?: string | null;
    /** The side Leads opens on for this person. */
    usual?: ListSide | null;
  } = {},
): string {
  const path = window.location.pathname || LEADS_PATH;
  if (
    view === "team" ||
    view === "sources" ||
    view === "stages" ||
    view === "numbers"
  )
    return `${path}?tab=${view}`;
  const inPipeline = pipeline
    ? `&pipeline=${encodeURIComponent(pipeline)}`
    : "";
  const who = filters.who ? `&who=${filters.who}` : "";
  const seller =
    filters.who === "team" && filters.seller
      ? `&seller=${encodeURIComponent(filters.seller)}`
      : "";
  const words = filters.q?.trim();
  const q = words ? `&q=${encodeURIComponent(words)}` : "";
  // The pipeline board (Lead OS): every stage at once, with the same filters.
  if (view === BOARD)
    return `${path}?tab=board${inPipeline}${who}${seller}${q}`;
  // My work: the seller's own calls, notes and moves.
  if (view === WORK) return `${path}?tab=work`;
  // Tasks: the seller's promises, overdue, today and upcoming.
  if (view === TASKS) return `${path}?tab=tasks`;
  // Notes has its own route (owner, 25 Oct 2026): the tab leads there.
  if (view === NOTES) return `${LEADS_PATH}/notes`;
  // Inbound Leads and To Call are where Leads opens: left out of the address.
  // Not Inbound for someone whose Leads opens on another side.
  const elsewhere = !!filters.usual && filters.usual !== OPENING_WORK.side;
  const more = moreParams(filters.more)
    .filter(
      ([key, value]) =>
        OPENING_WORK[key] !== value || (key === "side" && elsewhere),
    )
    .map(([key, value]) => `&${key}=${encodeURIComponent(value)}`)
    .join("");
  // The work views' list has no stage of its own (Dipak's handoff, 31 Oct 2026).
  const stage =
    view === OPENING_STAGE ? "" : `&tab=all&stage=${encodeURIComponent(view)}`;
  const rest = `${stage}${inPipeline}${who}${seller}${q}${more}`;
  return rest ? `${path}?${rest.slice(1)}` : path;
}

const DUE = new Set(["late", "today", "week", "none"]);
const SINCE = new Set(["today", "week", "month", "never", "no_reply"]);
const MADE = new Set([
  "today",
  "yesterday",
  "week",
  "month",
  "this_month",
  "last_month",
  "history",
]);
const DAY = /^\d{4}-\d{2}-\d{2}$/;
// A tag's id (migration 0165).
const TAG_ID = /^[0-9a-f-]{36}$/i;
const SORTS = new Set(["next_action", "last_contact", "name", "created"]);
// What a work tab shares with the others; every other filter is the tab's own.
const TAB_WIDE = new Set(["side", "view", "when", "sort", "order"]);
const SIDE_KEYS = new Set(["inbound", "cold", "all"]);
const VIEW_KEYS = new Set(["to_call", "follow_ups", "interested", "all"]);
const WHEN_KEYS = new Set(["today", "overdue", "upcoming"]);
const PERMITS = new Set(["not_asked", "asked", "yes", "no", "stop"]);
const CALL_PERMITS = new Set([...PERMITS, "yes_not_called"]);

/** The list's sort and filters from the address (a saved view, a shared link). */
/** "Interested, 1 Oct – 31 Oct": nothing unless both days are said. */
function movedFrom(params: {
  get: (key: string) => string | null;
}): Pick<ListMore, "moved" | "moved_from" | "moved_to"> {
  const [moved, from, to] = ["moved", "moved_from", "moved_to"].map((key) =>
    params.get(key),
  );
  return moved &&
    /^(interested|meetings|held|won)$/.test(moved) &&
    DAY.test(from ?? "") &&
    DAY.test(to ?? "")
    ? { moved: moved as ListMoved, moved_from: from, moved_to: to }
    : { moved: null };
}

function moreFrom(params: { get: (key: string) => string | null }): ListMore {
  const pick = (key: string, allowed: Set<string>) => {
    const value = params.get(key);
    return value && allowed.has(value) ? value : null;
  };
  const source = params.get("source");
  const sort = pick("sort", SORTS) as ListSort | null;
  const order = params.get("order");
  const step = params.get("step");
  // An address with a stage and no work view is All Leads (the menu's own link,
  // Home's "without a salesperson"). Said here, it goes into the address with
  // the next filter: it fell back to To Call then (23 Dec 2026).
  const stage = params.get("stage");
  return {
    ...Object.fromEntries(
      [
        "interest",
        "catalogue",
        "campaign",
        "ad_set",
        "ad",
        "form",
        "page",
        "import_batch",
      ].map((key) => [key, params.get(key)?.slice(0, 200) || null]),
    ),
    side: pick("side", SIDE_KEYS) as ListMore["side"],
    view:
      (pick("view", VIEW_KEYS) as WorkView | null) ??
      (stage && stage !== OPENING_STAGE ? "all" : null),
    step: step && /^[a-z0-9_]{1,40}$/.test(step) ? step : null,
    when: pick("when", WHEN_KEYS) as FollowUpWhen | null,
    source: source && /^[a-z_]{1,16}$/.test(source) ? source : null,
    due: pick("due", DUE) as ListDue | null,
    contact: pick("contact", SINCE) as ListSince | null,
    created: pick("created", MADE) as ListMade | null,
    since: DAY.test(params.get("since") ?? "") ? params.get("since") : null,
    until: DAY.test(params.get("until") ?? "") ? params.get("until") : null,
    ...movedFrom(params),
    call_permit: pick("call_permit", CALL_PERMITS) as ListMore["call_permit"],
    whatsapp_permit: pick(
      "whatsapp_permit",
      PERMITS,
    ) as ListMore["whatsapp_permit"],
    test: params.get("test") === "none" ? "none" : null,
    sort,
    order: sort && (order === "asc" || order === "desc") ? order : null,
    tag: TAG_ID.test(params.get("tag") ?? "") ? params.get("tag") : null,
  };
}

export { LeadsSkeleton };

/** The pipeline board's view key (Lead OS, 24 Oct 2026). */
const BOARD = "board";
/** My work's view key (owner, 24 Oct 2026: "she has to see notes and work she has
 * done recently"). */
const WORK = "work";
/** Tasks' view key (owner, 24 Oct 2026; work-memory engine). */
const TASKS = "tasks";
/** Notes' tab: it opens /leads/notes, Notes' own place (owner, 25 Oct 2026). */
const NOTES = "notes";
/** What an address opens inside Leads that is no list of leads. */
const OTHER_VIEWS: ReadonlySet<string> = new Set([
  BOARD,
  WORK,
  TASKS,
  NOTES,
  "team",
  "sources",
  "stages",
  "numbers",
]);
/** An address a nudge opened: To Call, whatever list the person had last. */
const asksNudge = (address: string) =>
  new URLSearchParams(address).has(NUDGE_PARAM);
// Tools opened from a tap do not belong in the first list's bundle.
const LeadActions = late(() =>
  import("./lead-actions").then((module) => module.LeadActions),
);
const PhoneSetupBar = late(() =>
  import("./phone-setup").then((m) => m.PhoneSetupBar),
);
const UnknownCallsCard = late(() =>
  import("./unknown-calls-card").then((m) => m.UnknownCallsCard),
);
const RecordedCallsCard = late(() =>
  import("./recorded-calls").then((m) => m.RecordedCallsCard),
);
const PhoneAppBanner = late(() =>
  import("./phone-app").then((m) => m.PhoneAppBanner),
);
const PhoneAppDialog = late(() =>
  import("./phone-app").then((m) => m.PhoneAppDialog),
);
const MyWork = late(
  () => import("./my-work").then((m) => m.MyWork),
  insideWait("work"),
);
const TasksView = late(
  () => import("./tasks-view").then((m) => m.TasksView),
  insideWait("tasks"),
);
const ShareOut = late(() => import("./assign-sheet").then((m) => m.ShareOut));
const DeskChats = late(() =>
  import("../chats/desk-chats").then((m) => m.DeskChats),
);
const PipelineBoard = late(
  () => import("./pipeline/board").then((module) => module.PipelineBoard),
  insideWait("board"),
);
const PipelineDashboard = late(
  () =>
    import("./pipeline/dashboard").then((module) => module.PipelineDashboard),
  insideWait("numbers"),
);

// Route splitting (launch readiness, 23 Oct 2026: /leads was 467 KB of
// script before its first paint on a mid-range phone): the lead page and the
// Team, Stages and Sources views load after the list.
const loadLeadSheet = () => import("./lead-sheet");
const LeadSheet = late(
  () => loadLeadSheet().then((module) => module.LeadSheet),
  LeadComing,
  // A tap on a row shows the lead's outline in that frame, the lead right after
  // it. Beside a computer's list there is no outline to show.
  ({ inline }) => !inline,
);
const TeamView = late(
  () => import("./team-view").then((module) => module.TeamView),
  ViewLoading,
);
// Every way to Lead stages shows the one stage editor (owner, 31 Oct 2026).
const OrganisationStages = late(
  () =>
    import("../organisation/setup/stages").then(
      (module) => module.OrganisationStages,
    ),
  ViewLoading,
);
const SourcesView = late(
  () => import("./sources-view").then((module) => module.SourcesView),
  ViewLoading,
);

// The Add leads menu and its dialogs (type one in, contacts, import) open on a
// tap; the shell loads its own Add lead the same way (3030e47d).
const loadCapture = () => import("./capture-dialogs");
const AddLeadsMenu = late(() =>
  loadCapture().then((module) => module.AddLeadsMenu),
);
const AddLeadDialog = late(() =>
  loadCapture().then((module) => module.AddLeadDialog),
);
const ContactsDialog = late(() =>
  loadCapture().then((module) => module.ContactsDialog),
);
const ImportDialog = late(() =>
  loadCapture().then((module) => module.ImportDialog),
);

/** What most taps on the list open: the lead, its row's actions, Add leads. */
const TAPPED = [LeadSheet, LeadActions, AddLeadsMenu];

/** A view still loading: its rows' outline, where they will be. */
function ViewLoading() {
  return (
    <div className={styles.leadRowsSkeleton} aria-busy="true">
      {[0, 1, 2, 3].map((key) => (
        <SkeletonRow key={key} avatar={40} lines={2} />
      ))}
    </div>
  );
}

export function LeadsRoute({
  initial = null,
}: { initial?: ServerLeads | null } = {}) {
  const access = useWorkspaceAccess();
  const calm = useDesktopUi();
  const params = useSearchParams();
  const router = useRouter();
  const requested = params.get("tab");
  const requestedStage = params.get("stage");
  const requestedPipeline = params.get("pipeline");
  const addressKey = params.toString();
  useListAddress(addressKey);
  const legacySettings = legacyLeadSettings(addressKey);
  useEffect(() => {
    if (legacySettings) router.replace(legacySettings);
  }, [legacySettings, router]);
  // A lead handed over by the Chrome extension opens Add lead, filled in. It
  // travels after "#", so the lead's details never reach a server or its logs.
  // Read once per link (lead-link.ts), then wiped from the address at once, so
  // it never sits in the address bar or the browser's history.
  const hash = useSyncExternalStore(onLinkWords, linkWords, () => "");
  const shared = sharedLead(hashWords(hash));
  const linked = linkedLead(hash);
  const [linkDone, setLinkDone] = useState<string | null>(null);
  // A push's links (push-links.ts): #lead=…&report=<call> opens that call's
  // report itself, the lead waiting until that is checked; #lead=…&after_call=
  // <call> opens the lead with that call's after-call sheet on top.
  const replaceWith = useCallback(
    (href: string) => router.replace(href),
    [router],
  );
  const reportPending = useReportLink(hash, replaceWith);
  const chatLink = useChatLink(hash, replaceWith);
  const afterCallLink = linkedAfterCall(hash);
  // A lead's own link, /leads?lead=<id> (Liquid Glass, 22 Oct 2026): its sheet
  // opens on arrival and a refresh keeps it; closing it takes the id away.
  // #lead= stays the same for phone alerts and older links.
  const addressLead = linkedLead(`lead=${params.get("lead") ?? ""}`);
  const [addressLeadDone, setAddressLeadDone] = useState<string | null>(null);
  // "Add your first lead" (Home, the set-up, the sample report) comes as
  // #add=lead alone: the empty form opens. Read from the address itself, since
  // a move inside the app raises no hashchange.
  const [blankAsked, setBlankAsked] = useState(false);
  useEffect(() => {
    if (asksForBlankLead(window.location.hash) || takeBlankLeadAsk())
      queueMicrotask(() => setBlankAsked(true));
    if (/(^|[#&])(add=lead|lead=)/.test(window.location.hash))
      window.history.replaceState(
        window.history.state,
        "",
        window.location.pathname + window.location.search,
      );
  }, [hash]);
  const authenticated =
    access?.authenticated === true &&
    access.status === "ready" &&
    !!access.context;
  const contextKey = `${access?.context?.personId}:${access?.context?.tenantId}`;

  // What this identity's To call showed last (desk-cache.ts): a return to
  // Leads paints it at once and reads again quietly. Not under test, where
  // every case starts from nothing.
  const identity = identityOf(access?.context);
  const serverAllowed = useServerSeedAllowed(initial?.identity ?? null);
  const serverSeed =
    !calm && serverAllowed && initial?.identity === sessionOf(access?.context)
      ? initial
      : null;
  const [serverConsumed, setServerConsumed] = useState(!!serverSeed);
  const hydrated = useSyncExternalStore(
    subscribeHydrated,
    () => true,
    () => false,
  );
  const drawnAt = hydrated ? null : (initial?.desk.generated_at ?? null);
  const [seed] = useState(() =>
    !hydrated || process.env.NODE_ENV === "test"
      ? null
      : cachedDesk(identity, storedToCall(contextKey), calm),
  );
  const [deskState, setDeskState] = useState<{
    identity: string | null;
    desk: Desk | null;
  }>({
    identity: serverSeed || seed ? identity : null,
    desk: serverSeed?.desk ?? seed,
  });
  const deskKey = deskState.identity;
  // To call without the leads the person has just worked (lead-moves.ts).
  const moves = useLeadMoves();
  const desk = useMemo(() => {
    const read = deskFor(deskState, identity);
    return read && deskWithMoves(read, moves);
  }, [deskState, identity, moves]);
  if (authenticated && serverSeed && !serverConsumed && deskKey !== identity) {
    setDeskState({ identity, desk: serverSeed.desk });
    setServerConsumed(true);
  }
  if (
    authenticated &&
    hydrated &&
    deskKey !== identity &&
    process.env.NODE_ENV !== "test"
  ) {
    const known = cachedDesk(identity, storedToCall(contextKey), calm);
    if (known) {
      setDeskState({ identity, desk: known });
    }
  }
  const [error, setError] = useState<LeadsError | null>(null);
  const [version, setVersion] = useState(0);
  const [openLead, setOpenLead] = useState<string | null>(null);
  // A lead handed over from another page that its Back returns to (R2).
  const [returnTo, setReturnTo] = useState<string | null>(null);
  // ...and that page, lit in the tab bar and named on the lead's Back until
  // the Back has stepped there (Redmi QA batch 6, 13 Nov 2026).
  const [opener, setOpener] = useState<LeadOpener | null>(null);
  useEffect(() => setLeadOpener(opener), [opener]);
  useEffect(() => () => setLeadOpener(null), []);
  // What the open lead opens for, and what a button on another page showed.
  const [opened, setOpened] = useState<{
    intent: LeadIntent | null;
    shown: HandedLead | null;
  }>({ intent: null, shown: null });
  const intent = opened.intent;
  const setIntent = useCallback(
    (next: LeadIntent | null, shown: HandedLead | null = null) =>
      setOpened({ intent: next, shown }),
    [],
  );
  // Opened from My work: the history line to show.
  const [focusAt, setFocusAt] = useState<string | null>(null);
  const [holding, setHolding] = useState<LeadRow | null>(null);
  // A swipe right asks once before it calls: a sloppy sideways scroll must
  // never ring a lead (Redmi audit #13, 22 Oct 2026).
  const [dialling, setDialling] = useState<LeadRow | null>(null);
  const inApp = useInPhoneApp();
  const waiters = useRef<(() => void)[]>([]);
  const readAhead = useRef(false);
  const lastRead = useRef(0);
  // The mark this page's leads answer to (pulse.ts), and the quiet minutes since.
  const known = useRef<{ mark: string; quiet: number } | null>(null);
  const [minute, setMinute] = useState(0);
  // Start calling asked from outside the list (the command palette, a nudge):
  // Call Next's round starts once the list is there (StartWhenAsked), so a
  // lead opens one way, the lead page (orchestrator, 9 Nov 2026).
  const [startAsked, setStartAsked] = useState(0);
  const [startServed, setStartServed] = useState(0);
  const [adding, setAdding] = useState(false);
  // Settings → Lead sources → Import opens here (/leads?import=file).
  const [importing, setImporting] = useState(
    () => params.get("import") === "file" || params.get("import") === "google",
  );
  // Lead sources → Import from Google Sheet opens here (/leads?import=google).
  const [googleImport, setGoogleImport] = useState(
    () => params.get("import") === "google",
  );
  // Rows pasted into quick add, for the import to read (owner P0, 23 Oct 2026).
  const [pastedRows, setPastedRows] = useState<string | null>(null);
  const [menu, setMenu] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  // Leads per day (owners and managers); leaving Leads ends the visit New
  // marks count from.
  const [perDay, setPerDay] = useState(false);
  useMarkSeen();
  // Share out leads (owners and managers, Lead OS's distribute).
  const [sharing, setSharing] = useState(false);
  // The current tab's first lead: Start calling opens it.
  const [topLead, setTopLead] = useState<string | null>(null);
  // Who a computer's list stands at while no lead is open; undefined: not read yet.
  const [standing, setStanding] = useState<LeadRow | null | undefined>();
  // The listed leads' names and stage words, in order: the band names the
  // lead it opens (Leads part 04).
  const [faces, setFaces] = useState<Readonly<Record<string, LeadFace>>>({});
  const wide = useWide();
  // A computer too small for the split (900 to 1099 px): its Filter and Sort
  // stand in the page's head, never a second time in the phone's row.
  const desktop = useDesk();
  // Where the list draws its List | Table switch: beside Filter on a computer;
  // on a phone, in the list's own row beside its sort (Leads part 03).
  // On a phone List | Table lives in the Filter sheet (Direct tabs head, owner,
  // live bench, 15 Dec 2026); the list draws it there while the sheet is open.
  const [sheetLayoutSlot, setSheetLayoutSlot] = useState<HTMLElement | null>(
    null,
  );
  const [headBarSlot, setHeadBarSlot] = useState<HTMLElement | null>(null);
  // The table's "Syncing…" stands on the head's lower edge and takes no room:
  // the sort is up there too, so the list has no row of its own for it.
  const [headSyncSlot, setHeadSyncSlot] = useState<HTMLElement | null>(null);
  const [headLayoutSlot, setHeadLayoutSlot] = useState<HTMLElement | null>(
    null,
  );
  // And its "Syncing…": at the pinned head's lower edge, taking no room.
  // Call Next's queue (Dipak's handoff, items 16-17 and 80): the leads served
  // this round, in the list's order. A lead opened any other way is one-off.
  const [queue, setQueue] = useState<ReadonlySet<string> | null>(null);
  const order = useRef<readonly string[]>([]);
  // The round's controls (competitor teardown 2): Skip sends a lead to the
  // end, leads just tried are passed over on Continue, a closed round pauses,
  // and its end says what it did.
  // Kept as state, never refs: the round's handlers pass these on, and a ref
  // passed on during render is a lint error (react-hooks/refs).
  const [book, setBook] = useState<RoundBook>(NO_ROUND);
  // A link that comes while a lead is open takes that lead's place, as a lead
  // handed over does.
  const [linkSeen, setLinkSeen] = useState(hash);
  if (linkSeen !== hash) {
    setLinkSeen(hash);
    if (linked && openLead) {
      setOpenLead(null);
      setIntent(null);
      setFocusAt(null);
      setReturnTo(null);
      setOpener(null);
    }
  }
  const [tried, setTried] = useState<readonly string[]>([]);
  // A settings page opened from the menu is a step of its own: Leads goes back.
  const pushedSettings = useRef(false);
  // The view picked here, until the address catches up (the router follows
  // history.replaceState; without one, as in a static preview, this holds it).
  const [picked, setPicked] = useState<{
    view: string;
    at: string;
    pipeline?: string | null;
  } | null>(null);
  useEffect(() => {
    // A tool temporarily selects a view before Next updates the address.
    // Back must discard that override instead of applying it to the old URL.
    // Not a Back that only closes the sheet it was picked in: the address is
    // about to say it.
    const restoreAddress = () => {
      if (!listAddressWaits()) setPicked(null);
      setSettingsOpen(false);
      pushedSettings.current = false;
    };
    window.addEventListener("popstate", restoreAddress);
    return () => window.removeEventListener("popstate", restoreAddress);
  }, []);

  // Whose leads and the search start from the address (a saved view, a link).
  const [scopeChoice, setScopeChoice] = useState<Scope | null>(() =>
    asScope(params.get("who")),
  );
  // One seller's leads on All leads (owner, 25 Oct 2026): the seller chips,
  // with the team's sellers and, when the server counts them, their leads.
  const [sellerOwner, setSellerOwner] = useState<string | null>(() =>
    params.get("seller"),
  );
  const [team, setTeam] = useState<readonly RepView[] | null>(null);
  const [ownerCounts, setOwnerCounts] = useState<Record<string, number> | null>(
    null,
  );
  // Leads → Filter: a fresh sheet each opening.
  // Sort & view, the phone's own sheet beside Filters (owner, 16 Dec 2026).
  const [sorting, setSorting] = useState(false);
  const [filtering, setFiltering] = useState<{
    round: number;
    open: boolean;
  } | null>(null);
  const [search, setSearch] = useState(() => params.get("q") ?? "");
  // Sort and the other filters, over the whole list (owner, 24 Oct 2026).
  const [opening] = useState<ListMore>(() => {
    const asked = moreFrom(params);
    const view = serverSeed?.kept?.view;
    // The server drew this person's last view (opening-cookie.ts).
    return view && view !== "to_call" && !asked.view
      ? { ...asked, view }
      : asked;
  });
  const [more, setMore] = useState(opening);
  // The list the address opened with (a Home tile, a link): shown, never kept
  // as the last view. Their own pick from here on is theirs (null).
  const [openedWith, setOpenedWith] = useState<ListMore | null>(() =>
    params.toString() ? moreFrom(params) : null,
  );
  // The side that list named. A tab or a filter picked in it is a pick of
  // their own; the side is not, until they pick one.
  const [linkSide, setLinkSide] = useState(openedWith?.side ?? null);
  const [query, setQuery] = useState(() => (params.get("q") ?? "").trim());
  // Counts answer a question (who, search, pipeline); a refresh asks it again
  // and the last answer stays on the tabs meanwhile (Redmi, 22 Oct 2026: the
  // counts vanished while the ⋯ sheet was open).
  const [counts, setCounts] = useState<{
    key: string;
    question: string;
    value: Record<string, number>;
  } | null>(null);
  const [journey, setJourney] = useState<{
    key: string;
    view: JourneyView;
  } | null>(null);
  // The account menu's "Phone app" row lands here (only while the download
  // is on); the Leads header no longer carries it (owner, 18 Oct).
  const iPhone = useIPhoneApp();
  const [apps, setApps] = useState<boolean>(
    () => ANDROID_DOWNLOAD_READY && params.get("app") === "1",
  );
  const [sharedDone, setSharedDone] = useState(false);
  // A work call's number the seller chose to save as a lead (from the phone).
  const [unknownLead, setUnknownLead] = useState<string | null>(null);
  const [contacts, setContacts] = useState(false);
  const [picks, setPicks] = useState<PickedContact[]>([]);
  // Each opening mounts a fresh dialog, so nothing is reset in an effect.
  const [rounds, setRounds] = useState({
    adding: 0,
    importing: 0,
    menu: 0,
    contacts: 0,
    apps: 0,
  });
  const begin = (
    which: keyof typeof rounds,
    show: (value: boolean) => void,
  ) => {
    setRounds((current) => ({ ...current, [which]: current[which] + 1 }));
    show(true);
  };
  // Import asked for while Leads is already open (the + sheet's Import leads
  // on Leads, owner 16 Nov 2026: it changed the address and opened nothing).
  useImportAsked(params, (ask) => {
    setPastedRows(null);
    setGoogleImport(ask === "google");
    begin("importing", setImporting);
  });

  const refresh = useCallback(() => setVersion((value) => value + 1), []);
  // A lead added from the + sheet, or Home's "Call <name>", opens here
  // (owner, 22 Oct); a call tapped on Calls opens at its line (27 Oct).
  useEffect(() => {
    const show = (handed: HandedLead | null) => {
      if (!handed) return;
      setHolding(null);
      // Home's Finish row opens the lead on its after-call question (teardown 3).
      setIntent(handed.call ? "call" : handed.log ? "log" : null, handed);
      // A call handed over from Home starts a round: Save & Next Lead goes on
      // through this list (Dipak's handoff, items 16-17). Home's Start cold
      // calling starts one at its card, which dials only on Call (ph2-33).
      // One whose Back returns to its page (a chat's Call) is that call alone.
      if ((handed.call && !handed.back) || handed.round)
        setQueue(new Set([handed.leadId]));
      if (handed.round) {
        setBook({ ...NO_ROUND, on: true });
      }
      setFocusAt(handed.at ?? null);
      setOpenLead(handed.leadId);
      setReturnTo(handed.back ? handed.leadId : null);
      setOpener(handed.back ? openerAt(handed.from) : null);
      refresh();
    };
    show(takeHandedLead());
    const onAdded = () => show(takeHandedLead());
    window.addEventListener(LEAD_ADDED_EVENT, onAdded);
    return () => window.removeEventListener(LEAD_ADDED_EVENT, onAdded);
  }, [refresh, setIntent]);
  // The open lead is in the address (orchestrator, 1 Nov 2026): ?lead=<id> on
  // the lead's own Back entry, so Back closes it, and Forward or a reload opens
  // it again with its note draft (the robot: Add a note lost on Back). Written
  // once that entry is there; the split view (#21) can read the same state.
  useEffect(() => {
    if (!openLead) return;
    // Only on the lead's own entry, never the page's: Back must land clean.
    // The sheet's code may still be loading, so its entry can come late.
    let timer = 0;
    let tries = 0;
    const write = () => {
      if (onOverlayEntry()) writeLeadAddress(openLead);
      else if (++tries < 30) timer = window.setTimeout(write, 100);
    };
    timer = window.setTimeout(write, 0);
    return () => window.clearTimeout(timer);
  }, [openLead]);
  useEffect(() => {
    const claim = (event: Event) => {
      const id = new URLSearchParams(window.location.search).get("lead") ?? "";
      const leadId = linkedLead(`lead=${id}`)?.leadId;
      if (!leadId) return;
      event.preventDefault();
      setOpenLead(leadId);
    };
    window.addEventListener(OVERLAY_FORWARD_EVENT, claim);
    return () => window.removeEventListener(OVERLAY_FORWARD_EVENT, claim);
  }, []);
  const closeShared = () => setSharedDone(true);
  // Pull to refresh waits for the desk to come back before the spinner goes.
  const reload = useCallback(
    () =>
      new Promise<void>((resolve) => {
        waiters.current.push(resolve);
        refresh();
      }),
    [refresh],
  );
  const { area, spinner } = usePullToRefresh(reload);

  // Search waits until typing stops.
  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);

  // Several pipelines: To call and Start calling work one at a time, or all
  // (orchestrator, 23 Oct 2026: cold partner outreach apart from enquiries). The
  // choice is used before the pipelines are read, so the desk doesn't load twice.
  // Read after the first rows are drawn, unless the address names one.
  const allPipes = usePipelines(authenticated, { wait: !requestedPipeline });
  const pipes = useMemo(() => salesOnly(allPipes), [allPipes]);
  // Sellers never see pipelines: theirs are all of them, on the main stages
  // (orchestrator, 3 Nov 2026, bug 129). Owners, admins and managers pick one,
  // inside Filter.
  const roleHere = access?.workspaces?.find(
    (item) => item.tenant_id === access.context?.tenantId,
  )?.role;
  const managesLeads = roleCan(roleHere, "leads.manage");
  const pipesShown = pipelinesFor(roleHere, pipes);
  // Several pipelines: their names, for the table's Pipeline column.
  const pipelineNames = useMemo(
    () =>
      several(pipesShown)
        ? new Map(pipesShown.pipelines.map((item) => [item.key, item.name]))
        : null,
    [pipesShown],
  );
  const [pipelineChoice, setPipelineChoice] = useState(() => ({
    at: contextKey,
    value: storedToCall(contextKey),
  }));
  if (pipelineChoice.at !== contextKey)
    setPipelineChoice({ at: contextKey, value: storedToCall(contextKey) });
  const toCallPipeline =
    !managesLeads || !pipelineChoice.value || pipelineChoice.at !== contextKey
      ? null
      : pipes === null ||
          (several(pipes) &&
            pipes.pipelines.some((item) => item.key === pipelineChoice.value))
        ? pipelineChoice.value
        : null;
  const chooseToCall = useCallback(
    (next: string | null) => {
      setPipelineChoice({ at: contextKey, value: next });
      try {
        if (next) window.localStorage.setItem(toCallKey(contextKey), next);
        else window.localStorage.removeItem(toCallKey(contextKey));
      } catch {
        // Storage blocked: the choice lasts for this visit.
      }
    },
    [contextKey],
  );

  // Whose leads are read ahead, on every tab of Leads: said before a lead the
  // page opens with asks for its own.
  useLayoutEffect(() => setAheadScope(identity), [identity]);
  useEffect(() => {
    if (!authenticated) return;
    const controller = new AbortController();
    const settle = () => {
      lastRead.current = Date.now();
      waiters.current.splice(0).forEach((resolve) => resolve());
    };
    (calm
      ? readDesk(controller.signal, toCallPipeline, true)
      : readDesk(controller.signal, toCallPipeline)
    )
      .then((next) => {
        if (controller.signal.aborted) return;
        setDeskState({ identity, desk: next });
        rememberDesk(identity, toCallPipeline, next, calm);
        // Once a visit: the next few leads' details and Start calling's
        // first lead, so they open on them (leads-client.ts readAhead).
        if (requested !== "all" && !readAhead.current && !savingData()) {
          readAhead.current = true;
          // After the first rows are drawn: never ahead of the list's read.
          afterFirstPaint(() => {
            likelyNext(next).forEach((id) => readLeadAhead(id, calm));
            if (!calm) readNextAhead(toCallPipeline);
          });
        }
        setError(null);
        // The app's badge counts the whole day, never one pipeline's: the
        // server's own count, the Inbound To Call list's rows (#9 option A).
        if (!calm && !toCallPipeline)
          publishBadge(
            next.badge ?? {
              overdue: next.counts.overdue ?? 0,
              to_call: toCallNow(next),
            },
          );
        settle();
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        // The remembered pipeline is gone: back to all of them.
        if (
          toCallPipeline &&
          reason instanceof LeadsError &&
          reason.status === 422
        ) {
          chooseToCall(null);
          return;
        }
        setError(
          reason instanceof LeadsError
            ? reason
            : new LeadsError("Your leads didn't load. Try again.", 0),
        );
        forgetPulse();
        setDeskState((previous) => deskReadFailed(previous, identity));
        settle();
      });
    return () => controller.abort();
  }, [
    authenticated,
    contextKey,
    identity,
    version,
    toCallPipeline,
    chooseToCall,
    requested,
    calm,
  ]);

  // Back in the app or the tab, an alert while open, or a minute with news: read again.
  useEffect(() => {
    if (!authenticated) return;
    const again = (force = false) => {
      if (document.visibilityState !== "visible") return;
      if (!force && Date.now() - lastRead.current < REFRESH_GAP_MS) return;
      refresh();
    };
    const onVisible = () => again();
    // Back online: at once (Redmi QA, 10 Nov 2026: after the network came
    // back, Leads stayed on its error until Try again).
    const onOnline = () => again(true);
    const stopPulse = onPulse((pulse) => {
      if (document.visibilityState !== "visible") return;
      const before = known.current;
      if (
        pulse &&
        before?.mark === pulse.mark &&
        ++before.quiet < QUIET_MINUTES
      ) {
        // The leads are as they were; only "5 min ago" moves on.
        setMinute((value) => value + 1);
        return;
      }
      known.current = pulse && { mark: pulse.mark, quiet: 0 };
      refresh();
    });
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    window.addEventListener("online", onOnline);
    const stop = onPhoneSignal((event) => {
      if (event === "resume" || event === "alert" || event === "calls")
        again(event !== "resume");
    });
    return () => {
      stopPulse();
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
      window.removeEventListener("online", onOnline);
      stop();
    };
  }, [authenticated, refresh]);

  const current = deskKey === identity;
  // A new lead while the page is open: one card with Call, WhatsApp and Later.
  const arrival = useArrival(
    current && desk ? desk.queue : null,
    current && desk ? desk.me.person_id : null,
  );
  // A new enquiry joins To Call at once, its row pulsing once, and in a
  // running round it is the next card (competitor teardown 12 and 4): the
  // pill tells; the list and the round act on it.
  const [fresh, setFresh] = useState<ReadonlySet<string> | null>(null);
  const [pulsed, setPulsed] = useState("");
  const arrived = arrival.leads.map((row) => row.lead_id).join(" ");
  // Each arrival once: the list reads again and its rows pulse (state
  // adjusted while rendering, never set inside an effect).
  if (arrived && arrived !== pulsed) {
    const ids = arrived.split(" ");
    setPulsed(arrived);
    setFresh(new Set(ids));
    setVersion((value) => value + 1);
    // Only a round running now takes them first; one started later keeps
    // the list's order, so a lead already called is never offered again.
    if (queue)
      setBook((now) => ({
        ...now,
        ahead: [...ids.filter((id) => !now.ahead.includes(id)), ...now.ahead],
      }));
  }
  // The round over: nothing waits ahead of the list.
  if (!queue && book.ahead.length) setBook((now) => ({ ...now, ahead: [] }));
  useEffect(() => {
    if (!arrived) return;
    const timer = window.setTimeout(() => setFresh(null), 4000);
    return () => window.clearTimeout(timer);
  }, [arrived]);
  // A round Home started takes today's numbers once the desk has them, so
  // its end can say what it did.
  if (book.on && !book.from && desk)
    setBook((now) => ({
      ...now,
      from: {
        calls: desk.numbers.calls,
        connected: desk.numbers.connected,
        talk_seconds: desk.numbers.talk_seconds,
      },
    }));
  const [choosing, setChoosing] = useState<PausedRound | null>(null);
  const [roundEnd, setRoundEnd] = useState<{
    start: RoundNumbers | null;
    leads: number;
  } | null>(null);
  const can = current && desk ? desk.me.can_manage : false;
  // Whoever sees the team (Viewers too) picks whose leads; a seller's are always
  // their own. Changing leads stays with `can`.
  const sees = current && desk ? listScope(desk.me) === "team" : false;
  const scope: Scope = sees ? (scopeChoice ?? "team") : "mine";
  const filters = {
    who: sees ? scopeChoice : null,
    q: query,
    more,
    seller: sellerOwner,
  };

  // From the address: the desk, a stage, or one of the settings pages.
  const stageKeys = new Set<string>([
    OPENING_STAGE,
    "open",
    ...KIND_ORDER,
    ...(can ? [TEST] : []),
  ]);
  const fromAddress: string =
    requested === "stages" ||
    requested === "numbers" ||
    requested === BOARD ||
    requested === WORK ||
    requested === TASKS ||
    (can && (requested === "team" || requested === "sources"))
      ? requested
      : requestedStage && stageKeys.has(requestedStage)
        ? // All leads' old address is the All Leads view now.
          requestedStage === "open"
          ? OPENING_STAGE
          : requestedStage
        : // Leads opens on the first stage; an old Now link lands there too
          // (owner and Dipak, 30 Oct 2026: no Now, no More).
          OPENING_STAGE;
  const view = picked && picked.at === addressKey ? picked.view : fromAddress;
  const manage: Manage | null =
    view === "team" ||
    view === "sources" ||
    view === "stages" ||
    view === "numbers"
      ? view
      : null;
  const board = view === BOARD;
  const work = view === WORK;
  const tasks = view === TASKS;
  const stageView = !manage && view !== "desk" && !board && !work && !tasks;
  // Several pipelines: a stage view shows one pipeline's leads, or all of them.
  const fromAddressPipeline =
    several(pipesShown) &&
    pipesShown.pipelines.some((item) => item.key === requestedPipeline)
      ? requestedPipeline
      : null;
  // The list on screen: Sales, or one of the company's others (lists/).
  const openList = useOpenList({
    person: contextKey,
    address: addressKey,
    picked: picked && picked.at === addressKey ? picked.pipeline : undefined,
  });
  const list = (stageView || board) && view !== TEST ? openList.list : null;
  const pipeline: string | null = list
    ? list.key
    : (stageView || board) && several(pipesShown) && view !== TEST
      ? picked && picked.at === addressKey && picked.pipeline !== undefined
        ? picked.pipeline
        : fromAddressPipeline
      : null;
  // Tabs and filters change the address in place, so Back never steps
  // through them; a view with its own Back is a step of its own.
  const go = (next: string) => {
    if (next === NOTES) {
      router.push(viewHref(NOTES));
      return;
    }
    const href = viewHref(next, pipeline, filters);
    setPicked({ view: next, at: addressKey, pipeline });
    if (
      next === "team" ||
      next === "sources" ||
      next === "stages" ||
      next === "numbers" ||
      next === TEST
    ) {
      pushedSettings.current = true;
      window.history.pushState(null, "", href);
    } else writeListAddress(href);
  };
  // Back from a view inside Leads: to the list it was opened from, to the page
  // that linked to it (Home's Tasks), or to the list when nothing is behind.
  const leaveView = () => {
    if (!pushedSettings.current && cameFromTheApp()) {
      window.history.back();
      return;
    }
    setPicked({ view: OPENING_STAGE, at: addressKey });
    if (pushedSettings.current) {
      pushedSettings.current = false;
      window.history.back();
    } else writeListAddress(viewHref(OPENING_STAGE));
  };
  // A view inside Leads (Tasks, My work, Analytics) has one head, the top bar:
  // Back and its name, and on a phone the settings too.
  const inside = manage
    ? INSIDE_LEADS[manage]
    : tasks
      ? INSIDE_LEADS.tasks
      : board
        ? INSIDE_LEADS.board
        : work
          ? INSIDE_LEADS.work
          : view === TEST
            ? "Test leads"
            : null;
  const settingsButton = useMemo(
    () => (
      <button
        type="button"
        className={styles.toolButton}
        aria-label="Leads settings"
        aria-haspopup="dialog"
        onClick={() => setSettingsOpen(true)}
      >
        <SettingsIcon size={20} aria-hidden="true" />
      </button>
    ),
    [],
  );
  usePhoneHead(
    !inside
      ? null
      : wide
        ? { title: inside, up: LEADS_PATH, from: "Leads" }
        : {
            title: inside,
            onBack: leaveView,
            tools: manage ? undefined : settingsButton,
          },
  );
  // Start the first stage page beside the desk, using the confirmed directory
  // role only to choose the request. The API still enforces its normal access.
  const role = access?.workspaces?.find(
    (item) => item.tenant_id === access.context?.tenantId,
  )?.role;
  // Whoever sees the team (roles.ts "team.view"), Viewers too.
  const warmTeam = roleCan(role, "team.view");
  const warmScope = warmTeam ? (scopeChoice ?? "team") : "mine";
  // Inbound Leads or Cold Leads (Dipak's handoff, items 05-06 and 44-45): both
  // sides' numbers say whether someone has both lead types. The selector shows
  // only then; someone with Cold Leads only works Cold.
  const sidesScope = warmTeam ? "team" : "mine";
  const sidesKey = JSON.stringify(
    calm ? [identity, sidesScope, "fresh"] : [identity, sidesScope],
  );
  // The side this person's Leads opens on (side-memory.ts): read once per
  // person and company, decided once where nothing is kept, changed by their
  // own pick alone. `kept` false: shown this time only.
  const [usual, setUsual] = useState<{
    person: string | null;
    side: ListSide | null;
    kept: boolean;
  }>(() => ({
    person: null,
    side: serverSeed?.kept?.side ?? null,
    kept: false,
  }));
  if (authenticated && hydrated && usual.person !== contextKey) {
    // A link's side is shown (more.side) and never becomes the usual one.
    const side = usualSide(contextKey) ?? serverSeed?.kept?.side ?? null;
    setUsual({ person: contextKey, side, kept: !!side });
  }
  // Kept on this device: the page draws at once. Otherwise it waits a short
  // while for them (no selector arriving late, no Cold-only seller shown
  // Inbound first), never the 3 s it used to; later ones fill in when they
  // come (owner, 12 Dec 2026: a cold open drew its rows only once /sides
  // answered).
  const { numbers, settled: sidesSettled } = useSideNumbers({
    ready: !!authenticated && !!role,
    scope: sidesScope,
    keyed: sidesKey,
    version,
    fresh: calm,
    wait: more.side || usual.side ? LEADS_SIDES_WAIT_MS : SIDE_DECIDES_MS,
    // With the server's desk and list: the rows come with the page.
    seed: sidesFor(serverSeed, sessionOf(access?.context), sidesScope),
  });
  if (usual.person === contextKey && !usual.side) {
    const decided = numbers && openingSide(numbers, sidesScope);
    if (decided) setUsual({ person: contextKey, side: decided, kept: true });
    // The numbers can't be read: both sides, and nothing is kept. Behind a
    // link's own side they may still come.
    else if (!numbers && sidesSettled && role && !more.side)
      setUsual({ person: contextKey, side: "all", kept: false });
  }
  useEffect(() => {
    if (usual.person === contextKey && usual.side && usual.kept)
      rememberSide(contextKey, usual.side);
  }, [usual, contextKey]);
  // The desk says them too, when the numbers are late or did not come.
  openList.know(
    numbers
      ? (numbers.lists ?? NO_LISTS)
      : current && desk
        ? (desk.lists ?? NO_LISTS)
        : null,
  );
  const coldOnly =
    !!numbers && numbers.inbound.leads === 0 && numbers.cold.imported > 0;
  const bothSides =
    !!numbers && numbers.inbound.leads > 0 && numbers.cold.imported > 0;
  // No lead yet (or no role yet) decides nothing: Inbound, as before.
  const asked = more.side ?? usual.side;
  // The server's own page waits for this device to say what it keeps.
  const sideKnown = !!asked || (hydrated && (!!numbers || sidesSettled));
  // ?side=all lists both at once (Home's team numbers); what needs one side,
  // the paused round and Add lead, takes the usual one then.
  // Inbound and Cold are Sales' own; another list has every lead in one.
  const everySide = !!list || asked === "all";
  const side: LeadSide = list
    ? "inbound"
    : asked && asked !== "all"
      ? asked
      : coldOnly
        ? "cold"
        : "inbound";
  // The other side is one tap away wherever it holds a lead.
  const pickSide =
    !list &&
    (bothSides ||
      everySide ||
      !!more.side ||
      (!!numbers &&
        (side === "cold" ? numbers.inbound.leads : numbers.cold.imported) > 0));
  const listSide = everySide ? ("all" as const) : side;
  // Inbound | Cold swaps the cards with a flourish, layout untouched.
  useSideSwap(
    list ? list.key : sideKnown ? listSide : null,
    openList.lists.map((item) => item.key ?? listSide),
  );
  // Add lead opens on the side shown here, from the + sheet too (ph2-21).
  useEffect(() => {
    setViewedLeadsSide(side);
    return () => setViewedLeadsSide("inbound");
  }, [side]);
  // ...and into the list shown here, in its own word: "Add creator".
  const [listKey, listName, listPurpose, listWord] = [
    list?.key,
    list?.name,
    list?.purpose,
    list?.word,
  ];
  useEffect(() => {
    if (!listKey || !listName || !listPurpose || !listWord) return;
    setViewedLeadList({
      key: listKey,
      name: listName,
      purpose: listPurpose,
      word: listWord,
    });
    return () => setViewedLeadList(null);
  }, [listKey, listName, listPurpose, listWord]);
  // A work view, not a stage (items 56-62); an old stage address is All Leads.
  const workView: WorkView = more.view ?? "to_call";
  // Every view shows the newest arrival first, Cold too, and the server orders
  // it (owner, 12 Dec 2026: no sort needed there). No sort is asked for unless
  // one was picked, as an old link may carry.
  const listMore: ListMore | null =
    view === TEST
      ? null
      : {
          ...more,
          side: listSide,
          view: workView,
          ...(calm && view !== TEST ? { fresh: "1" as const } : {}),
        };
  const warmMore = JSON.stringify(listMore);
  const waitingForPipeline =
    (!!requestedPipeline && !pipes && !list) || openList.waits;
  const deskReady = current && !!desk;
  // The day's desk (not a list) or an error on screen: the frame's own reads
  // may go (the list says so itself once its rows are drawn).
  const deskShown = deskReady && !stageView;
  useEffect(() => {
    if (deskShown || error) markFirstPaint();
  }, [deskShown, error]);
  useEffect(() => {
    if (
      deskReady ||
      !authenticated ||
      !stageView ||
      !role ||
      waitingForPipeline
    )
      return;
    preloadFirstLeads(identity, {
      scope: view === TEST ? "team" : warmScope,
      owner:
        view !== TEST && warmScope === "team"
          ? (sellerOwner ?? undefined)
          : undefined,
      stage: view === TEST || view === OPENING_STAGE ? null : view,
      search: query,
      test: view === TEST,
      pipeline,
      more: JSON.parse(warmMore) as ListMore | null,
    }); // The mounted list owns errors and retry.
  }, [
    deskReady,
    authenticated,
    stageView,
    role,
    waitingForPipeline,
    identity,
    warmScope,
    sellerOwner,
    view,
    query,
    pipeline,
    warmMore,
  ]);
  const countsQuestion = JSON.stringify([
    contextKey,
    scope,
    query,
    pipeline,
    more,
  ]);
  const countsKey = JSON.stringify([
    contextKey,
    scope,
    query,
    pipeline,
    more,
    version,
  ]);

  // The tabs carry the stages of the pipeline shown; across several, the six kinds.
  const journeyFor = stagesPipeline(pipeline);
  const journeyKey = `${contextKey}:${journeyFor}`;
  // A link may name a stage this organisation doesn't have (Home's Open Leads in
  // a list without one): the stage that means the same, else all stages with a
  // word; never the raw key (phone personas, 1 Nov 2026).
  const stepShown =
    more.step && journey?.key === journeyKey
      ? resolveStep(journey.view.stages, more.step)
      : (more.step ?? null);
  const shownMore =
    listMore && stepShown !== (listMore.step ?? null)
      ? { ...listMore, step: stepShown }
      : listMore;
  // Read after the first rows are drawn, unless the address names a stage
  // (the list's question depends on its kind then).
  const stepAsked = !!more.step;
  useEffect(() => {
    if (!authenticated || !journeyFor) return;
    let live = true;
    const read = () => {
      readJourney(journeyFor)
        .then((next) => {
          if (live) setJourney({ key: journeyKey, view: next });
        })
        .catch(() => undefined);
    };
    let cancel: () => void = () => undefined;
    if (stepAsked) read();
    else cancel = afterFirstPaint(read);
    return () => {
      live = false;
      cancel();
    };
  }, [authenticated, journeyFor, journeyKey, stepAsked]);

  // The desk needs the stage counts too: one list read gives every stage's.
  const freshCounts = counts?.key === countsKey;
  const haveCounts = counts?.question === countsQuestion;
  useEffect(() => {
    if (!authenticated || !current || stageView || freshCounts || manage)
      return;
    const controller = new AbortController();
    readLeads(
      {
        scope,
        stage: "open",
        search: query,
        ...(calm ? { more: { fresh: "1" as const } } : {}),
      },
      controller.signal,
    )
      .then((page) => {
        if (page.stage_counts)
          setCounts({
            key: countsKey,
            question: countsQuestion,
            value: page.stage_counts,
          });
      })
      .catch(() => {
        if (!controller.signal.aborted) forgetPulse();
      });
    return () => controller.abort();
  }, [
    authenticated,
    current,
    stageView,
    freshCounts,
    manage,
    scope,
    query,
    countsKey,
    countsQuestion,
    calm,
  ]);
  // The Pipeline stage picker's numbers: each stage's leads for the list's other
  // filters, whichever stage is picked (owner, 31 Oct 2026).
  const [stepCounts, setStepCounts] = useState<{
    key: string;
    value: Record<string, number>;
  } | null>(null);
  const stepCountsKey = JSON.stringify([
    contextKey,
    scope,
    query,
    pipeline,
    { ...more, step: null },
    version,
  ]);
  const onStepCounts = useCallback(
    (value: Record<string, number>) =>
      setStepCounts({ key: stepCountsKey, value }),
    [stepCountsKey],
  );
  // The side's To Call at the stage picked: what All Leads' band calls, and
  // counts (Codex's review on release PR #622).
  const toCallAsk = useMemo(
    () => ({
      scope,
      owner: scope === "team" ? (sellerOwner ?? undefined) : undefined,
      search: query,
      pipeline,
      more: {
        ...more,
        side: listSide,
        view: "to_call" as const,
        ...(calm ? { fresh: "1" as const } : {}),
        when: null,
        step: stepShown,
      },
    }),
    [scope, sellerOwner, query, pipeline, more, listSide, stepShown, calm],
  );
  const [toCallAtStage, setToCallAtStage] = useState<{
    ask: typeof toCallAsk;
    total: number;
  } | null>(null);
  useEffect(() => {
    if (workView !== "all" || !stepShown) return;
    const controller = new AbortController();
    readLeads(toCallAsk, controller.signal)
      .then((page) => setToCallAtStage({ ask: toCallAsk, total: page.total }))
      .catch(() => {
        if (!controller.signal.aborted) forgetPulse();
      });
    return () => controller.abort();
  }, [toCallAsk, workView, stepShown, version]);
  // The work views' counts for the same filters ("To Call 7"), from a side's
  // first page; Inbound To Call is the badge's number (competitor teardown #9).
  const [viewCounts, setViewCounts] = useState<{
    key: string;
    value: Partial<Record<WorkView, number>>;
  } | null>(null);
  // The follow-up filter counts too; inside Follow-ups it is the tab's own split
  // (robot J181, 2 Nov 2026).
  // The order changes no count, so a new sort keeps the tabs' counts while
  // the list reads again (Redmi QA F1, 10 Nov 2026: sorting by name emptied
  // To Call, Follow-ups and All Leads until the list came back).
  const viewCountsKey = JSON.stringify([
    contextKey,
    scope,
    query,
    pipeline,
    {
      ...more,
      view: null,
      sort: null,
      order: null,
      when: workView === "follow_ups" ? null : more.when,
    },
  ]);
  const onViewCounts = useCallback(
    (value: Partial<Record<WorkView, number>>) =>
      setViewCounts({ key: viewCountsKey, value }),
    [viewCountsKey],
  );
  // A bare /leads opens the last work view (type, view, stage and filters),
  // remembered per person and workspace on this device (owner, 31 Oct 2026).
  // So does an address that only opens a lead or the import: that list is what
  // shows behind it (23 Dec 2026). A nudge calls To Call's leads. Opened on
  // Tasks or the board, the list waits for its own turn.
  const elsewhere = OTHER_VIEWS.has(requested ?? "");
  const saysList = !elsewhere && listWords(addressKey) !== "";
  const nudged = params.has(NUDGE_PARAM);
  // Another company's (""): the switch opened Leads anew, on its address.
  const [restoredFor, setRestoredFor] = useState<string | null>(() =>
    isLastCompanys(addressKey) ? "" : null,
  );
  useEffect(() => addressIsOurs(), []);
  const [movedTo, setMovedTo] = useState<string | null>(null);
  // Each list opens on its own last view.
  const viewKey = viewsKept(contextKey, list?.key);
  if (
    authenticated &&
    hydrated &&
    !elsewhere &&
    !openList.waits &&
    restoredFor !== contextKey
  ) {
    setRestoredFor(contextKey);
    // Another company, switched in place: its own last view, and nothing of
    // the last company's (its filters, seller, search or address).
    const moved = restoredFor !== null;
    // Filters picked on the board meanwhile are newer than the last view.
    const picks =
      moreParams(more).length > 0 && !(more === opening && !!serverSeed?.kept);
    const last =
      !moved && (saysList || nudged || picks) ? null : lastView(viewKey);
    if (last || moved) setMore(moreFrom(new URLSearchParams(last ?? "")));
    if (moved) {
      setScopeChoice(null);
      setSellerOwner(null);
      setSearch("");
      setQuery("");
      setPicked(null);
      setOpenedWith(null);
      setLinkSide(null);
      setMovedTo(contextKey);
    }
  }
  const restoredNow = restoredFor === contextKey;
  // Still on a link's side, which is not where their own Leads opens.
  const onLinkSide =
    !!linkSide && more.side === linkSide && linkSide !== usual.side;
  // A link to another list while Leads is open (the side menu's Follow-ups
  // today, Never called, All leads) and Back bring that list's own filters
  // (23 Dec 2026: the menu lit the entry and the list stayed as it was). What
  // the page wrote itself it already holds. Leads alone, after a list that a
  // link had opened, is the person's own last view again; what they picked
  // since stays. A lead opened over the list, and a view that is no list
  // (Tasks, the board), leave it as it is.
  const [readAddress, setReadAddress] = useState(addressKey);
  // A sheet closed onto an entry that has yet to say what was picked in it.
  const oldAddress = readAddress !== addressKey && pickFollows(addressKey);
  if (readAddress !== addressKey && !oldAddress) {
    setReadAddress(addressKey);
    setPicked(null);
    const held = viewHref(OPENING_STAGE, null, {
      who: scopeChoice,
      seller: sellerOwner,
      q: query,
      more,
      usual: usual.side,
    });
    // What is on screen is a link's (or a nudge's), not a pick of their own.
    const linked =
      onLinkSide ||
      (openedWith !== null && asksNudge(readAddress)) ||
      (held !== viewHref(OPENING_STAGE) && !keepsView(more, openedWith));
    const wanted = saysList
      ? {
          who: asScope(params.get("who")),
          seller: params.get("seller"),
          q: (params.get("q") ?? "").trim(),
          more: moreFrom(params),
        }
      : !addressKey && linked
        ? {
            who: null,
            seller: null,
            q: "",
            more: moreFrom(new URLSearchParams(lastView(viewKey) ?? "")),
          }
        : null;
    if (
      wanted &&
      viewHref(OPENING_STAGE, null, { ...wanted, usual: usual.side }) !== held
    ) {
      setScopeChoice(wanted.who);
      setSellerOwner(wanted.seller);
      setSearch(wanted.q);
      setQuery(wanted.q);
      setMore(wanted.more);
      setOpenedWith(addressKey ? wanted.more : null);
      setLinkSide((addressKey && wanted.more.side) || null);
    }
  }
  // Opened by a nudge, or by a link that names no filter: nothing has been
  // picked yet, so the person's own last view stays kept.
  const ownView =
    restoredNow &&
    stageView &&
    view === OPENING_STAGE &&
    !nudged &&
    !oldAddress &&
    keepsView(more, openedWith) &&
    !(openedWith && !moreParams(more).length);
  // The side they picked is where Leads opens from now on.
  if (
    ownView &&
    !list &&
    more.side &&
    !onLinkSide &&
    usual.person === contextKey &&
    (usual.side !== more.side || !usual.kept)
  )
    setUsual({ person: contextKey, side: more.side, kept: true });
  // A link's list is on screen, not their own: the Leads tab opens theirs
  // again (kept-tabs.tsx).
  const visiting =
    onLinkSide || (!!openedWith && (saysList || nudged) && !ownView);
  // Each work tab keeps its own filters (round-2 board 3, 20 Nov 2026: Open
  // Leads picked on To call followed you to Follow-ups and All leads, and the
  // tab's count no longer matched its list).
  const tabFilters = useRef<Partial<Record<WorkView, Partial<ListMore>>>>({});
  const movedSeen = useRef<string | null>(null);
  useEffect(() => {
    if (movedTo === movedSeen.current || movedTo !== contextKey) return;
    // Once: the address of the last company's list goes.
    movedSeen.current = movedTo;
    tabFilters.current = {};
    if (saysList)
      writeListAddress(
        viewHref(OPENING_STAGE, null, { more, usual: usual.side }),
      );
  }, [movedTo, contextKey, saysList, more, usual.side]);
  useEffect(() => {
    if (!ownView) return;
    const says = rememberView(
      viewKey,
      onLinkSide ? { ...more, side: null } : more,
    );
    if (usual.person === contextKey && usual.side && usual.kept)
      rememberSide(contextKey, usual.side);
    // The view's own address too, so a refresh or Back keeps it.
    if (says && !addressKey)
      writeListAddress(
        viewHref(OPENING_STAGE, listKey ?? null, {
          who: sees ? scopeChoice : null,
          seller: sellerOwner,
          q: query,
          more,
          usual: usual.side,
        }),
      );
  }, [
    ownView,
    onLinkSide,
    more,
    addressKey,
    viewKey,
    listKey,
    contextKey,
    usual,
    sees,
    scopeChoice,
    sellerOwner,
    query,
  ]);
  // The Leads tab on a lead's page shows the list (Redmi QA N1, 10 Nov 2026:
  // the tab took ?lead= off the address and the lead stayed open over it).
  // Above the page's early returns, so its hooks keep their order; it closes
  // what closeLead closes, with no step back (the tab stays on Leads).
  useTabAgain("leads", () => {
    if (!openLead) return;
    setReturnTo(null);
    setOpener(null);
    setBook(NO_ROUND);
    setOpenLead(null);
    setIntent(null);
    setFocusAt(null);
    setQueue(null);
  });
  // A table on a computer takes the whole width; a lead opens beside it.
  const [tableMode, setTableMode] = useState(false);
  const onCounts = useCallback(
    (value: Record<string, number>) =>
      setCounts({ key: countsKey, question: countsQuestion, value }),
    [countsKey, countsQuestion],
  );

  // The settled search goes into the address in place, like the tabs; never
  // over a lead's own link while that lead is open.
  const addressQuery = (params.get("q") ?? "").trim();
  const leadInAddress = !!addressLead && addressLeadDone !== addressLead.leadId;
  useEffect(() => {
    if (!stageView || query === addressQuery || leadInAddress || oldAddress)
      return;
    writeListAddress(
      viewHref(view, pipeline, {
        who: sees ? scopeChoice : null,
        seller: sellerOwner,
        q: query,
        more,
        usual: usual.side,
      }),
    );
  }, [
    stageView,
    query,
    usual.side,
    addressQuery,
    leadInAddress,
    oldAddress,
    view,
    pipeline,
    sees,
    scopeChoice,
    sellerOwner,
    more,
  ]);

  // The command bar (Ctrl K, the header's search) while Leads is open: Start
  // calling, Add lead, and each lead found to open or to call. A call asks
  // first, as a swipe does; nothing dials from the bar.
  const canStart = current && !!desk && desk.counts.open > 0 && !list;
  const pickWork = (next: ListMore) => {
    const nextMore = { ...more, ...next };
    setMore(nextMore);
    setOpenedWith(null);
    if (next.side) setLinkSide(null);
    setPicked({ view: OPENING_STAGE, at: addressKey, pipeline });
    writeListAddress(
      viewHref(OPENING_STAGE, pipeline, {
        ...filters,
        more: nextMore,
        // A side picked here is the usual one from now on.
        usual: next.side ?? usual.side,
      }),
    );
  };
  // Another list: on its own last view, with the words searched for kept. It
  // is remembered; one opened by a link is not.
  const pickList = (next: string | null) => {
    const nextMore = moreFrom(
      new URLSearchParams(lastView(viewsKept(contextKey, next)) ?? ""),
    );
    tabFilters.current = {};
    openList.keep(next);
    setMore(nextMore);
    setOpenedWith(null);
    setPicked({ view: OPENING_STAGE, at: addressKey, pipeline: next });
    writeListAddress(
      viewHref(OPENING_STAGE, next, {
        ...filters,
        more: nextMore,
        usual: usual.side,
      }),
    );
  };
  // Search's Show all: the words over All Leads (phone QA, 1 Nov 2026, ph2-27).
  const searchAll = useRef<(words: string) => void>(() => undefined);
  useEffect(() => {
    searchAll.current = (words) => {
      setSearch(words);
      setQuery(words);
      pickWork({ view: "all", when: null, step: null });
    };
  });
  const commands = useMemo<CommandSource | null>(() => {
    if (!authenticated) return null;
    const openLead = (
      leadId: string,
      next: LeadIntent | null = null,
      at: string | null = null,
    ) => {
      setHolding(null);
      setIntent(next);
      setFocusAt(at);
      setOpenLead(leadId);
    };
    const round = (which: "adding") =>
      setRounds((value) => ({ ...value, [which]: value[which] + 1 }));
    return {
      commands: [
        ...(canStart
          ? [
              {
                id: "leads:start-calling",
                group: "Actions",
                label: "Start calling",
                hint: "To Call's leads, one at a time",
                icon: <PhoneCall size={16} aria-hidden="true" />,
                run: () => setStartAsked((asked) => asked + 1),
              },
            ]
          : []),
        {
          id: "leads:add-lead",
          group: "Actions",
          label: addWords(listWord ? { word: listWord } : null),
          icon: <Plus size={16} aria-hidden="true" />,
          run: () => {
            round("adding");
            setAdding(true);
          },
        },
      ],
      // Leads, then what was written on them and their open tasks (v0.89).
      search: async (text, signal) => {
        if (text.trim().length < 2) return [];
        const found = await (calm
          ? searchDesk(text, signal, true)
          : searchDesk(text, signal));
        const written = found.notes.slice(0, 4).map((item) => ({
          id: `leads:note:${item.event_id}`,
          group: "Notes",
          label: displayName(item.lead_name),
          hint: item.event.note ?? "",
          icon: <NotebookPen size={16} aria-hidden="true" />,
          run: () => openLead(item.lead_id, null, item.event.at),
        }));
        const promised = found.tasks.slice(0, 4).map((task) => ({
          id: `leads:task:${task.task_id}`,
          group: "Tasks",
          label: task.title,
          hint: dueWords(task),
          icon: <ListTodo size={16} aria-hidden="true" />,
          run: () => openLead(task.lead_id),
        }));
        // One row per lead, Call beside it, then Show all (ph2-27, 1 Nov 2026).
        const leads = leadSearchCommands(found.leads, text, {
          open: (leadId) => openLead(leadId),
          call: (row) => setDialling(row),
          showAll: (words) => searchAll.current(words),
        });
        return [...leads, ...written, ...promised];
      },
    };
  }, [
    authenticated,
    calm,
    canStart,
    listWord,
    setAdding,
    setStartAsked,
    setDialling,
    setFocusAt,
    setHolding,
    setIntent,
    setOpenLead,
  ]);
  useCommandSource("leads", commands);

  useEffect(() => {
    if (!can) return;
    const controller = new AbortController();
    readTeam(controller.signal).then(
      (next) => setTeam(next.reps),
      () => undefined,
    );
    return () => controller.abort();
  }, [can, contextKey]);

  // Opened from a nudge (?nudge=1): its words as the urgent card, with Start
  // calling (owner program, 25 Oct 2026, section 3).
  useNudgeCard(canStart ? () => setStartAsked((asked) => asked + 1) : null);

  if (!authenticated) {
    const loading =
      !access || access.authenticated === null || access.status === "loading";
    return loading ? (
      <LeadsSkeleton tab={requested} />
    ) : (
      <AcquisitionShell
        authenticated={access?.authenticated === true}
        active="leads"
      >
        <div className={styles.root}>
          <PageHeader title="Leads" titleInBar />
          <SignedOutWelcome
            title="Sign in to see your leads"
            text="Your leads, follow-ups and calls, ready the moment you sign in to your organisation."
          />
        </div>
      </AcquisitionShell>
    );
  }

  const organisation = access?.workspaces?.find(
    (workspace) =>
      workspace.kind === "organisation" && workspace.sales_xray_enabled,
  );

  if (current && error && !desk) {
    return (
      <AcquisitionShell authenticated active="leads">
        <div className={styles.root}>
          <PageHeader title="Leads" titleInBar />
          {error.status === 403 ? (
            // A personal workspace: one tap into the organisation, or to
            // the page that creates one (phones have no sidebar switcher).
            <Empty
              icon={Building2}
              title="Leads work inside an organisation"
              text={
                organisation
                  ? `Your team's lead desk is in ${organisation.name}.`
                  : "Set up an organisation to get a lead desk for your team."
              }
              action={
                organisation
                  ? {
                      onClick: () =>
                        requestWorkspace(organisation.tenant_id, LEADS_PATH),
                      label: `Switch to ${organisation.name}`,
                    }
                  : { href: "/organisation", label: "Set up an organisation" }
              }
            />
          ) : (
            <Empty
              icon={PhoneCall}
              title="Your leads didn't load"
              text={notLoadedText(
                error.message,
                typeof navigator === "undefined" || navigator.onLine !== false,
              )}
              action={{ onClick: refresh, label: "Try again" }}
            />
          )}
        </div>
      </AcquisitionShell>
    );
  }

  if (!current || !desk || legacySettings || !sidesSettled || !sideKnown)
    return <LeadsSkeleton tab={requested} />;

  // A phone alert's lead opens once; closing it leaves the desk.
  const fromLink =
    linked &&
    linkDone !== hash &&
    !chatLink &&
    !reportPending &&
    !pushLinkDone(hash)
      ? linked
      : null;
  const addressOpen =
    addressLead && addressLeadDone !== addressLead.leadId ? addressLead : null;
  const shownLead = openLead ?? fromLink?.leadId ?? addressOpen?.leadId ?? null;
  // Done with the address's lead: it neither comes back nor stays in the bar.
  // The sheet may close by stepping Back, which lands after this; the id goes
  // again once it has.
  const leaveAddressLead = () => {
    if (!addressLead) return;
    setAddressLeadDone(addressLead.leadId);
    const strip = () => {
      const next = new URLSearchParams(window.location.search);
      if (!next.has("lead")) return;
      next.delete("lead");
      const query = next.toString();
      window.history.replaceState(
        window.history.state,
        "",
        `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`,
      );
    };
    strip();
    window.addEventListener("popstate", () => window.setTimeout(strip, 0), {
      once: true,
    });
  };
  const shownIntent: LeadIntent | null = openLead
    ? intent
    : fromLink?.call
      ? "call"
      : null;
  const open = (
    leadId: string,
    next: LeadIntent | null = null,
    at: string | null = null,
  ) => {
    setLinkDone(hash);
    markPushLink(hash);
    setHolding(null);
    setOpener(null);
    arrival.know(leadId);
    setIntent(next);
    setFocusAt(at);
    setOpenLead(leadId);
  };
  const closeLead = (pause: unknown = true) => {
    // A call opened from Calls goes back to Calls once it closes, by the arrow
    // or the phone's Back (Redmi QA R2, 10 Nov 2026: it landed on Leads).
    if (returnTo && returnTo === openLead)
      backToOpener(undefined, undefined, () => setOpener(null));
    else setOpener(null);
    setReturnTo(null);
    // A round closed before its end pauses: the next start offers Continue.
    if (pause && book.on && queue && desk)
      keepPaused(desk.me.person_id, {
        side,
        served: [...queue],
        skipped: book.skipped,
        start: book.from,
        // The lead on screen, its answer not saved: Continue opens it first.
        on: openLead && queue.has(openLead) ? openLead : null,
      });
    setBook(NO_ROUND);
    setLinkDone(hash);
    markPushLink(hash);
    leaveAddressLead();
    setOpenLead(null);
    setIntent(null);
    setFocusAt(null);
    setQueue(null);
  };
  const rowActions: RowActions = {
    onCall: (row) => setDialling(row),
    onMessage: (row) => open(row.lead_id, "message"),
    onHold: (row) => setHolding(row),
    onLog: (row) => open(row.lead_id, "log"),
    // The card's own buttons: one tap, no confirm (owner, 24 Oct 2026).
    onTap: (row, channel) =>
      open(
        row.lead_id,
        channel === "whatsapp"
          ? "message"
          : channel === "email"
            ? "email"
            : "call",
      ),
  };
  const org =
    access?.workspaces?.find(
      (workspace) => workspace.tenant_id === access.context?.tenantId,
    )?.name ?? "";
  const toCall = toCallNow(desk);

  // Inbound | Cold, the work views, the Follow-ups split and the stage pick
  // change the list in place (items 44-73), so Back leaves Leads.
  // An empty list's "Clear filters": everyone's (or your own) leads, no search.
  const filtersOn =
    !!query ||
    (sees && scopeChoice !== null && scopeChoice !== "team") ||
    !!sellerOwner ||
    !!(
      more.source ||
      more.due ||
      more.contact ||
      more.created ||
      more.since ||
      more.until ||
      more.moved ||
      more.test
    ) ||
    !!more.step ||
    (!!more.when && workView !== "follow_ups");
  // How many leads each side has, so nobody thinks the others are gone. With
  // nothing narrowing the list, the side on screen says its All Leads tab's own
  // number: one read behind both.
  const narrowed =
    filtersOn ||
    !!pipeline ||
    moreParams(more).some(([key]) => !TAB_WIDE.has(key));
  const listed =
    !narrowed && viewCounts?.key === viewCountsKey
      ? viewCounts.value.all
      : undefined;
  const inboundLeads =
    (listSide === "inbound" ? listed : undefined) ?? numbers?.inbound.leads;
  const coldLeads =
    (listSide === "cold" ? listed : undefined) ?? numbers?.cold.imported;
  const sideCounts =
    inboundLeads === undefined || coldLeads === undefined
      ? null
      : {
          all: (everySide ? listed : undefined) ?? inboundLeads + coldLeads,
          inbound: inboundLeads,
          cold: coldLeads,
        };
  // Clearing filters keeps the side, the work view and its Follow-ups split.
  const keptWork: ListMore = {
    side: more.side,
    view: more.view,
    when: workView === "follow_ups" ? more.when : null,
    // ...and the sort: it hides nothing (Leads part 03).
    sort: more.sort,
    order: more.order,
  };
  // A stage the address named wears a chip in the same row (kindPicked), and so
  // does a pipeline: Clear takes them away too, as each chip's × does.
  const kindOn = stageView && !!kindPicked(view, null, null, side);
  const cleared = kindOn
    ? { stage: OPENING_STAGE, more: { ...keptWork, view: "all" as const } }
    : { stage: view, more: keptWork };
  const clearFilters = () => {
    setSellerOwner(null);
    setScopeChoice(null);
    setSearch("");
    setQuery("");
    setMore(cleared.more);
    setOpenedWith(null);
    const kept = list?.key ?? null;
    setPicked({ view: cleared.stage, at: addressKey, pipeline: kept });
    writeListAddress(
      viewHref(cleared.stage, kept, {
        more: cleared.more,
        usual: usual.side,
      }),
    );
  };
  const tabs = [
    { key: "desk", label: "To call", count: toCall },
    { key: BOARD, label: "Board" },
    { key: WORK, label: "My work" },
    { key: TASKS, label: "Tasks" },
    { key: NOTES, label: "Notes" },
    // On the board its own strip names every stage: one switcher, not two.
    ...stageTabs(
      journey?.key === journeyKey ? journey.view : null,
      haveCounts ? counts.value : null,
    ).filter((tab) => !(board || work || tasks) || tab.key === "open"),
    ...(view === TEST ? [{ key: TEST, label: "Test leads" }] : []),
  ];
  const heading =
    view === OPENING_STAGE
      ? list
        ? listHeading(workView, list.word)
        : listTitle(workView, everySide ? null : side, more.when ?? null)
      : null;
  const stageLabel =
    heading ??
    tabs.find((tab) => tab.key === view)?.label ??
    (view === "open" ? "All leads" : "this stage");
  // A row's stage by the organisation's own name, on the row's side. All Leads
  // lists both sides: a Cold row says so (owner, 2 Nov 2026).
  const stagesShown = journey?.key === journeyKey ? journey.view.stages : [];
  const ownStage = (row: LeadRow) =>
    stagesShown.find((stage) => stage.key === row.step) ??
    stagesShown.find((stage) => stage.kind === row.stage && !stage.archived);
  const stageWord = (row: LeadRow) => {
    // Found by a search over every list: its own words, not this list's.
    const away = !!row.list && row.list.key !== list?.key;
    const own = away ? undefined : ownStage(row);
    const word = own ? stageName(own, row.side ?? side) : undefined;
    // All Leads keeps to its side (bc5046b26): no "Cold · " on its rows.
    return away || row.no_reply
      ? stageInRow(row, word ?? row.stage_label, list?.key)
      : word;
  };
  // Its colour, the row's dot (Leads L1): the stage's own, as its chip has.
  const stageDot = (row: LeadRow) => {
    if (noReplyYet(row)) return stageTone({ kind: "follow_up" });
    const own = ownStage(row);
    return own ? stageTone(own) : undefined;
  };
  // The Pipeline stage pick: every stage this person sees, in the list's order.
  const everyStage = pickableStages(
    journey?.key === journeyKey ? journey.view.stages : null,
    can,
  );
  // "No answer" is where a call goes in another list, never a stage to pick.
  const pickable = list
    ? everyStage.filter((stage) => stage.kind !== "not_connected")
    : everyStage;
  // One switch (owner, 25 Oct 2026: "unclear what to focus on"): Now first,
  // All leads beside it, the other views under More.
  // Board is off More (owner's meeting, 28 Oct 2026: "nearly the same as the
  // list"); an old ?tab=board link still opens it. Notes search stays.
  const moreViews = [
    {
      key: WORK,
      label: "My work",
      note: "Your calls, notes and moves, newest first",
    },
    {
      key: TASKS,
      label: "Tasks",
      note: "What you promised: late, today, next",
    },
    { key: NOTES, label: "Notes", note: "Every note on your leads, to search" },
  ];
  const moreView = moreViews.find((item) => item.key === view) ?? null;
  const section = view === "desk" ? "now" : moreView ? "more" : "all";

  // Leads → Filter (stage lists only): whose leads, the pipeline, a name or number.
  const filterable = (stageView || board) && view !== TEST;
  const defaultWho: Scope = sees ? "team" : "mine";
  const shownFilters: LeadFilters = {
    who: scope,
    // The list is the switch's, never a filter to take away.
    pipeline: list ? null : pipeline,
    q: query,
    more,
    owner: scope === "team" ? sellerOwner : null,
  };

  const applyFilters = (next: LeadFilters) =>
    applyView(
      {
        stage: view,
        pipeline: next.pipeline,
        who: next.who,
        q: next.q,
        more: next.more ?? {},
      },
      next.who === "team" ? (next.owner ?? null) : null,
    );
  const applyView = (spec: ViewSpec, seller: string | null = null) => {
    setSellerOwner(seller);
    const stage = stageKeys.has(spec.stage) ? spec.stage : "open";
    const inPipeline = list
      ? list.key
      : several(pipesShown)
        ? spec.pipeline
        : null;
    const who = sees ? spec.who : null;
    setScopeChoice(who);
    setSearch(spec.q);
    setQuery(spec.q);
    setMore(spec.more ?? {});
    setOpenedWith(null);
    setPicked({ view: stage, at: addressKey, pipeline: inPipeline });
    writeListAddress(
      viewHref(stage, inPipeline, {
        who,
        q: spec.q,
        more: spec.more,
        seller,
        usual: usual.side,
      }),
    );
  };

  const menuItems: LeadsMenuItem[] = [
    {
      key: "export",
      label: "Export leads",
      note: "Download this list as Excel or CSV",
      onPick: () => {
        setSettingsOpen(false);
        leavingOverlay();
        setExportOpen(true);
      },
    },
    // Off the Leads strip (owner and Dipak, 30 Oct 2026): every note on your
    // leads, to search.
    {
      key: "notes",
      label: "Notes",
      note: "Search every note on your leads",
      onPick: () => {
        setSettingsOpen(false);
        leavingOverlay();
        router.push(viewHref(NOTES));
      },
    },
    ...(can
      ? [
          {
            key: "share",
            label: "Share out leads",
            note: desk.counts.unassigned
              ? `${desk.counts.unassigned} ready to share`
              : "Choose who gets each lead",
            onPick: () => {
              leavingOverlay();
              setSettingsOpen(false);
              setSharing(true);
            },
          },
          {
            key: "team",
            label: "Who gets new leads",
            note: "Rules, limits and work hours",
            // Approved map, slice 5: Leads' settings live in Settings.
            onPick: () => {
              setSettingsOpen(false);
              leavingOverlay();
              router.push(settingsPath("lead-rules"));
            },
          },
          {
            key: "sources",
            label: "Lead sources",
            note: "Ads, forms and sheets",
            onPick: () => {
              setSettingsOpen(false);
              leavingOverlay();
              router.push(settingsPath("sources"));
            },
          },
        ]
      : []),
    ...(can
      ? [
          {
            // When leads came in, day by day (owner, 16 Nov 2026).
            key: "per-day",
            label: "Leads per day",
            note: "How many came in each day",
            onPick: () => {
              setSettingsOpen(false);
              setPerDay(true);
            },
          },
        ]
      : []),
    {
      key: "numbers",
      label: "Analytics",
      note: can ? "See progress and results" : "See your progress and results",
      onPick: () => {
        setSettingsOpen(false);
        go("numbers");
      },
    },
    {
      key: "stages",
      label: "Lead stages",
      note: can
        ? "Your team’s steps to a sale"
        : "See your team’s steps to a sale",
      onPick: () => {
        setSettingsOpen(false);
        leavingOverlay();
        router.push(
          `/organisation/stages${list ? `?pipeline=${encodeURIComponent(list.key)}` : ""}`,
        );
      },
    },
    {
      key: "import",
      label: "Import leads",
      note: can ? "From contacts, files or ads" : "From your contacts",
      onPick: () => {
        leavingOverlay();
        setSettingsOpen(false);
        begin("menu", setMenu);
      },
    },
    ...(can
      ? [
          {
            key: "test",
            label: "Test leads",
            note: "Find and clear sample leads",
            onPick: () => {
              setSettingsOpen(false);
              go(TEST);
            },
          },
          // Archived and the Bin, each with Restore (owner's M3-A, 17 Nov 2026).
          {
            key: "archived",
            label: "Archived",
            note: "Leads taken off your lists",
            onPick: () => {
              setSettingsOpen(false);
              leavingOverlay();
              router.push("/leads/shelf?shelf=archived");
            },
          },
          ...(desk.me.role === "owner" || desk.me.role === "admin"
            ? [
                {
                  key: "bin",
                  label: "Bin",
                  note: "Deleted leads, kept for 30 days",
                  onPick: () => {
                    setSettingsOpen(false);
                    leavingOverlay();
                    router.push("/leads/shelf?shelf=bin");
                  },
                },
              ]
            : []),
        ]
      : []),
  ];

  // Save & Next Lead (or Skip): the list's next lead not yet served this round;
  // none: done. Its card opens first, with Call and Skip; only Call dials
  // (phone personas, 1 Nov 2026, ph2-13: the dialler opened with a bare number).
  const nextLead = (saved: string, skip = false) => {
    const served = new Set(queue ?? []).add(saved);
    // Skip sends a lead to the end of the round, once; an answer takes it off.
    let skipped = book.skipped.filter((id) => id !== saved);
    if (skip && !book.again.includes(saved)) skipped = [...skipped, saved];
    // A new enquiry that came in during the round first, then the list's
    // order (past leads tried in the last hour on Continue), then the skipped.
    const listed = order.current.find(
      (id) =>
        !served.has(id) &&
        !book.passOver.includes(id) &&
        !book.ahead.includes(id),
    );
    const { next, again: fromEnd } = nextInRound({
      ahead: book.ahead,
      order: listed ? [listed] : [],
      served,
      skipped,
      recent: new Set(book.passOver),
    });
    if (!next) {
      // The end: what the round did, then the next work; never a blank page.
      if (book.on) setRoundEnd({ start: book.from, leads: served.size });
      if (desk) keepPaused(desk.me.person_id, null);
      closeLead(false);
      refresh();
      return;
    }
    setBook({
      ...book,
      skipped: fromEnd ? skipped.slice(1) : skipped,
      again: fromEnd ? [...book.again, next] : book.again,
    });
    setQueue(served.add(next));
    open(next);
  };
  const deskNumbers = (): RoundNumbers | null =>
    desk
      ? {
          calls: desk.numbers.calls,
          connected: desk.numbers.connected,
          talk_seconds: desk.numbers.talk_seconds,
        }
      : null;
  /** Start a round, from the top or where a paused one stopped; `from`: a
   *  list read for it, not the one on screen. */
  const startRound = (
    paused: PausedRound | null,
    from?: { order: readonly string[]; tried: readonly string[] },
  ) => {
    setChoosing(null);
    // Continue opens the lead it paused on first (call-round startFrom).
    const start = startFrom({
      paused,
      order: from?.order ?? order.current,
      tried: from?.tried ?? tried,
    });
    if (desk) keepPaused(desk.me.person_id, null);
    if (!start.next) return;
    setBook({
      ...NO_ROUND,
      on: true,
      skipped: start.skipped,
      again: start.again ? [start.next] : [],
      passOver: start.passOver,
      from: paused?.start ?? deskNumbers(),
    });
    setQueue(start.served);
    open(start.next);
  };
  // All Leads lists both sides, so its Call Next calls the side's To Call
  // (phone QA, 3 Nov 2026: Inbound's said 913 and would have dialled Cold
  // leads): the list turns to To Call, and the round starts at its first lead.
  const callToCall = async () => {
    pickWork({ view: "to_call", when: null });
    const paused = desk ? readPaused(desk.me.person_id, side) : null;
    if (paused) {
      setChoosing(paused);
      return;
    }
    try {
      const page = await readLeads(toCallAsk);
      startRound(null, {
        order: page.leads.map((row) => row.lead_id),
        tried: triedLately(page.leads),
      });
    } catch {
      // To Call says it didn't load, with Try again; Call Next stays.
    }
  };
  // The wrap-up's Call next lead outside a round: To call's next lead
  // (round-2 board 1).
  const callNextFromLead = () => {
    closeLead(false);
    void callToCall();
  };
  const callCount =
    viewCounts?.key === viewCountsKey
      ? (viewCounts.value[callNextView(workView)] ?? null)
      : null;
  // The leads the filters leave, for the Filter sheet's "View 5 leads": the
  // stage's count when one is picked, else the view's (Leads part 03).
  const matching = stepShown
    ? stepCounts?.key === stepCountsKey
      ? (stepCounts.value[stepShown] ?? 0)
      : null
    : viewCounts?.key === viewCountsKey
      ? (viewCounts.value[workView] ?? null)
      : null;
  // The tab's own count and name, for "3 of 39 To Call" beside a stage chip.
  const tabTotal =
    viewCounts?.key === viewCountsKey
      ? (viewCounts.value[workView] ?? null)
      : null;
  const tabWords = list
    ? listViewName(workView, list.word)
    : workView === "all"
      ? "leads"
      : viewName(workView);
  // The lead the Call band opens, in words: "Rahul Joshi · New Lead" (Leads
  // part 04). All Leads calls the side's To Call, which this list isn't.
  const upNext =
    workView === "all"
      ? null
      : startFrom({
          paused: desk ? readPaused(desk.me.person_id, side) : null,
          order: Object.keys(faces),
          tried,
        }).next;
  const upFace = upNext ? faces[upNext] : undefined;
  const upNextWords = upFace
    ? [displayName(upFace.name), upFace.stage].filter(Boolean).join(" · ")
    : null;
  // The list is still loading its first lead: the band says so (Leads part 05).
  const finding = workView !== "all" && !topLead;
  // A picked stage with no leads: the empty card names it, and Show all
  // stages takes only the stage away (Leads part 05).
  const pickedStage = stepShown
    ? pickable.find((stage) => stage.key === stepShown)
    : undefined;
  // An address may name a kind of stage (Growth's "Still new", Home's tiles):
  // the list narrows to it, so it wears the same chip (24 Dec 2026: "41" opened
  // a tab that said 46, and nothing said the list was narrower).
  const pickedKind =
    stageView && !pickedStage
      ? kindPicked(
          view,
          journey?.key === journeyKey ? journey.view : null,
          haveCounts ? counts.value : null,
          side,
        )
      : null;
  const stagePickEmpty =
    pickedStage && view === OPENING_STAGE
      ? {
          title: list
            ? `Nobody in ${pickedStage.label}`
            : `No ${everySide ? "" : side === "cold" ? "Cold " : "Inbound "}leads in ${stageName(pickedStage, side)}`,
          text: list
            ? `No ${many(list.word)} are at this stage.`
            : workView === "all"
              ? "None of your leads are at this stage."
              : `None of your ${viewName(workView)} leads are at this stage.`,
          onShowAll: () => pickWork({ step: null }),
        }
      : null;
  // What the band counts, and hides on at zero: the queue a tap takes (tab
  // counts ignore the stage chip, 087652e82). All Leads calls the side's To
  // Call, at the stage picked when there is one.
  const bandCount = bandQueueCount({
    view: workView,
    stagePicked: !!stepShown,
    listCount: matching,
    toCallCount: callCount,
    toCallAtStage:
      toCallAtStage?.ask === toCallAsk ? toCallAtStage.total : null,
  });
  // The list's own order, in words that say what it does (Leads part 03): in
  // the list's own head, and beside List | Table while a computer shows the
  // table, whose columns are its head.
  const listOrder = { label: "Newest first", same: "created" } as const;
  const sortPick =
    view !== TEST && wide ? (
      <SortPick
        more={more}
        defaultLabel={listOrder.label}
        same={listOrder.same}
        onChange={(next) =>
          applyFilters({ ...shownFilters, more: { ...more, ...next } })
        }
      />
    ) : null;
  // "Assigned to"'s sellers, most leads first (Leads part 03).
  const sellersToPick =
    can && team && team.length > 1
      ? [...team]
          .sort(
            (a, b) =>
              (ownerCounts?.[b.person_id] ?? b.open_leads) -
              (ownerCounts?.[a.person_id] ?? a.open_leads),
          )
          .map((rep) => ({ id: rep.person_id, name: displayName(rep.name) }))
      : [];
  // A wide screen shows the lead beside the list (owner, 31 Oct 2026: the
  // computer's full width, a list and a detail pane); elsewhere a sheet.
  const paneShown =
    wide && stageView && view !== TEST && (!tableMode || !!shownLead);
  const pausedRound = readPaused(desk.me.person_id, side);
  // The list's one Call: only where the list is the person's own to call.
  const bandHere =
    (workView === "all"
      ? (bandCount ?? 0) > 0
      : !!topLead || bandCount !== 0) &&
    (scope === "mine" || sellerOwner === desk.me.person_id);
  // Above a computer's table: who is next in it. Only where its first lead is
  // the next one to call: not in all leads, a search or another order.
  const tableFirst =
    wide &&
    tableMode &&
    stageView &&
    !paneShown &&
    view !== TEST &&
    workView !== "all" &&
    !more.sort &&
    !query;
  const startCalling = () => {
    if (workView === "all") {
      void callToCall();
      return;
    }
    if (!topLead) return;
    const paused = readPaused(desk.me.person_id, side);
    if (paused) setChoosing(paused);
    else startRound(null);
  };
  // Its Call starts the person's own round where the list is theirs to call.
  const standCall =
    bandHere &&
    workView !== "all" &&
    standing?.lead_id === topLead &&
    !pausedRound
      ? startCalling
      : undefined;
  const openFilters = (
    <FilterButton
      words={wide}
      count={countFilters({ ...shownFilters, q: "" }, defaultWho)}
      onOpen={() =>
        setFiltering((current) => ({
          round: (current?.round ?? 0) + 1,
          open: true,
        }))
      }
    />
  );
  const sortButton = (
    <button
      type="button"
      className={styles.sortViewButton}
      aria-label="Sort and view"
      aria-haspopup="dialog"
      data-sx-feature="leads_sortview_open"
      data-on={more.sort ? "" : undefined}
      onClick={() => setSorting(true)}
    >
      <ArrowDownWideNarrow size={20} aria-hidden="true" />
    </button>
  );
  const leadSheet = (inline: boolean) =>
    shownLead ? (
      <LeadSheet
        inline={inline}
        leadId={shownLead}
        me={desk.me}
        intent={shownIntent}
        shown={openLead ? opened.shown : null}
        linkedCall={!openLead && fromLink ? afterCallLink : null}
        focusAt={openLead ? focusAt : null}
        focusPaid={!openLead && !!fromLink && linkedPaid(hash)}
        onClose={closeLead}
        onChanged={refresh}
        onCallNext={callNextFromLead}
        stages={stagesShown}
        queue={!!shownLead && !!queue?.has(shownLead)}
        onNext={nextLead}
        round={
          queue
            ? {
                at: queue.size,
                of:
                  viewCounts?.key === viewCountsKey &&
                  typeof viewCounts.value[workView] === "number"
                    ? Math.max(queue.size, viewCounts.value[workView] ?? 0)
                    : null,
                skipped: book.skipped.length,
                onPause: closeLead,
              }
            : null
        }
      />
    ) : null;

  return (
    <AcquisitionShell
      authenticated
      active="leads"
      pageName={inside ?? undefined}
    >
      <MessageSetup.Provider
        value={{ templates: desk.templates ?? [], myName: desk.me.name, org }}
      >
        <DrawnAt.Provider value={drawnAt}>
          <div
            ref={area}
            {...one(styles.root)}
            data-tab={manage ?? (stageView ? "all" : "desk")}
            data-tab-visit={visiting ? "" : undefined}
            // The table's wide frame stays while a lead is open beside the list.
            data-table-chosen={
              wide && tableMode && stageView && !manage ? "" : undefined
            }
          >
            <PullMark mark={spinner} />
            {inApp ? <PhoneSetupBar /> : null}
            {manage ? (
              <div className={styles.wideOnly}>
                {/* The bar says the name and has Back; the tools stay here. */}
                <header className={styles.viewTools}>
                  <h1 className={styles.srOnly}>{INSIDE_LEADS[manage]}</h1>
                  {desk.sandbox ? (
                    <Badge>Test leads</Badge>
                  ) : desk.call_mode === "simulated" ? (
                    <Badge>Sample calls</Badge>
                  ) : null}
                  <div className={styles.viewActions}>
                    {/* Numbers are read, not worked: the list's own buttons
                        stay with the list. */}
                    {manage === "numbers" ? null : (
                      <TakingSwitch
                        key={`taking-head-${desk.me.taking_leads !== false}`}
                        initial={desk.me.taking_leads !== false}
                        place="chip"
                        pausedUntil={desk.me.paused_until ?? null}
                        onChanged={refresh}
                      />
                    )}
                    {settingsButton}
                    {manage === "numbers" ? null : (
                      <>
                        <Button onClick={() => begin("menu", setMenu)}>
                          <Plus size={14} aria-hidden="true" />
                          Add leads
                        </Button>
                        <Button
                          variant="primary"
                          onClick={() => void callToCall()}
                          disabled={desk.counts.open === 0}
                        >
                          <PhoneCall size={14} aria-hidden="true" />
                          Start calling
                        </Button>
                      </>
                    )}
                  </div>
                </header>
              </div>
            ) : (
              <>
                {stageView && view !== TEST ? (
                  // Dipak's handoff (31 Oct 2026, items 44-73): the lead type,
                  // search with one Filter, the work views and one stage pick.
                  <WorkHead
                    barSlot={setHeadBarSlot}
                    syncSlot={
                      wide && tableMode && !paneShown
                        ? setHeadSyncSlot
                        : undefined
                    }
                    lists={
                      openList.lists.length ? (
                        <ListSwitch
                          lists={openList.lists}
                          value={list?.key ?? null}
                          onChange={pickList}
                        />
                      ) : null
                    }
                    side={
                      pickSide || !desktop ? (
                        // Chats sits at the switch's end on a phone, so the
                        // page needs no title row of its own and the bar keeps
                        // room for the workspace's name (owner, live bench, 12
                        // Dec 2026: "so much space at the top"). On a phone the
                        // row is the whole tool row (Direct tabs, owner, 15 Dec
                        // 2026): Inbound | Cold, Filters, Sort & view, Chats.
                        <div
                          className={styles.sideRow}
                          data-leads-chats-here=""
                          data-direct-tabs={wide ? undefined : ""}
                        >
                          {list && !desktop ? (
                            // Where Sales has Inbound | Cold: one tap adds
                            // somebody to this list, and the row keeps its shape.
                            <span className={listStyles.add}>
                              <button
                                type="button"
                                data-sx-feature="leads_list_add"
                                aria-haspopup="dialog"
                                onClick={() => begin("adding", setAdding)}
                              >
                                <Plus
                                  size={18}
                                  strokeWidth={2.25}
                                  aria-hidden="true"
                                />
                                {addWords(list)}
                              </button>
                            </span>
                          ) : null}
                          {pickSide ? (
                            <span
                              data-sx-feature="leads_mode"
                              style={{ display: "contents" }}
                            >
                              {everySide || sees ? (
                                <FloorSides
                                  value={listSide}
                                  counts={sideCounts}
                                  onChange={(next) => pickWork({ side: next })}
                                />
                              ) : (
                                <SideSelector
                                  value={side}
                                  counts={sideCounts}
                                  onChange={(next) => pickWork({ side: next })}
                                  tone="home"
                                  short={!wide}
                                />
                              )}
                            </span>
                          ) : null}
                          {desktop ? null : (
                            <>
                              <FilterButton
                                count={countFilters(
                                  { ...shownFilters, q: "" },
                                  defaultWho,
                                )}
                                onOpen={() =>
                                  setFiltering((current) => ({
                                    round: (current?.round ?? 0) + 1,
                                    open: true,
                                  }))
                                }
                              />
                              {sortButton}
                            </>
                          )}
                          {/* Chats is the app bar's on Leads, in the bell's
                            place (owner, 16 Dec 2026). */}
                        </div>
                      ) : null
                    }
                    // Search is the app bar's (Leads L1); one on now stays here,
                    // so it can be read and cleared.
                    search={
                      search ? (
                        <LeadSearch
                          value={search}
                          onChange={setSearch}
                          filter={null}
                        />
                      ) : null
                    }
                    stage={
                      <StageChips
                        stages={pickable}
                        counts={
                          stepCounts?.key === stepCountsKey
                            ? stepCounts.value
                            : null
                        }
                        side={side}
                        value={
                          view === OPENING_STAGE
                            ? stepShown
                            : (pickable.find((stage) => stage.kind === view)
                                ?.key ?? null)
                        }
                        onChange={(step) => pickWork({ step })}
                        pickOnly={wide}
                        after={
                          <>
                            <ArrivedPick
                              more={more}
                              onChange={(next) => pickWork(next)}
                              onPerDay={can ? () => setPerDay(true) : undefined}
                            />
                            {/* Tags (0165): beside the date, once tags exist. */}
                            <TagPick
                              more={more}
                              onChange={(next) => pickWork(next)}
                            />
                            {wide ? openFilters : null}
                          </>
                        }
                        end={
                          <>
                            {/* What the list shows is on the left; how it is
                              drawn, its order and List | Table, on the right. */}
                            {wide && tableMode && !paneShown ? (
                              <span className={styles.headSort}>
                                {sortPick}
                              </span>
                            ) : null}
                            {wide ? (
                              <span
                                ref={setHeadLayoutSlot}
                                className={styles.headLayout}
                              />
                            ) : (
                              <>
                                {desktop ? sortButton : null}
                                {openFilters}
                              </>
                            )}
                            {/* + on a computer (Dipak's handoff, item 41): the
                              phone's + sheet, Add a lead, a call or a task. */}
                            <button
                              type="button"
                              className={styles.headAdd}
                              data-sx-feature="leads_add_open"
                              aria-label={
                                list
                                  ? addWords(list)
                                  : "Add a lead, a call or a task"
                              }
                              aria-haspopup="dialog"
                              onClick={() =>
                                list
                                  ? begin("adding", setAdding)
                                  : window.dispatchEvent(
                                      new Event(OPEN_ADD_EVENT),
                                    )
                              }
                            >
                              <Plus
                                size={16}
                                strokeWidth={2.5}
                                aria-hidden="true"
                              />
                              {list ? addWords(list) : "Add"}
                            </button>
                            {/* Export, share out, outreach and notes: the list
                              had no way to them on a computer. */}
                            <button
                              type="button"
                              className={styles.headMore}
                              data-sx-feature="leads_more_open"
                              aria-label="Leads settings"
                              title="Export, share out, outreach"
                              aria-haspopup="dialog"
                              onClick={() => setSettingsOpen(true)}
                            >
                              <Ellipsis size={18} aria-hidden="true" />
                            </button>
                          </>
                        }
                      />
                    }
                    views={
                      <ViewTabs
                        value={workView}
                        views={list ? LIST_VIEWS : undefined}
                        counts={
                          viewCounts?.key === viewCountsKey
                            ? viewCounts.value
                            : null
                        }
                        onChange={(next) => {
                          // This tab's filters stay with it; the next tab gets
                          // its own back (none the first time).
                          const picked = Object.fromEntries(
                            Object.entries(more).filter(
                              ([key]) => !TAB_WIDE.has(key),
                            ),
                          ) as Partial<ListMore>;
                          tabFilters.current[workView] = picked;
                          const cleared = Object.fromEntries(
                            Object.keys(picked).map((key) => [key, null]),
                          ) as Partial<ListMore>;
                          if (Object.values(picked).some(Boolean))
                            track("sx.feature_used", {
                              feature: "leads_tab_filters_kept",
                              screen: "leads",
                            });
                          pickWork({
                            ...cleared,
                            ...(tabFilters.current[next] ?? {}),
                            view: next,
                            // Every follow-up, so the tab's count is its rows;
                            // Due Today stays one tap away (owner, 2 Nov 2026).
                            when: null,
                          });
                        }}
                      />
                    }
                  />
                ) : null}
                {section === "now" && several(pipesShown) ? (
                  <ViewTools>
                    <PipelinePicker
                      pipelines={pipesShown.pipelines}
                      value={toCallPipeline}
                      onChange={chooseToCall}
                    />
                  </ViewTools>
                ) : null}
                {/* A phone's board has it at the end of its stages' row. */}
                {filterable && !stageView && (wide || !board) ? (
                  <ViewTools>
                    {" "}
                    <FilterChip
                      count={countFilters(shownFilters, defaultWho)}
                      onOpen={() =>
                        setFiltering((current) => ({
                          round: (current?.round ?? 0) + 1,
                          open: true,
                        }))
                      }
                    />
                  </ViewTools>
                ) : null}
                {filterable ? (
                  <ActiveFilters
                    filters={{ ...shownFilters, q: "" }}
                    defaultWho={defaultWho}
                    pipes={pipes?.pipelines ?? []}
                    sellers={sellersToPick}
                    onChange={(next) => applyFilters({ ...next, q: query })}
                    onClear={clearFilters}
                  />
                ) : null}
                {/* A stage picked elsewhere (Home's "New leads") narrows the
                  list while the tab keeps its own count: the chip says which
                  stage, the line how many of the tab's leads it leaves, and
                  × takes only the stage away (UX review, 16 Dec 2026: "To
                  Call 39" over 3 rows). */}
                {stageView && pickedStage && !wide ? (
                  <StagePicked
                    name={stageName(pickedStage, side)}
                    count={matching}
                    total={tabTotal}
                    words={tabWords}
                    onClear={() => pickWork({ step: null })}
                  />
                ) : pickedKind && !wide ? (
                  <StagePicked
                    name={pickedKind.name}
                    count={pickedKind.count}
                    total={pickedKind.open ? tabTotal : null}
                    words="leads"
                    onClear={() => pickWork({ view: "all", step: null })}
                  />
                ) : null}
              </>
            )}
            {/* A read that failed over the saved list: the list's corner card
              says it once, with Retry (load-watch.ts), never a line here too
              (Redmi QA, 10 Nov 2026: three signs for one failure). */}
            {manage === "team" ? (
              <TeamView onChanged={refresh} onOpen={(leadId) => open(leadId)} />
            ) : manage === "stages" ? (
              <OrganisationStages />
            ) : manage === "numbers" ? (
              <PipelineDashboard pipeline={pipeline} />
            ) : manage === "sources" ? (
              <SourcesView
                sandbox={desk.sandbox}
                onChanged={refresh}
                onImport={() => begin("importing", setImporting)}
                onImportGoogle={() => {
                  setGoogleImport(true);
                  begin("importing", setImporting);
                }}
              />
            ) : tasks ? (
              <TasksView
                onOpen={(leadId) => open(leadId)}
                onCall={(leadId) => open(leadId, "call")}
                me={desk ? desk.me.person_id : null}
              />
            ) : work ? (
              <MyWork
                onOpen={(leadId, at) => open(leadId, null, at)}
                onStart={() => go(OPENING_STAGE)}
              />
            ) : board ? (
              <PipelineBoard
                filters={{
                  pipeline,
                  owner: sees && scope === "mine" ? desk.me.person_id : null,
                  q: query,
                  ...(calm ? { fresh: true } : {}),
                }}
                canManage={can}
                onOpen={(leadId) => open(leadId)}
                onCall={(leadId) => open(leadId, "call")}
                refreshKey={version}
                tools={wide ? null : openFilters}
              />
            ) : stageView ? (
              // Beside the list: the open lead, else who the list stands at, never
              // an empty pane (persona QA, 31 Oct 2026: 1,000 px of nothing at 1920).
              <WorkSplit
                card={!shownLead}
                pane={
                  paneShown
                    ? (leadSheet(true) ??
                      (standing ? (
                        <DeskLead
                          row={standing}
                          actions={rowActions}
                          onOpen={(leadId) => open(leadId)}
                          onCall={standCall}
                        />
                      ) : standing === undefined ? (
                        <div />
                      ) : null))
                    : null
                }
              >
                {/* The list's first card, which scrolls away with it (Leads L1
                  judge, 8 Nov 2026: pinned in the head it cost a row at 363):
                  an answer never lost (competitor teardown 3), held unseen
                  while a lead is open, its room kept, so the list never jumps
                  (QA robot 95abddab). No Logging calls pill here: on his phone
                  it filled the whole bar (owner, 10 Nov 2026); call logging
                  lives in Settings and on Calls. */}
                {wide ? (
                  <DeskKeys
                    onClose={paneShown && shownLead ? closeLead : null}
                    places={KEYS}
                  />
                ) : null}
                <div className={styles.listFirst}>
                  <FinishRow
                    calls={desk.unanswered}
                    held={!!openLead}
                    onFinish={(leadId) => open(leadId, "log")}
                  />
                </div>
                {calm && view !== TEST && !query ? (
                  <OlderNotice count={numbers?.older} leads />
                ) : null}
                {!tableFirst ? null : standing ? (
                  <DeskLead
                    wide
                    row={standing}
                    actions={rowActions}
                    onOpen={(leadId) => open(leadId)}
                    onCall={standCall}
                  />
                ) : standing === undefined ? (
                  <DeskCardWait />
                ) : null}
                <ListView
                  onTopLead={setTopLead}
                  onStand={
                    (paneShown && !shownLead) || tableFirst
                      ? setStanding
                      : undefined
                  }
                  onFaces={setFaces}
                  stagePick={stagePickEmpty}
                  onOrder={(leadIds, recent) => {
                    order.current = leadIds;
                    setTried((now) =>
                      now.join(" ") === recent.join(" ") ? now : recent,
                    );
                  }}
                  stageWord={stageWord}
                  stageTone={stageDot}
                  quietLate={side === "cold" && !can}
                  fresh={fresh}
                  heading={null}
                  bare
                  layoutSlot={wide ? headLayoutSlot : sheetLayoutSlot}
                  barSlot={wide ? headBarSlot : null}
                  syncSlot={
                    wide && tableMode && !paneShown ? headSyncSlot : null
                  }
                  layoutInSheet={!wide}
                  // The list's sort in its own row (Leads part 03), out of Filter.
                  sortPick={tableMode && !paneShown ? null : sortPick}
                  empty={
                    view !== OPENING_STAGE
                      ? null
                      : {
                          ...(list
                            ? emptyListWords(workView, list.word)
                            : emptyWords(workView, can)),
                          closed:
                            workView === "to_call"
                              ? desk.me.calls_closed
                              : undefined,
                        }
                  }
                  canManage={can}
                  // Matched by session above; the list knows it by the page's own key.
                  initial={
                    identity && serverSeed && desk === serverSeed.desk
                      ? { ...serverSeed, identity }
                      : null
                  }
                  cacheIdentity={identity}
                  stage={view}
                  stageLabel={stageLabel}
                  scope={view === TEST ? "team" : scope}
                  owner={view !== TEST && scope === "team" ? sellerOwner : null}
                  onOwnerCounts={setOwnerCounts}
                  query={query}
                  onOpen={(leadId) => open(leadId)}
                  version={version}
                  minute={minute}
                  actions={rowActions}
                  onChanged={refresh}
                  onCounts={onCounts}
                  onTable={setTableMode}
                  besideLead={paneShown && !!shownLead}
                  openLead={paneShown ? shownLead : null}
                  onStepCounts={onStepCounts}
                  onViewCounts={onViewCounts}
                  pipeline={pipeline}
                  more={shownMore}
                  onSort={(sort, order) =>
                    applyFilters({
                      ...shownFilters,
                      more: { ...more, sort, order },
                    })
                  }
                  filtered={filtersOn}
                  filterNames={filterNames(
                    { ...shownFilters, q: "" },
                    defaultWho,
                    pipes?.pipelines ?? [],
                    sellersToPick,
                  )}
                  onClearFilters={clearFilters}
                  onAdd={() => begin("adding", setAdding)}
                  openList={list}
                  lists={openList.lists}
                  onShowOpen={() =>
                    pickWork({ view: "all", when: null, step: null })
                  }
                  // A search finds only what this view holds; All Leads holds
                  // every lead (persona row 8da7d076).
                  onSearchAll={
                    workView !== "all"
                      ? () => pickWork({ view: "all", when: null, step: null })
                      : undefined
                  }
                  layoutOwner={contextKey}
                  pipelineNames={pipelineNames}
                  me={current && desk ? desk.me.person_id : null}
                />
                {/* The one Call (Leads L1): Call Next Lead or Start Cold Calling,
                  the list's first lead, in a band above the tab bar; an empty
                  view has none. */}
                {/* It holds its place while the list loads, and hides only on a
                  known zero (Leads part 05; L1's empty rule). v1.93 (round-2
                  board 3, option C): it never offers someone else's lead, so
                  an owner viewing the team's list has none (their own list,
                  or "Assigned to" themselves, keeps it); and with a lead open
                  beside the list, that lead's own Call is the one green. */}
                {/* Another list's people are written to as often as called:
                  each row has its own Call, and no round runs over them. */}
                {!list &&
                bandHere &&
                !(
                  (paneShown && shownLead) ||
                  ((paneShown || tableFirst) && standing && !pausedRound)
                ) ? (
                  <CallBand
                    className={styles.listBand}
                    side={side}
                    view={callNextView(workView)}
                    disabled={finding}
                    count={bandCount}
                    // Who the tap opens: the round's start over the same order
                    // and recent tries the tap uses (Leads part 04).
                    who={finding ? null : upNextWords}
                    // A paused round: the band says Continue, as a tap offers.
                    label={
                      finding
                        ? "Finding next call…"
                        : continueWords(pausedRound, bandCount, tabCount)
                    }
                    onStart={startCalling}
                  />
                ) : null}
              </WorkSplit>
            ) : (
              <DeskView
                desk={desk}
                onOpen={(leadId) => open(leadId)}
                onAdd={() => begin("adding", setAdding)}
                actions={rowActions}
                afterHero={
                  <>
                    <PhoneAppBanner onOpen={() => begin("apps", setApps)} />
                    <AlertsCard />
                    <PhoneLogCard as="offer" />
                    <RecordedCallsCard />
                    <UnknownCallsCard onSave={setUnknownLead} />
                    {/* Owner, 20 Oct: chats live in Chats; the desk links there. */}
                    <DeskChats />
                  </>
                }
              />
            )}
          </div>
          {filtering ? (
            <FilterSheet
              key={filtering.round}
              fileSources={desk.file_sources ?? []}
              open={filtering.open}
              onClose={() =>
                setFiltering(
                  (current) => current && { ...current, open: false },
                )
              }
              filters={shownFilters}
              defaultWho={defaultWho}
              canPickWho={sees}
              replies={openList.lists.length > 0}
              word={list?.word}
              pipes={several(pipesShown) ? pipesShown.pipelines : []}
              onApply={applyFilters}
              asksFirst={desk.me.asks_first ?? false}
              // The work views' sort is the list's own row on a computer (Leads
              // part 03); on a phone it is first in this sheet, with List |
              // Table and the stage, day and tag picks (Direct tabs, 15 Dec 2026).
              // On a phone the sort and List | Table are Sort & view's own
              // sheet (owner, 16 Dec 2026), so this sheet only filters.
              sortOnList={stageView}
              sort={{ defaultLabel: listOrder.label, same: listOrder.same }}
              index={
                stageView && !wide && view !== TEST
                  ? {
                      staged: view !== OPENING_STAGE || !!stepShown,
                      stage: (
                        <StagePicker
                          inline
                          stages={pickable}
                          counts={
                            stepCounts?.key === stepCountsKey
                              ? stepCounts.value
                              : null
                          }
                          side={side}
                          value={
                            view === OPENING_STAGE
                              ? stepShown
                              : (pickable.find((stage) => stage.kind === view)
                                  ?.key ?? null)
                          }
                          onChange={(step) => pickWork({ step })}
                        />
                      ),
                      came: (
                        <ArrivedPick
                          inline
                          more={more}
                          onChange={(next) => pickWork(next)}
                          onPerDay={can ? () => setPerDay(true) : undefined}
                        />
                      ),
                      tag: (
                        <TagPick
                          inline
                          more={more}
                          onChange={(next) => pickWork(next)}
                        />
                      ),
                    }
                  : undefined
              }
              matching={
                stageView ? (pickedKind ? pickedKind.count : matching) : null
              }
              onClearAll={() =>
                applyView({
                  stage: cleared.stage,
                  pipeline: null,
                  who: defaultWho,
                  q: query,
                  // Clear resets the stage too, and keeps the sort (Leads part 03).
                  more: cleared.more,
                })
              }
              sellers={stageView && view !== TEST ? sellersToPick : []}
            />
          ) : null}
          {stageView && !wide ? (
            <SortViewSheet
              open={sorting}
              onClose={() => setSorting(false)}
              more={more}
              layoutSlot={setSheetLayoutSlot}
              onChange={(next) =>
                applyFilters({
                  ...shownFilters,
                  more: { ...more, ...next },
                })
              }
            />
          ) : null}
          <ExportLeadsSheet
            open={exportOpen}
            onClose={() => setExportOpen(false)}
            filter={filterOf({
              more: shownMore,
              scope: view === TEST ? "team" : scope,
              stage: view === TEST || view === OPENING_STAGE ? null : view,
              pipeline,
              owner:
                view !== TEST && scope === "team"
                  ? (sellerOwner ?? undefined)
                  : undefined,
              search: query,
              test: view === TEST,
            })}
          />
          <LeadsMenu
            open={settingsOpen}
            onClose={() => setSettingsOpen(false)}
            items={menuItems}
          />
          {can ? (
            <LeadsPerDaySheet
              open={perDay}
              onClose={() => setPerDay(false)}
              more={more}
              side={more.side && more.side !== "all" ? more.side : null}
            />
          ) : null}
          {can && sharing ? (
            <ShareOut
              open={sharing}
              target={{
                kind: "unassigned",
                count: desk.counts.unassigned ?? 0,
              }}
              onClose={() => setSharing(false)}
              onDone={() => {
                setSharing(false);
                refresh();
              }}
            />
          ) : null}
          {paneShown ? null : leadSheet(false)}
          {/* A paused round: Continue where it stopped, or Start from top. */}
          <ActionSheet
            open={choosing !== null}
            title="Your round"
            onClose={() => setChoosing(null)}
          >
            <div className={styles.roundChoices}>
              <Button variant="primary" onClick={() => startRound(choosing)}>
                {(() => {
                  const of =
                    viewCounts?.key === viewCountsKey
                      ? viewCounts.value[workView]
                      : null;
                  const at = choosing?.served.length ?? 0;
                  return of ? `Continue (${at} of ${of})` : "Continue";
                })()}
              </Button>
              <Button onClick={() => startRound(null)}>Start from top</Button>
            </div>
          </ActionSheet>
          {/* The round's end: what it did, then the next work. */}
          <ActionSheet
            open={roundEnd !== null}
            title="Round done"
            onClose={() => setRoundEnd(null)}
          >
            {(() => {
              const done = roundDone(roundEnd?.start ?? null, deskNumbers());
              return (
                <dl className={styles.roundDone}>
                  <div>
                    <dt>Leads</dt>
                    <dd>{roundEnd?.leads ?? 0}</dd>
                  </div>
                  <div>
                    <dt>Tried</dt>
                    <dd>{done ? done.tried : "–"}</dd>
                  </div>
                  <div>
                    <dt>Talked</dt>
                    <dd>{done ? done.talked : "–"}</dd>
                  </div>
                  <div>
                    <dt>Talk time</dt>
                    <dd>{done ? `${done.minutes} min` : "–"}</dd>
                  </div>
                </dl>
              );
            })()}
            <div className={styles.roundChoices}>
              <Button
                variant="primary"
                onClick={() => {
                  setRoundEnd(null);
                  pickWork({ view: "follow_ups", when: "today", step: null });
                }}
              >
                Follow-ups due today
              </Button>
              <Button onClick={() => setRoundEnd(null)}>
                Back to the list
              </Button>
            </div>
          </ActionSheet>
          <NewLeadCard
            lead={arrival.lead}
            count={arrival.count}
            open={!openLead && !dialling && !holding}
            onCall={(row) => {
              arrival.putBy();
              open(row.lead_id, "call");
            }}
            onMessage={(row) => {
              arrival.putBy();
              open(row.lead_id, "message");
            }}
            onLater={arrival.putBy}
          />
          <ActionSheet
            open={!!dialling}
            title={dialling ? `Call ${dialling.name}?` : "Call"}
            sub={dialling ? whyLine(dialling) : undefined}
            onClose={() => setDialling(null)}
          >
            <div className={styles.confirmCall}>
              <button
                type="button"
                className={styles.callBarButton}
                onClick={() => {
                  const row = dialling;
                  setDialling(null);
                  if (row) open(row.lead_id, "call");
                }}
              >
                <PhoneCall size={18} aria-hidden="true" />
                {inApp ? IN_APP_CALL : "Call now"}
              </button>
              <InAppCallHint />
            </div>
          </ActionSheet>
          <ReadyParts parts={TAPPED} />
          {holding ? (
            <LeadActions
              key={holding.lead_id}
              row={holding}
              canManage={can}
              onClose={() => setHolding(null)}
              onCall={(row) => open(row.lead_id, "call")}
              onMessage={(row) => open(row.lead_id, "message")}
              onOpen={(leadId) => open(leadId)}
              onChanged={refresh}
            />
          ) : null}
          <StartWhenAsked
            asked={startAsked}
            served={startServed}
            onServed={setStartServed}
            onStart={() => void callToCall()}
          />
          {shared ? (
            <AddLeadDialog
              key={`shared-${hash}`}
              open={!sharedDone}
              canManage={can}
              initial={shared}
              onClose={closeShared}
              onAdded={(leadId) => {
                closeShared();
                refresh();
                setOpenLead(leadId);
              }}
            />
          ) : null}
          {blankAsked ? (
            <AddLeadDialog
              key="blank-asked"
              open
              canManage={can}
              onClose={() => setBlankAsked(false)}
              onAdded={(leadId) => {
                setBlankAsked(false);
                refresh();
                setOpenLead(leadId);
              }}
            />
          ) : null}
          {unknownLead ? (
            <AddLeadDialog
              key={`unknown-${unknownLead}`}
              open
              canManage={can}
              initial={{ name: "", phone: unknownLead, email: "", note: "" }}
              initialNote="A work call on your phone. Add their name, then add the lead."
              onClose={() => setUnknownLead(null)}
              onAdded={(leadId) => {
                void forgetUnknown(unknownLead);
                setUnknownLead(null);
                refresh();
                setOpenLead(leadId);
              }}
            />
          ) : null}
          {adding ? (
            <AddLeadDialog
              key={`adding-${rounds.adding}`}
              open={adding}
              canManage={can}
              onClose={() => setAdding(false)}
              onAdded={(leadId) => {
                setAdding(false);
                refresh();
                setOpenLead(leadId);
              }}
            />
          ) : null}
          {/* The Android app's download: never in the iPhone app. */}
          {apps && !iPhone ? (
            <PhoneAppDialog
              key={`apps-${rounds.apps}`}
              open={apps}
              onClose={() => setApps(false)}
            />
          ) : null}
          {menu ? (
            <AddLeadsMenu
              key={`menu-${rounds.menu}`}
              open={menu}
              canManage={can}
              onClose={() => setMenu(false)}
              onPick={(way: AddWay) => {
                setMenu(false);
                if (way === "type") begin("adding", setAdding);
                else if (way === "file") begin("importing", setImporting);
                else if (way === "sources") {
                  leavingOverlay();
                  if (view === "sources") return;
                  go("sources");
                } else
                  askContacts(
                    (people) => {
                      setPicks(people);
                      begin("contacts", setContacts);
                    },
                    // Nothing opened: say so, with the form to type it open.
                    () => {
                      notify({
                        id: "contacts-silent",
                        tone: "info",
                        title: CONTACTS_SILENT,
                      });
                      begin("adding", setAdding);
                    },
                  );
              }}
            />
          ) : null}
          {contacts ? (
            <ContactsDialog
              key={`contacts-${rounds.contacts}`}
              open={contacts}
              picked={picks}
              canManage={can}
              onClose={() => setContacts(false)}
              onDone={refresh}
            />
          ) : null}
          {importing ? (
            <ImportDialog
              key={`importing-${rounds.importing}`}
              open={importing}
              canManage={can}
              pasted={pastedRows}
              google={googleImport}
              onClose={() => {
                setImporting(false);
                setGoogleImport(false);
                setPastedRows(null);
                // Arrived from Settings: Import doesn't open again on a refresh.
                if (new URLSearchParams(window.location.search).has("import")) {
                  const next = new URLSearchParams(window.location.search);
                  next.delete("import");
                  const query = next.toString();
                  window.history.replaceState(
                    window.history.state,
                    "",
                    `${window.location.pathname}${query ? `?${query}` : ""}`,
                  );
                }
              }}
              onDone={refresh}
              onLanded={(landed) =>
                pickWork({
                  side: landed,
                  view: "to_call",
                  when: null,
                  step: null,
                })
              }
            />
          ) : null}
        </DrawnAt.Provider>
      </MessageSetup.Provider>
    </AcquisitionShell>
  );
}
