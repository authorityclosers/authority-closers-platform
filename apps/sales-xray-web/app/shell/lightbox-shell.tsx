"use client";

import {
  Archive,
  AudioLines,
  BarChart3,
  Bell,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Contact,
  GraduationCap,
  LineChart,
  Megaphone,
  ScanEye,
  Layers,
  LayoutGrid,
  LifeBuoy,
  LogIn,
  MessagesSquare,
  PanelLeftClose,
  PanelLeftOpen,
  PhoneCall,
  Plug,
  Plus,
  Rows3,
  Search,
  Settings,
  Store,
  MapPinned,
  UserPlus,
  ListPlus,
  ListTodo,
  Banknote,
  NotebookPen,
  PhoneOutgoing,
  Send,
  TrendingUp,
  MessageCircleQuestion,
  MailPlus,
  UserRound,
  Users,
  UsersRound,
  Tag,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import {
  createContext,
  Fragment,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from "react";

import { useBranding } from "./branding-store";
import { AddSheet } from "./add-sheet";
import { AskBarTools } from "../ask-dipak/ask-bar-tools";
import { useBrainOn } from "../ask-dipak/brain-on";
import { AskDipakLockup } from "../ask-dipak/lockup";
import { searchTogether, warmLeadsSearch } from "./search-together";
import { useAppRouter } from "./app-router";
import { tabAgain } from "./tab-again";
import { useShellProfile } from "./profile-store";
import { storyHref, type Allowance } from "../acquisition-client";
import { CALLS_PATH, callIdFromPath, storyPath } from "../analysis-routes";
import { CALLS_PAGE_NAME } from "../calls-page-name";
import { callDate, callTone, submissionState } from "../call-status";
import { CALL_LABEL_EVENT, type CallLabelChange } from "../call-label-client";
import {
  ownerLabel,
  ownsCall,
  requestWorkspace,
  SELECT_WORKSPACE_EVENT,
} from "../call-ownership";
import { RecentCallItem } from "./recent-call-item";
import { newCallHref } from "../new-call-navigation";
import { plainPath } from "../plain-path";
import { displayName as withCapitals } from "../display-name";
import { ProfileMenu } from "../profile-menu";
import { helloLine } from "../dashboard/hello-line";
import { profileDetails } from "../settings/profile-details-client";
import { SettingsDialogHost } from "../settings-dialog";
import { dismissNotice, NoticeDock, notify } from "../notice-center";
import { OFFLINE_NOTICE } from "./offline-watch";
import {
  movedNotice,
  moveToWorkspace,
  movingNotice,
  stopWaiting,
  whenOnline,
} from "../select-workspace";
import { opensInPlace } from "../settings-open";
import {
  useWorkspaceAccess,
  WorkspaceAccessContext,
} from "../workspace-access";
import { BrandLockup } from "./brand-lockup";
import { phoneTabFor, shellActiveFor, type PhoneTab } from "./phone-nav";
import {
  AskDipakGlyph,
  GrowthGlyph,
  HomeGlyph,
  ReportsGlyph,
} from "./nav-glyphs";
import { RailTip } from "./rail-tip";
import {
  PREFETCH_PLACES,
  usePlacePrefetch,
  useHoverPrefetch,
} from "./route-prefetch";
import { ScreenLink } from "./screen-link";
import { warmKept } from "./kept-data";
import { CompanyName } from "./company-name";
import { DesktopLink } from "./desktop-link";
import { useComputerWindow } from "./computer-window";
import { KeptTabs } from "./kept-tabs";
import {
  useGlide,
  useScreenHeld,
  useScreenMotion,
  useTappedPlace,
} from "./screen-transition";
import {
  ALL_LEADS_HREF,
  areaFor,
  pageHere,
  rowPlaceFor,
  sidebarAreas,
} from "./sidebar-areas";
import { CAMPAIGNS_HREF, TRACKING_HREF } from "../campaigns/campaigns-href";
import { LEAKAGE_HREF, LeakyPipe } from "../leakage/leaky-pipe";
import { useMapDoor } from "../map/map-door";
import { MAP_HREF } from "../map/map-href";
import { MARKET_HREF, useMarketOn } from "../market/market-on";
import { can } from "../organisation/roles";
import { identityOf, warmCallsList } from "../calls-cache";
import { readyForAhead, useReadAhead } from "./ahead";
import { readyOutline, RouteLoading } from "./route-loading";
import {
  claimShell,
  releaseShell,
  shownClaim,
  type ShellClaim,
  type ShellClaims,
} from "./shell-claims";
import { SectionBoundary } from "../ui/section-boundary";
import {
  readAllowance,
  readCallSummary,
  readRecentCalls,
  type CallSummary,
} from "../dashboard/dashboard-data";
import {
  getShellState,
  markSidebar,
  OPEN_ADD_EVENT,
  OPEN_SWITCHER_EVENT,
  recentCallsForContext,
  RECENTS_CHANGED_EVENT,
  type ShellRecentCall,
  updateShellState,
} from "./shell-store";
import { ThemeToggle } from "./theme-toggle";
import { useTabName } from "./use-tab-name";
import type { CalmViewer } from "./calm/calm-areas";
import { CalmSidebar } from "./calm/calm-sidebar";
import { useDesktopUi } from "./calm/desktop-ui";
import { recentCommands } from "./calm/recent-commands";
import { useRecents } from "./calm/recents";
import { GuestSwitcher, WorkspaceSwitcher } from "./workspace-switcher";
import { NEW_COMPANY_PATH } from "../welcome/setup-state";
import { WorkspacePicker, WorkspaceTile } from "./workspace-picker";
import { Sheet } from "../ui/sheet";
import { allowEarlyConversationReads, dropEarlyReads } from "../early-reads";
import { movedAccess } from "../last-access";
import { announceWorkspaceChange, justArrived } from "../workspace-change";
import { dropInvite, refreshInvites, useInvites } from "./invites-store";
import {
  acceptInvite,
  OrgApiError,
  type PendingInvite,
} from "../organisation/organisation-api";
import { accountInitials } from "./account-initials";
import { useCutWords } from "./cut-words";
import { keepRoom } from "./kept-rooms";
import { useQuiet } from "./quiet";
import { LayoutSync } from "./layout-choice/layout-choice";
import { useReportWaiting } from "../bug-report/open";
import { LocalSettingsButton } from "../live-data-banner";
import { AccountAvatarImage } from "../speaker-avatar";
import { useTestCompanies } from "../companies/my-companies";
import { TestMark } from "../welcome/start/test-mark";
import { afterFirstPaint } from "./after-first-paint";
import { FrameReads } from "./frame-reads";
import { useShellUpdates } from "./updates-store";
import { UpdatesBell, openNotification } from "./updates-bell";
import { UpdateNotices } from "./update-notices";
import {
  isRelativeUpdateHref,
  type UpdateNotification,
} from "./updates-client";
import { ChatAlerts } from "../chats/chat-alerts";
import { ChatsTabIcon, useWaitingChats } from "../chats/chats-badge";
import type { Command } from "../ui/command-bar";
import { useRegisteredCommands } from "../ui/command-registry";
import { handOverLead } from "../leads/lead-handoff";
import { useLeadOpener } from "../leads/lead-opener";
import { leavingOverlay } from "../ui/back-close";
import { leaveTo } from "./leave-to";
import { UPDATES_HREF, UpdatesHost } from "../updates/updates-host";
import { pagePlaceOf } from "./page-place";
import { DeskBack, DeskName, PhoneLead } from "./phone-lead";
import { plainTap } from "./step-back";
import { haptic, tick } from "../ui/haptics";
import { useLoadDeadline } from "../ui/didnt-load";
import { late } from "../ui/late";
import { inNextFrame, watchSizes } from "../ui/on-resize";
import { DueSoonWatch } from "../leads/due-soon";
import { PushKeeper } from "./push-keeper";
import { AfterCallGuard } from "./after-call-guard";
import { UploadsBlockedBanner } from "./uploads-blocked";
import { MissedAlert } from "./missed-alert";
import { UploadReask } from "./upload-reask";
import { LeadsTabIcon, useLeadsBadgeWords } from "../leads/leads-badge";
import { ReviewBarChip, ReviewRailLink } from "../review/review-badge";
import {
  cancelSwitch,
  finishSwitch,
  markSwitchFeedback,
  markSwitchStart,
} from "./switch-timing";
import styles from "./lightbox-shell.module.css";

export type LightboxShellProps = {
  children: ReactNode;
  authenticated: boolean;
  /** The session is still being confirmed: show placeholders, never guest labels. */
  loading?: boolean;
  homeHref?: string;
  active?:
    | "dashboard"
    | "leads"
    | "chats"
    | "analyse"
    | "calls"
    | "account"
    | "organisation"
    | "prospects"
    | "coaching"
    | "growth"
    | "ask"
    | "insights"
    | "review";
  compactBusy?: boolean;
  mobileFit?: boolean;
  /**
   * Phones: the page takes the whole screen, without the top bar or the tab
   * bar (an open chat; owner, 22 Oct 2026). Its own header leads back.
   */
  immersive?: boolean;
  welcome?: boolean;
  heroStage?: "welcome" | "ready" | "processing" | "attention";
  /**
   * Names the page in the top bar when the content knows better than the
   * route, e.g. "Report" while a call's report is open.
   */
  pageName?: string;
  /**
   * One step up, while a view inside a tab is on its way (Leads' Tasks): its
   * name and Back stand in the bar from the first paint. The page then says
   * its own (phone-head.ts).
   */
  pageUp?: string;
  /** Kept for API compatibility; the shell shows no greeting banner. */
  displayName?: string | null;
  /** Label the explicit local review fixture without implying a real job. */
  previewHero?: boolean;
  /** A verified session allowance; the meter stays hidden without one. */
  allowance?: Allowance | null;
};

type PageHeading = { title: string; description?: string };

// Compact, truthful page headings. No greeting, slogan or estimated duration.
function pageHeading(
  stage: LightboxShellProps["heroStage"],
  previewHero: boolean,
): PageHeading | null {
  // The page itself says the rest, once.
  if (stage === "ready") return { title: "Ready to analyse" };
  if (stage === "processing")
    return previewHero
      ? {
          title: "Example processing state",
          description:
            "A read-only preview of how your call moves from upload to report.",
        }
      : // Short enough for a phone's bar; the panel says "Analysing your call".
        { title: "Analysing" };
  // The panel names what happened (failed, paused, needs attention).
  if (stage === "attention") return { title: "Your call" };
  if (stage === "welcome") return { title: "New analysis" };
  return null;
}

function resolvePageTitle(
  active: LightboxShellProps["active"],
  heading: PageHeading | null,
  pageName?: string,
): string | null {
  if (pageName) return pageName;
  if (active === "dashboard") return "Home";
  if (heading) return heading.title;
  // The page says what its tab says (calls-page-name.ts).
  if (active === "calls") return CALLS_PAGE_NAME;
  if (active === "leads") return "Leads";
  if (active === "chats") return "Chats";
  if (active === "prospects") return "Prospects";
  if (active === "coaching") return "Coaching";
  if (active === "account") return "Account";
  if (active === "organisation") return "Organisation";
  if (active === "insights") return "Insights";
  if (active === "review") return "Review";
  // The studio names its stage once it loads; until then (and while a route
  // loads) the bar already says where you are, so nothing swaps in later.
  if (active === "analyse") return "New analysis";
  return null;
}

const inReports = (pathname: string | null) =>
  pathname === "/reports" || Boolean(pathname?.startsWith("/reports/"));
const inSettings = (pathname: string | null) =>
  pathname === "/settings" || (pathname?.startsWith("/settings/") ?? false);

const subscribeNothing = () => () => {};
/** Recents on its way: a bar for each call, none as long as the next. */
const RECENT_WAIT = [62, 44, 72, 54, 66];

// A rail icon's name for text readers and tests. Hidden inline, so it stays
// hidden even when the page draws before its stylesheet (dev recompiles);
// the visible label floats above every layer on hover or focus (rail-tip.tsx).
/** New analysis, as a computer's sidebar and top bar name it (IA-fix R11). */
const UPLOAD_CALLS = "Upload calls";
// A tapped workspace (owner bug #17): its tick shows before the list closes,
// and the new workspace lands once the list has slid away (or later, when the
// server takes longer), never in the middle of the motion.
const SWITCH_TICK_MS = 140;
const SWITCH_LAND_MS = 320;
/** A change that takes longer than this says so. */
const SWITCH_SLOW_MS = 3500;
/**
 * Add lead (about 1,000 lines with the pipelines it reads) loads when it is
 * first wanted, not with every page (launch readiness, 23 Oct 2026); opening
 * + or choosing "Add lead" fetches it first, so the form still opens at once.
 */
// Out of the start: each loads once the page is quiet, or when first opened
// (orchestrator, 24 Oct 2026: mid-tier phones took ~4.7 s to show Home).
const BugReportHost = late(() =>
  import("../bug-report/bug-report-sheet").then(
    (module) => module.BugReportHost,
  ),
);
const FeedbackHost = late(() =>
  import("../feedback/feedback-prompt").then((module) => module.FeedbackHost),
);
const SettingsMenu = late(() =>
  import("./settings-menu").then((module) => module.SettingsMenu),
);
const CommandBar = late(() =>
  import("../ui/command-bar").then((module) => module.CommandBar),
);

const loadCaptureDialogs = () => import("../leads/capture-dialogs");
const AddLeadDialog = late(() =>
  loadCaptureDialogs().then((module) => module.AddLeadDialog),
);
const loadAddTask = () => import("../leads/add-task-sheet");
const AddTaskSheet = late(() =>
  loadAddTask().then((module) => module.AddTaskSheet),
);

const RAIL_NAME_STYLE: CSSProperties = {
  position: "absolute",
  width: 1,
  height: 1,
  margin: -1,
  padding: 0,
  border: 0,
  overflow: "hidden",
  clipPath: "inset(50%)",
  whiteSpace: "nowrap",
};

// Apple keyboards show ⌘; everyone else presses Ctrl (the server assumes Ctrl).
const shortcutLabel = () =>
  /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)
    ? "⌘K"
    : "Ctrl K";

/** The Calls list, where a report's back link returns. */
const CALLS_HREF = "/analysis/calls";

function LightboxShellFrame({
  children,
  authenticated,
  homeHref = "/",
  active = "analyse",
  compactBusy = false,
  mobileFit = false,
  immersive = false,
  welcome = false,
  heroStage,
  pageName,
  pageUp,
  previewHero = false,
  allowance = null,
  displayName = null,
  loading = false,
}: LightboxShellProps) {
  const access = useWorkspaceAccess();
  // The calm desktop (desktop_calm, BUILD-PLAN S1a): true only at 900 px and
  // wider with the switch on, so a phone always draws today's shell.
  const calm = useDesktopUi();
  const cached = getShellState();
  // Until the server answers, the session is unknown: keep the signed-in
  // frame with placeholders instead of flashing guest labels.
  const sessionPending =
    access !== null &&
    (access.status === "loading" || access.authenticated === null);
  const accountKey = access?.context
    ? JSON.stringify([access.context.personId, access.context.sessionId])
    : null;
  const [savedCollapsed, setCollapsed] = useState(cached.collapsed);
  // The server cannot read the saved sidebar state: match it while
  // hydrating, then apply the saved state (no hydration mismatch).
  const hydrated = useSyncExternalStore(
    subscribeNothing,
    () => true,
    () => false,
  );
  const collapsed = hydrated && savedCollapsed;
  const shortcut = useSyncExternalStore(
    subscribeNothing,
    shortcutLabel,
    () => "Ctrl K",
  );
  const [, setCounts] = useState<CallSummary | null>(cached.counts);
  const workspaces = access?.workspaces ?? [];
  const workspacesSettled = access?.status === "ready";
  const [workspaceReloadPending, setWorkspaceReloadPending] = useState(false);
  // A tapped workspace, shown at once while the switch is on its way (the ref
  // holds it between a tap and the next render, so two quick taps switch once).
  const [switchingTo, setSwitchingTo] = useState<string | null>(null);
  const switching = useRef<string | null>(null);
  // False once this frame unmounts: a switch whose answer (or landing wait)
  // comes back after that changes nothing (release PR 631, 17 Nov 2026: a
  // switch resumed after its test page was gone, and React found no window).
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // This frame mounted as a switch landed: its page settles in gently.
  const [arrived] = useState(() => justArrived());
  // The confirmed server context owns selection across mounts and sessions.
  const effectiveTenantId = access?.context?.tenantId ?? null;
  const salesXrayEnabled =
    workspaces.find((workspace) => workspace.tenant_id === effectiveTenantId)
      ?.sales_xray_enabled !== false;
  const recentContextKey =
    authenticated &&
    salesXrayEnabled &&
    !workspaceReloadPending &&
    access?.context &&
    effectiveTenantId
      ? identityOf(access.context)
      : null;
  // What each screen showed last comes from this device as soon as the app
  // knows who is here (kept-data.ts).
  useEffect(() => {
    void warmKept(recentContextKey);
  }, [recentContextKey]);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  useEffect(() => {
    const open = () => setSwitcherOpen(true);
    window.addEventListener(OPEN_SWITCHER_EVENT, open);
    return () => window.removeEventListener(OPEN_SWITCHER_EVENT, open);
  }, []);
  // The gear opens the account card; the card opens settings sections.
  const [accountCardOpen, setAccountCardOpen] = useState(false);
  const [accountView, setAccountView] = useState<"main" | "news">("main");
  const closeAccountCard = useCallback(() => setAccountCardOpen(false), []);
  // Phones: the tab bar's + opens Add (a lead or a call), and Add lead its
  // quick form over the current screen (owner, 22 Oct). Each opening of the
  // form is a new round, so it always starts empty.
  const [addOpen, setAddOpen] = useState(false);
  // A page's own + (the Leads header on a computer) opens this same sheet.
  useEffect(() => {
    const open = () => setAddOpen(true);
    window.addEventListener(OPEN_ADD_EVENT, open);
    return () => window.removeEventListener(OPEN_ADD_EVENT, open);
  }, []);
  const [leadForm, setLeadForm] = useState({ open: false, round: 0 });
  // The + sheet's Add task (owner order, 30 Oct 2026, fix 4): a new form each time.
  const [taskForm, setTaskForm] = useState({ open: false, round: 0 });
  const router = useAppRouter();
  const accountAnchorRef = useRef<HTMLElement | null>(null);
  const railRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const updates = useShellUpdates(
    authenticated,
    process.env.NODE_ENV !== "test",
  );
  const unseenNews = updates.unseen_count;
  const { markRead } = updates;
  const updatesContextKey =
    authenticated && access?.authenticated === true ? recentContextKey : null;
  const openNews = useCallback((anchor: HTMLElement | null = null) => {
    accountAnchorRef.current = anchor;
    setAccountView("news");
    setAccountCardOpen(true);
  }, []);
  // A notice's or the bell's page opens in the app, never with a reload (QA
  // robot 18bb2450 and 95abddab, 3 Nov 2026: "… is your lead now · Open lead"
  // left the screen blank for a second on a slow network, then it jumped).
  const navigateEvent = useCallback(
    (href: string) => {
      if (!isRelativeUpdateHref(href)) return;
      // A line about a call opens the call as its story.
      const call = callIdFromPath(href);
      leaveTo(call ? storyPath(call) : href, router);
    },
    [router],
  );
  // The bell's line of a new version opens App updates (24 Dec 2026).
  const openUpdates = useCallback(
    () => navigateEvent(UPDATES_HREF),
    [navigateEvent],
  );
  useComputerWindow(
    updatesContextKey ? updates.unread_count : 0,
    navigateEvent,
  );
  const openEvent = useCallback(
    async (entry: UpdateNotification) =>
      openNotification(entry, navigateEvent, markRead),
    [markRead, navigateEvent],
  );
  const bell = updatesContextKey ? (
    <UpdatesBell
      key={updatesContextKey}
      notifications={updates.notifications}
      unreadCount={updates.unread_count}
      status={updates.notifications_status}
      openNews={openUpdates}
      openEvent={openEvent}
      markRead={markRead}
      retry={updates.refresh}
    />
  ) : null;
  const profile = useShellProfile(
    authenticated,
    process.env.NODE_ENV !== "test",
    true,
    true,
  );
  // Your own name with capitals too (owner, 22 Oct).
  const profileName = profile?.name?.trim() ? withCapitals(profile.name) : null;
  const [recentCalls, setRecentCalls] = useState(() =>
    recentCallsForContext(cached, recentContextKey),
  );
  const [recentCallsContextKey, setRecentCallsContextKey] = useState(
    cached.recentCallsContextKey,
  );
  const [recentsOpen, setRecentsOpen] = useState(cached.recentsOpen);

  const switcherRef = useRef<HTMLDivElement>(null);
  const accountHref = authenticated ? "/account" : "/login";
  const accountLabel = authenticated ? "Account" : "Profile & account";
  const visibleHero = heroStage ?? (welcome ? "welcome" : undefined);
  const heading = compactBusy ? null : pageHeading(visibleHero, previewHero);
  const pathname = usePathname();
  // The page before this one, so a report's back link can return to the
  // Calls list as it was (its search, filters and place) instead of a fresh
  // copy; a report opened from a link or a notification has none.
  const pathTrail = useRef<{ before: string | null; now: string | null }>({
    before: null,
    now: null,
  });
  useEffect(() => {
    if (pathTrail.current.now === pathname) return;
    pathTrail.current = { before: pathTrail.current.now, now: pathname };
  }, [pathname]);
  // Moving between places animates the page area; the places one tap away
  // are made ready while the app is quiet (owner, 20 Oct).
  const pageRef = useRef<HTMLElement | null>(null);
  const pageSlotRef = useRef<HTMLDivElement | null>(null);
  const standIn = useScreenMotion(pageRef, pathname);
  const tapped = useTappedPlace(pathname);
  // While a tapped place's outline stands in, the rail, tab bar and title
  // already show that place, so their highlight glides with the move.
  const shownPath = standIn ?? pathname;
  // What the page slot shows its outline for: a tapped place, or this page
  // while a tapped workspace loads.
  const outline = standIn ?? (switchingTo ? pathname : null);
  // A tapped workspace's outline is its own: Personal has no team.
  const outlineAccess = useMemo(
    () =>
      access?.context && switchingTo
        ? {
            ...access,
            status: "loading" as const,
            context: { ...access.context, tenantId: switchingTo },
          }
        : access,
    [access, switchingTo],
  );
  const place = shellActiveFor(shownPath, active);
  const rowPlace = rowPlaceFor(place, shownPath);
  // Reports has its own row in the sidebar; elsewhere it belongs to Home.
  const reportsHere = inReports(shownPath);
  // The sidebar's ribbon lights the area this place belongs to (none for
  // Account), and the panel lists that area's pages: with the click, not the
  // press, so a pressed row is still there for its click. Until then it is the
  // list the press found, which may already be ahead of the page on screen.
  const litArea = areaFor(place, reportsHere);
  const held = useScreenHeld();
  const [foundArea, setFoundArea] = useState(litArea);
  if (!held && foundArea !== litArea) setFoundArea(litArea);
  const listArea = held ? foundArea : litArea;
  // Every Settings page says Settings, even while its section loads.
  const pageTitle = resolvePageTitle(
    place,
    heading,
    pageName ?? (inSettings(shownPath) ? "Settings" : undefined),
  );
  const phoneTab = phoneTabFor(shownPath, active);
  // The pressed tab lights with the press, before its screen is drawn.
  const tappedTab = tapped ? phoneTabFor(tapped, undefined) : null;
  // A lead opened from Calls keeps Calls lit over it, as its Back goes there
  // (Redmi QA batch 6, 13 Nov 2026: Leads lit); the page's own tab is Leads.
  const opener = useLeadOpener();
  const litTab =
    tappedTab ??
    (opener && phoneTab === "leads"
      ? phoneTabFor(opener.path, active)
      : phoneTab);
  // Phones: the large title shrinks once the page scrolls and the bar's
  // hairline appears, as iOS does. The bar keeps its height, so nothing
  // under it moves; an attribute, not state, so scrolling never re-renders.
  const shellRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const shell = shellRef.current;
    if (!shell) return;
    shell.removeAttribute("data-scrolled");
    const onScroll = (event: Event) => {
      const target = event.target;
      const top =
        target === document
          ? window.scrollY
          : target instanceof HTMLElement && target.matches(".studio-main")
            ? target.scrollTop
            : null;
      if (top !== null) shell.toggleAttribute("data-scrolled", top > 8);
    };
    document.addEventListener("scroll", onScroll, {
      capture: true,
      passive: true,
    });
    return () =>
      document.removeEventListener("scroll", onScroll, { capture: true });
  }, [pathname]);
  // A light tap in the hand when the phone's tab changes, as iOS does.
  const tapTab = (tab: PhoneTab) => () => {
    if (tab !== litTab) tick();
    // Its place is on screen: back to its start (Leads: the list, N1), also
    // while the lead's opener is lit over it.
    if (tab === phoneTab) tabAgain(tab);
  };
  // Phones call the dashboard Home, as its tab does (owner, 17 Oct).
  const barTitle = place === "dashboard" && !pageName ? "Home" : pageTitle;
  useTabName(
    authenticated ? (pagePlaceOf(shownPath)?.title ?? barTitle ?? null) : null,
  );
  // The selected capsule glides to the new place, on the rail and the tabs.
  const tabBarRef = useRef<HTMLElement | null>(null);
  // At large text a tab's name takes two lines and the bar grows: pages keep
  // clear of its real height (the test robot, 2 Nov 2026: "Ask DipakReports").
  useEffect(() => {
    const bar = tabBarRef.current;
    if (!bar) return;
    const root = document.documentElement;
    // The phone's safe area at the bottom: pages add it to the bar's room
    // themselves, so the room leaves it out.
    const safeBottom = () => {
      const probe = document.createElement("div");
      probe.style.cssText =
        "position:fixed;bottom:0;height:0;visibility:hidden;padding-bottom:env(safe-area-inset-bottom,0px)";
      document.body.appendChild(probe);
      const value = parseFloat(getComputedStyle(probe).paddingBottom) || 0;
      probe.remove();
      return value;
    };
    const publish = () => {
      const rect = bar.getBoundingClientRect();
      // No bar on this screen (a computer's rail): the token's own value.
      if (!rect.height) {
        root.style.removeProperty("--lx-bottom-nav-h");
        return;
      }
      // The room the bar really takes from the bottom edge, whatever its
      // look: the floating capsule (62 px, 16 px up) or the flat bar on the
      // edge (64 px). Measured, never assumed: the lead sheet stopped 16 px
      // above the flat bar and showed the list there (Leads 2, 8 Nov 2026).
      // With the keyboard open, or a phone on its side, the bar stands at the
      // page's end instead and takes nothing from the edge.
      const room =
        getComputedStyle(bar).position === "fixed"
          ? Math.ceil(window.innerHeight - rect.top - safeBottom())
          : 0;
      root.style.setProperty("--lx-bottom-nav-h", `${room}px`);
    };
    publish();
    // The room moves every page's end: said in the next frame, never inside
    // the one that measured it.
    const watch = watchSizes(publish);
    watch?.observe(bar);
    // The keyboard or a turn of the phone moves the bar without resizing it.
    const turned = inNextFrame(publish);
    window.addEventListener("resize", turned.ask);
    return () => {
      watch?.disconnect();
      window.removeEventListener("resize", turned.ask);
      turned.cancel();
      root.style.removeProperty("--lx-bottom-nav-h");
    };
  }, []);
  // The phone's top bar as tall as it really is (large text makes it grow):
  // a page's own sticky row stands right under it, never beneath it.
  const topBarRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const bar = topBarRef.current;
    if (!bar) return;
    const root = document.documentElement;
    const publish = () => {
      const height = Math.ceil(bar.getBoundingClientRect().height);
      if (height) root.style.setProperty("--sx-phone-bar-h", `${height}px`);
      else root.style.removeProperty("--sx-phone-bar-h");
    };
    publish();
    const watch = watchSizes(publish);
    watch?.observe(bar);
    return () => {
      watch?.disconnect();
      root.style.removeProperty("--sx-phone-bar-h");
    };
  }, []);
  useGlide(railRef, `.${styles.areaActive} .${styles.railPill}`, litArea);
  useGlide(tabBarRef, `[aria-current="page"] .${styles.tabPill}`, litTab);
  // ...and, once quiet, those places' outlines, and the calls list Home and
  // Calls open with.
  usePlacePrefetch(authenticated && !loading, () => {
    PREFETCH_PLACES.forEach(readyOutline);
    void warmCallsList(recentContextKey);
    readyForAhead(recentContextKey);
  });
  const role = workspaces.find(
    (workspace) =>
      workspace.tenant_id === effectiveTenantId &&
      workspace.kind === "organisation",
  )?.role;
  useReadAhead(authenticated && !loading ? recentContextKey : null, role);
  useHoverPrefetch(authenticated, readyOutline);
  useCutWords();

  const toggleCollapsed = () => {
    const next = !collapsed;
    setCollapsed(next);
    updateShellState({ collapsed: next });
    markSidebar(next);
    try {
      localStorage.setItem("sx.sidebar.collapsed", String(next));
    } catch {}
  };

  // "[" shows or hides the panel on a computer, as in Linear (Ctrl B is the
  // bug reporter's), unless someone is typing or a dialog is open.
  const toggleLatest = useRef(toggleCollapsed);
  useEffect(() => {
    toggleLatest.current = toggleCollapsed;
  });
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "[" || event.defaultPrevented) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (
        target?.closest(
          'input, textarea, select, [contenteditable]:not([contenteditable="false"]), dialog[open], [role="dialog"]',
        )
      )
        return;
      if (!window.matchMedia("(min-width: 900px)").matches) return;
      event.preventDefault();
      toggleLatest.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Ctrl K or ⌘K opens the command bar from anywhere (slice 9 of the new
  // map): places, actions, settings, leads and calls in one search.
  const [commandOpen, setCommandOpen] = useState(false);
  // Search's lead reader starts loading as search opens, not on the first
  // letters (Redmi QA on production, 10 Nov 2026: 3-4 s of "Looking...").
  useEffect(() => {
    if (commandOpen) warmLeadsSearch();
  }, [commandOpen]);
  const quiet = useQuiet();
  // Report a problem before the reporter loaded: load it now.
  const reportWaiting = useReportWaiting();
  const signedIn = authenticated && !loading;
  useEffect(() => {
    if (!signedIn) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [signedIn]);

  // Recents refetch when a call is created or finishes, and when the tab
  // comes back into view.
  const [recentsNudge, setRecentsNudge] = useState(0);
  // Whose list didn't load: that is not "No calls here yet".
  const [recentsFailed, setRecentsFailed] = useState<string | null>(null);
  const [recentsAttempt, setRecentsAttempt] = useState(0);
  useEffect(() => {
    const nudge = () => setRecentsNudge((count) => count + 1);
    const onVisible = () => {
      if (document.visibilityState === "visible") nudge();
    };
    window.addEventListener(RECENTS_CHANGED_EVENT, nudge);
    window.addEventListener("focus", nudge);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener(RECENTS_CHANGED_EVENT, nudge);
      window.removeEventListener("focus", nudge);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  useEffect(() => {
    if (
      !authenticated ||
      recentContextKey === null ||
      process.env.NODE_ENV === "test"
    ) {
      updateShellState({
        recentCalls: [],
        recentCallsContextKey: null,
        recentFetchedAt: null,
      });
      return;
    }
    const cached = getShellState();
    const sameContext = cached.recentCallsContextKey === recentContextKey;
    if (
      sameContext &&
      cached.recentFetchedAt !== null &&
      Date.now() - cached.recentFetchedAt < (recentsNudge ? 3_000 : 60_000)
    ) {
      return;
    }
    const controller = new AbortController();
    // Keep the list on screen while refreshing the same account's Recents.
    if (!sameContext)
      updateShellState({
        recentCalls: [],
        recentCallsContextKey: null,
        recentFetchedAt: null,
      });
    // After the page's first paint (the page's own reads go first).
    const cancel = afterFirstPaint(() =>
      readRecentCalls(controller.signal, 5, true)
        .then((submissions) => {
          if (controller.signal.aborted) return;
          const mapped = submissions.map((call) => ({
            id: call.id,
            name: call.label?.displayName ?? "Untitled call",
            revision: call.label?.revision ?? 0,
            date: callDate(call.createdAt),
            tone: callTone(call),
            status: submissionState(call),
            ...(call.owner ? { owner: call.owner } : {}),
          }));
          setRecentCalls(mapped);
          setRecentCallsContextKey(recentContextKey);
          setRecentsFailed(null);
          updateShellState({
            recentCalls: mapped,
            recentCallsContextKey: recentContextKey,
            recentFetchedAt: Date.now(),
          });
        })
        .catch(() => {
          if (controller.signal.aborted) return;
          // What the list showed before stays.
          setRecentsFailed(recentContextKey);
        }),
    );
    return () => {
      cancel();
      controller.abort();
    };
  }, [authenticated, recentContextKey, recentsNudge]);

  // The minutes pill reads the account's own allowance when the page has none.
  const [shellAllowance, setShellAllowance] = useState<{
    key: string | null;
    value: Allowance | null;
  } | null>(() =>
    cached.allowance
      ? { key: cached.allowanceContextKey, value: cached.allowance }
      : null,
  );
  const hasPageAllowance = allowance !== null;
  useEffect(() => {
    if (
      !authenticated ||
      recentContextKey === null ||
      hasPageAllowance ||
      process.env.NODE_ENV === "test"
    )
      return;
    const controller = new AbortController();
    const cancel = afterFirstPaint(() =>
      readAllowance(controller.signal)
        .then((value) => {
          if (controller.signal.aborted) return;
          setShellAllowance({ key: recentContextKey, value });
          updateShellState({
            allowance: value,
            allowanceContextKey: recentContextKey,
          });
        })
        .catch(() => {
          // No minutes in this workspace: settle, so the pill never shimmers on.
          if (!controller.signal.aborted)
            setShellAllowance({ key: recentContextKey, value: null });
        }),
    );
    return () => {
      cancel();
      controller.abort();
    };
  }, [authenticated, recentContextKey, hasPageAllowance, recentsNudge]);

  useEffect(() => {
    if (
      !authenticated ||
      recentContextKey === null ||
      process.env.NODE_ENV === "test"
    ) {
      return;
    }
    const controller = new AbortController();
    const cancel = afterFirstPaint(() =>
      readCallSummary(controller.signal)
        .then((data) => {
          if (controller.signal.aborted) return;
          setCounts(data);
          updateShellState({ counts: data });
        })
        .catch(() => {
          if (controller.signal.aborted) return;
          setCounts(null);
          updateShellState({ counts: null });
        }),
    );
    return () => {
      cancel();
      controller.abort();
    };
  }, [authenticated, recentContextKey]);

  useEffect(() => {
    if (!accountKey || !access?.workspaces) return;
    updateShellState({
      workspaces: [...access.workspaces],
      selectedTenantId: access.context?.tenantId ?? null,
      selectedTenantAccountKey: accountKey,
      fetchedAt: Date.now(),
    });
  }, [accountKey, access?.workspaces, access?.context?.tenantId]);

  useEffect(() => {
    if (!switcherOpen) return;
    const closeOutside = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !switcherRef.current?.contains(event.target)
      ) {
        setSwitcherOpen(false);
      }
    };
    const closeEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        setSwitcherOpen(false);
      }
    };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", closeEscape);
    };
  }, [switcherOpen]);

  // A switch that reloaded into this workspace: how long it took (Admin #17).
  useEffect(() => {
    if (!workspacesSettled || !effectiveTenantId) return;
    const frame = requestAnimationFrame(() => finishSwitch(effectiveTenantId));
    return () => cancelAnimationFrame(frame);
  }, [workspacesSettled, effectiveTenantId]);

  /** True once the page is moving into the workspace. */
  async function handleSelectWorkspace(
    tenantId: string,
    next?: string,
  ): Promise<boolean> {
    if (tenantId === effectiveTenantId) {
      setSwitcherOpen(false);
      if (next) window.location.assign(next);
      return Boolean(next);
    }
    // One switch at a time; the second tap waits for the first.
    if (switching.current) return false;
    switching.current = tenantId;
    // The tap answers at once (owner bug #17: switching "very very fast",
    // with haptic feedback): a haptic, the tick moves to the tapped
    // workspace, the header names it over the page's outline, and the list
    // closes; the workspace then replaces the page in place (no reload).
    const tappedAt = Date.now();
    tick();
    markSwitchStart(tenantId);
    setSwitchingTo(tenantId);
    // A frame gone by then (a test environment torn down) is left alone.
    window.setTimeout(() => {
      if (mounted.current) setSwitcherOpen(false);
    }, SWITCH_TICK_MS);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => markSwitchFeedback()),
    );
    // Nothing read for the old workspace may answer a read for the new one,
    // and the next page reads conversations only once Sales Xray is known on.
    dropEarlyReads();
    allowEarlyConversationReads(false);
    announceWorkspaceChange("leaving");
    const name =
      workspaces.find((item) => item.tenant_id === tenantId)?.name ??
      "The workspace";
    stopWaiting();
    dismissNotice("workspace-switch");
    // Said only when it takes longer than a moment.
    const slow = window.setTimeout(() => {
      if (mounted.current) notify(movingNotice(name));
    }, SWITCH_SLOW_MS);
    const end = await moveToWorkspace(tenantId);
    window.clearTimeout(slow);
    if (mounted.current) dismissNotice("workspace-switch");
    try {
      if (end === "moved") {
        // The next start opens there too, also when this page is gone by now.
        movedAccess(tenantId);
        if (!mounted.current) return false;
        setSwitcherOpen(false);
        setRecentCalls([]);
        setRecentCallsContextKey(null);
        updateShellState({
          selectedTenantId: tenantId,
          selectedTenantAccountKey: accountKey,
          recentCalls: [],
          recentCallsContextKey: null,
          recentFetchedAt: null,
          counts: null,
        });
        const inPlace = next ? undefined : access?.switched;
        if (!inPlace) {
          // A page to open in the new workspace (or no in-place switch
          // here): the next document reads the new context, so no reads
          // start between the change and the load.
          setWorkspaceReloadPending(true);
          if (next) window.location.assign(next);
          else window.location.reload();
          return true;
        }
        const wait = SWITCH_LAND_MS - (Date.now() - tappedAt);
        if (wait > 0)
          await new Promise((resolve) => window.setTimeout(resolve, wait));
        if (!mounted.current) return false;
        // In place: every store forgets the old workspace's answers, then a
        // new round of the app frame shows this one, each screen reading
        // for it afresh.
        announceWorkspaceChange("arrived");
        switching.current = null;
        setSwitchingTo(null);
        inPlace(tenantId);
        return true;
      }
    } catch {}
    if (!mounted.current) return false;
    // Nothing changed: the old workspace comes back, and the corner says so.
    // Unless only its answer was lost: the account is read again.
    announceWorkspaceChange("stayed");
    access?.retry();
    switching.current = null;
    setSwitchingTo(null);
    cancelSwitch();
    haptic("error");
    const again = () => {
      dismissNotice("workspace-switch");
      if (end === "offline") dismissNotice(OFFLINE_NOTICE);
      void handleSelectWorkspace(tenantId, next);
    };
    if (end === "offline") whenOnline(again);
    const said = movedNotice(end === "moved" ? "busy" : end, name, again);
    if (said) notify(said);
    return false;
  }

  // Joining from the menu: accept (one key per invitation, so a retry is
  // safe), then move into the organisation.
  const [joining, setJoining] = useState<string | null>(null);
  const joinKeys = useRef(new Map<string, string>());
  async function joinInvite(invite: PendingInvite) {
    if (joining) return;
    setJoining(invite.inviteId);
    const key = joinKeys.current.get(invite.inviteId) ?? crypto.randomUUID();
    joinKeys.current.set(invite.inviteId, key);
    try {
      const joined = await acceptInvite(invite.inviteId, key);
      dropInvite(invite.inviteId);
      if (await handleSelectWorkspace(joined.tenantId)) return;
    } catch (error) {
      // Used, expired or withdrawn: the list is read again.
      const closed =
        error instanceof OrgApiError && [404, 409].includes(error.status);
      if (closed) refreshInvites();
      notify({
        id: "invite-join",
        tone: "error",
        title: `Couldn’t join ${invite.organisationName}`,
        message:
          error instanceof OrgApiError
            ? error.message
            : "Check your connection and try again.",
        action: closed
          ? undefined
          : { label: "Try again", run: () => void joinInvite(invite) },
      });
    }
    setJoining(null);
  }
  const [workspaceSheetOpen, setWorkspaceSheetOpen] = useState(false);

  // Phones: the avatar in the top bar opens You (there is no More tab).
  function toggleAccountSheet(event: MouseEvent<HTMLElement>) {
    if (!authenticated) return;
    accountAnchorRef.current = event.currentTarget;
    setAccountView("main");
    setAccountCardOpen((open) => !open);
  }

  function openAccount(event: MouseEvent<HTMLAnchorElement>) {
    if (!authenticated && access?.requestAccountSignIn) {
      event.preventDefault();
      access.requestAccountSignIn();
      return;
    }
    // The account card floats over the current screen instead of leaving it.
    if (authenticated && active !== "account" && opensInPlace(event)) {
      event.preventDefault();
      accountAnchorRef.current = event.currentTarget;
      setAccountView("main");
      setAccountCardOpen((open) => !open);
    }
  }

  // Organisation tools appear only while an organisation is selected.
  const inOrganisation = workspaces.some(
    (workspace) =>
      workspace.tenant_id === effectiveTenantId &&
      workspace.kind === "organisation",
  );
  // The company view (Insights) is for the organisation's owners and admins.
  const orgAdmin = workspaces.some(
    (workspace) =>
      workspace.tenant_id === effectiveTenantId &&
      workspace.kind === "organisation" &&
      (workspace.role === "owner" || workspace.role === "admin"),
  );
  // One way into the organisation: its hub, every area a tab (owner, 23 Oct
  // 2026: "if organisation is clicked there should be clearly visible all
  // management options").
  const orgHere = place === "organisation";
  // The sidebar's areas and pages, from one list (sidebar-areas.ts).
  const roleHere = workspaces.find(
    (workspace) => workspace.tenant_id === effectiveTenantId,
  )?.role;
  // What counts everybody's leads is for those who may see the team.
  const teamViewer = inOrganisation && can(roleHere, "team.view");
  const brainOn = useBrainOn();
  const mapOn = useMapDoor();
  const marketOn = useMarketOn();
  const areas = sidebarAreas({
    organisation: inOrganisation,
    team: inOrganisation || orgHere,
    manager: can(roleHere, "team.view"),
    // A Viewer reads the team; setting it up stays with those who manage.
    manages: can(roleHere, "leads.manage"),
    // Plan & billing only for whoever pays (persona QA, 31 Oct 2026).
    billing: can(roleHere, "billing.view"),
    brain: brainOn,
    map: mapOn,
    market: marketOn,
  });
  // Account belongs to no area: the panel keeps Home's pages there.
  const shownArea = areas.find((item) => item.key === listArea) ?? areas[0];
  // One page and nothing under it (Home): the ribbon already names it, so the
  // column holds the pages people go to from there instead of standing empty.
  const listed =
    shownArea.key === "results" ||
    shownArea.pages.length > 1 ||
    Boolean(shownArea.pages[0]?.subs?.length);
  const panelAreas = listed
    ? [shownArea]
    : areas.filter((item) => item.key === "work" || item.key === "results");
  // Every place in the sidebar, pages and sub-places, for the ribbon's
  // prefetch list below.
  const sidebarPlaces = [
    ...new Set(
      areas.flatMap((item) =>
        item.pages.flatMap((page) => [
          page.href,
          ...(page.subs ?? []).map((sub) => sub.href),
        ]),
      ),
    ),
  ];
  const branding = useBranding(inOrganisation, true);
  // Confirmed signed out (not merely unknown yet): nothing personal to show.
  const guest = !authenticated && !sessionPending && !loading;
  // The sample report frames itself as signed in: with nobody here there are
  // no recent calls to wait for.
  const nobody = guest || access?.authenticated === false;
  // Like the updates and allowance reads, off under test (pages count reads).
  const invites = useInvites(
    authenticated && !loading && process.env.NODE_ENV !== "test",
    true,
  );
  // The Leads tab badge reads on the same terms.
  const leadsBadgeLive =
    authenticated && !loading && process.env.NODE_ENV !== "test";
  // Leads' own pollers (its badge, the chats badge, work due soon) only in an
  // organisation: elsewhere every read answered 403, every 20-40 s (Lead OS,
  // 27 Oct 2026, from the bug radar's chats 4xx).
  const leadsLive = leadsBadgeLive && inOrganisation;
  // Each link is named label first, then what waits ("Leads, 3 late"); the
  // badges are hidden from screen readers (the test robot, 31 Oct 2026).
  const workWords = useLeadsBadgeWords(leadsLive, true);
  const leadsWords = useLeadsBadgeWords(leadsLive);
  const waitingChats = useWaitingChats(leadsLive);
  // Signed in but names not fetched yet: placeholders, never a guest-looking
  // "Workspace". A failed fetch settles too, so this cannot shimmer forever.
  const chromePending =
    loading ||
    sessionPending ||
    (authenticated && !workspacesSettled && !profileName && !displayName);
  // Recents show skeleton rows until this account's list has arrived.
  const recentsReady =
    recentContextKey !== null &&
    (recentCallsContextKey === recentContextKey ||
      getShellState().recentCallsContextKey === recentContextKey);
  const recentsPending =
    process.env.NODE_ENV !== "test" &&
    (sessionPending || (authenticated && !recentsReady));
  const recentsLate = useLoadDeadline(
    recentsPending,
    undefined,
    recentsAttempt,
  );
  const shownAllowance =
    allowance ??
    (shellAllowance && shellAllowance.key === recentContextKey
      ? shellAllowance.value
      : null);
  const visibleRecentCalls =
    recentCallsContextKey === recentContextKey &&
    getShellState().recentCallsContextKey === recentContextKey
      ? recentCalls
      : recentCallsForContext(getShellState(), recentContextKey);
  const newAnalysisHref = newCallHref(homeHref);

  // The command bar's results leave from inside its sheet (leave-to.ts).
  const go = useCallback((href: string) => leaveTo(href, router), [router]);
  const openLeadForm = useCallback(() => {
    void loadCaptureDialogs();
    setLeadForm((form) => ({ open: true, round: form.round + 1 }));
  }, []);
  // Add lead and Add task are one tap away while + is open: fetch them then.
  useEffect(() => {
    if (!addOpen) return;
    void loadCaptureDialogs();
    void loadAddTask();
  }, [addOpen]);
  const commands = useMemo<Command[]>(() => {
    const place = (
      label: string,
      href: string,
      icon: ReactNode,
      keywords?: string,
    ): Command => ({
      id: `go:${href}`,
      group: "Go to",
      label,
      keywords,
      icon,
      run: () => go(href),
    });
    const setting = (
      label: string,
      href: string,
      icon: ReactNode,
      hint: string,
    ): Command => ({
      id: `settings:${href}`,
      group: "Settings",
      label,
      hint,
      icon,
      run: () => go(href),
    });
    return [
      place("Home", "/dashboard", <LayoutGrid size={17} />, "dashboard sales"),
      place("Leads", "/leads", <Contact size={17} />, "pipeline stages"),
      ...(inOrganisation
        ? [
            place(
              "Tasks",
              "/leads?tab=tasks",
              <ListTodo size={17} />,
              "to do today reminders",
            ),
          ]
        : []),
      place("Chats", "/chats", <MessagesSquare size={17} />, "whatsapp inbox"),
      place(
        CALLS_PAGE_NAME,
        "/analysis/calls",
        <AudioLines size={17} />,
        "calls recordings",
      ),
      place(
        "Growth",
        "/growth",
        <TrendingUp size={17} />,
        "performance numbers target",
      ),
      place("Coaching", "/coaching", <GraduationCap size={17} />),
      place(
        "Results",
        "/reports",
        <LineChart size={17} />,
        "call reports pipeline numbers lost first response",
      ),
      ...(teamViewer
        ? [
            place(
              "Revenue leakage",
              LEAKAGE_HREF,
              <LeakyPipe size={17} />,
              "money lost leak leaking sales stuck why late calls",
            ),
          ]
        : []),
      ...(inOrganisation && can(roleHere, "leads.manage")
        ? [
            place(
              "Campaigns",
              CAMPAIGNS_HREF,
              <Megaphone size={17} />,
              "ads meta google spend cost per lead marketing connect",
            ),
            place(
              "Is tracking working?",
              TRACKING_HREF,
              <ScanEye size={17} />,
              "pixel conversions api test event website form",
            ),
          ]
        : []),
      ...(mapOn
        ? [
            place(
              "Map",
              MAP_HREF,
              <MapPinned size={17} />,
              "globe india state city where leads customers competitors",
            ),
          ]
        : []),
      ...(teamViewer && marketOn
        ? [
            place(
              "Your market",
              MARKET_HREF,
              <Store size={17} />,
              "competitors other companies price news what to say",
            ),
          ]
        : []),
      place("Prospects", "/prospects", <Users size={17} />),
      ...(inOrganisation
        ? [
            place(
              "All leads",
              ALL_LEADS_HREF,
              <Rows3 size={17} />,
              "every open lead list",
            ),
            place(
              "Outreach",
              "/outreach",
              <Send size={17} />,
              "messages sent whatsapp replies",
            ),
            place(
              "Money to collect",
              "/leads/money",
              <Banknote size={17} />,
              "outstanding dues unpaid payment reminder upi qr udhari",
            ),
            place(
              "Products",
              "/leads/products",
              <Tag size={17} />,
              "catalogue price list stock items sell saman",
            ),
            place(
              "Notes",
              "/leads/notes",
              <NotebookPen size={17} />,
              "what you wrote on leads",
            ),
            place(
              "Archived",
              "/leads/shelf",
              <Archive size={17} />,
              "old leads bin removed",
            ),
            place(
              "Team & roles",
              "/settings/team",
              <UsersRound size={17} />,
              "members invites organisation people",
            ),
          ]
        : []),
      ...(orgAdmin
        ? [
            place(
              "Insights",
              "/organisation/insights",
              <BarChart3 size={17} />,
              "company",
            ),
          ]
        : []),
      ...(inOrganisation
        ? [
            {
              id: "add:lead",
              group: "Actions",
              label: "Add lead",
              hint: "Just a name and number",
              icon: <UserPlus size={17} />,
              tone: "emerald" as const,
              run: openLeadForm,
            },
          ]
        : []),
      {
        id: "add:call",
        group: "Actions",
        label: "Analyse a call",
        hint: "Record or upload one",
        icon: <AudioLines size={17} />,
        tone: "emerald" as const,
        keywords: "new analysis upload recording",
        run: () => go(newAnalysisHref),
      },
      ...(inOrganisation
        ? [
            {
              id: "add:task",
              group: "Actions",
              label: "Add a task",
              hint: "A call back, a send, a meeting",
              icon: <ListPlus size={17} />,
              keywords: "todo reminder",
              tone: "violet" as const,
              run: () =>
                setTaskForm((form) => ({ open: true, round: form.round + 1 })),
            },
            {
              id: "go:call-next",
              group: "Actions",
              label: "Start calling",
              hint: "The leads waiting for a first call",
              icon: <PhoneOutgoing size={17} />,
              keywords: "dial new leads",
              tone: "sky" as const,
              run: () => go("/leads?view=to_call&step=new"),
            },
          ]
        : []),
      // More quick actions (owner, live bench, 11 Dec 2026: "a slider and
      // more quick actions").
      {
        id: "go:ask",
        group: "Actions",
        label: "Ask Dipak",
        hint: "A question about a call or a lead",
        icon: <MessageCircleQuestion size={17} />,
        keywords: "coach help ai",
        tone: "orange" as const,
        run: () => go("/ask-dipak"),
      },
      ...(orgAdmin
        ? [
            {
              id: "add:seller",
              group: "Actions",
              label: "Invite a seller",
              hint: "Add someone to your team",
              icon: <MailPlus size={17} />,
              keywords: "member team invite",
              tone: "rose" as const,
              run: () => go("/settings/team?invite=1"),
            },
          ]
        : []),
      setting(
        "Profile",
        "/settings/profile",
        <UserRound size={17} />,
        "Your name, photo, phone and theme",
      ),
      setting(
        "Selling",
        "/settings/selling",
        <PhoneCall size={17} />,
        "Taking new leads, calling from your phone, alerts",
      ),
      setting(
        "Phone & alerts",
        "/settings/notifications",
        <Bell size={17} />,
        "Phone setup, alerts, vibration and usage analytics",
      ),
      ...(orgAdmin
        ? [
            setting(
              "Who gets new leads",
              "/settings/lead-rules",
              <Users size={17} />,
              "The split, limits and work hours",
            ),
            setting(
              "Lead stages",
              "/settings/stages",
              <Layers size={17} />,
              "What your sellers see",
            ),
            setting(
              "Connected apps",
              "/settings/apps",
              <Plug size={17} />,
              "Lead ads, WhatsApp, Messenger and Instagram",
            ),
            setting(
              "AI on calls",
              "/settings/call-ai",
              <AudioLines size={17} />,
              "How much AI reads each seller's calls",
            ),
          ]
        : []),
      setting(
        "Settings",
        "/settings",
        <Settings size={17} />,
        "Your profile, your organisation, connections, this phone",
      ),
      setting(
        "Help & support",
        "/settings/help",
        <LifeBuoy size={17} />,
        "First call guide and support",
      ),
    ];
  }, [
    go,
    inOrganisation,
    mapOn,
    marketOn,
    newAnalysisHref,
    openLeadForm,
    orgAdmin,
    setTaskForm,
    teamViewer,
    roleHere,
  ]);
  // Screens add their own commands and searches while they are on screen
  // (ui/command-registry.ts).
  const registered = useRegisteredCommands();
  // The New layout's search opens on the leads, calls and chats opened last
  // (12 Dec 2026: recents before shortcuts); the places stand in the menu
  // beside it, so they wait for the first letter.
  const recents = useRecents();
  const allCommands = useMemo(() => {
    if (!calm) return [...commands, ...registered.commands];
    return [
      ...recentCommands(recents, shownPath, go),
      ...commands.map((command) =>
        command.group === "Go to" ? { ...command, typedOnly: true } : command,
      ),
      ...registered.commands,
    ];
  }, [calm, commands, go, recents, registered.commands, shownPath]);
  const leadsSearchedElsewhere = registered.keys.includes("leads");
  // Leads that match (the team's for owners and admins, your own for
  // sellers), recent calls by name, and a step that searches every call;
  // then whatever the screens on show find.
  const searchEverything = useCallback(
    async (text: string, signal: AbortSignal): Promise<Command[]> => {
      const lower = text.toLocaleLowerCase();
      const calls = visibleRecentCalls
        .filter((call) => call.name.toLocaleLowerCase().includes(lower))
        .slice(0, 3)
        .map<Command>((call) => ({
          id: `call:${call.id}`,
          group: "Calls",
          label: call.name,
          hint: call.date,
          icon: <AudioLines size={17} />,
          run: () => go(storyHref(call.id)),
        }));
      const everyCall: Command = {
        id: "calls:search",
        group: "Calls",
        label: `Search calls for “${text}”`,
        icon: <Search size={17} />,
        run: () => go(`${CALLS_PATH}?q=${encodeURIComponent(text)}`),
      };
      const readLeadsFound = async (): Promise<Command[]> => {
        if (!inOrganisation || leadsSearchedElsewhere) return [];
        try {
          // Loaded on the first search, not with every page (warmed when
          // search opens).
          const { leadLink, readLeads } = await import("../leads/leads-client");
          const page = await readLeads(
            {
              scope: orgAdmin ? "team" : "mine",
              search: text,
              ...(calm ? { more: { fresh: "1" as const } } : {}),
            },
            signal,
          );
          return page.leads.slice(0, 5).map((lead) => ({
            id: `lead:${lead.lead_id}`,
            group: "Leads",
            label: withCapitals(lead.name),
            hint: [
              lead.last_activity_at ? "Older" : null,
              lead.stage_label,
              lead.company ?? lead.city,
            ]
              .filter(Boolean)
              .join(" · "),
            icon: <UserRound size={17} />,
            // The lead's own address: Leads with its sheet up.
            run: () => go(leadLink(lead.lead_id)),
          }));
        } catch {
          // A failed read shows the calls only.
          return [];
        }
      };
      const [leads, theirs] = await searchTogether(
        readLeadsFound,
        registered.searches.map((search) => () => search(text, signal)),
      );
      return [...leads, ...theirs, ...calls, everyCall];
    },
    [
      go,
      inOrganisation,
      leadsSearchedElsewhere,
      calm,
      orgAdmin,
      registered.searches,
      visibleRecentCalls,
    ],
  );
  const viewerId = access?.context?.personId ?? null;
  // A list with owners can mix people: then every row says whose it is.
  const recentsShowOwners = visibleRecentCalls.some((call) => call.owner);
  // The workspace is named wherever you are, so work never looks lost.
  const currentWorkspace = workspaces.find(
    (workspace) => workspace.tenant_id === effectiveTenantId,
  );
  // A tapped workspace is named at once, before its page arrives.
  const shownWorkspace =
    (switchingTo &&
      workspaces.find((workspace) => workspace.tenant_id === switchingTo)) ||
    currentWorkspace;
  const tests = useTestCompanies(authenticated);
  const isTest = shownWorkspace ? tests.has(shownWorkspace.tenant_id) : false;
  const workspaceLabel = shownWorkspace
    ? shownWorkspace.kind === "personal"
      ? "Personal"
      : shownWorkspace.name
    : null;
  // Ask Dipak's title is its lockup, the kit's artwork (brand order, 19 Nov 2026).
  const barWords =
    phoneTab === "ask" ? (
      <AskDipakLockup inBar />
    ) : (
      (barTitle ?? workspaceLabel)
    );
  // Phones: the bar's page name keeps one line; its length lets the CSS size
  // it to the room (Redmi QA, 10 Nov 2026: "New analysis" took two lines).
  const barFit = {
    "--sx-bar-chars": Math.max(1, (barTitle ?? workspaceLabel ?? "").length),
  } as CSSProperties;
  // The workspace's name over it is never cut either: its length sizes it to
  // its line (owner, 13 Nov 2026, Growth on the Redmi: "Authority Closers…").
  const nameFit = {
    "--sx-ws-chars": Math.max(
      1,
      (workspaceLabel ?? "").length + (isTest ? 7 : 0),
    ),
  } as CSSProperties;
  // The organisation's own tile beside its name in the top bars (owner bug
  // #50): its logo, else its initials on its colour, the tapped one at once.
  // Personal needs none: your own face is already on the left.
  const workspaceMark =
    shownWorkspace?.kind === "organisation" && !chromePending ? (
      <WorkspaceTile
        workspace={shownWorkspace}
        logoUrl={
          branding?.tenantId === shownWorkspace.tenant_id
            ? branding.logoUrl
            : null
        }
        size="xs"
      />
    ) : null;
  // Phones: the bar's workspace name opens the Workspace sheet when there
  // is another workspace, an invitation or Create to offer.
  const switchable = workspaces.filter(
    (workspace) => workspace.sales_xray_enabled,
  );
  const canSwitchHere =
    authenticated &&
    !chromePending &&
    Boolean(workspaceLabel) &&
    (switchable.length > 1 || invites.invites.length > 0 || invites.live);
  // Home on a phone wears the owner's chosen bar (01_Home.png, 14 Nov
  // 2026): the organisation's round mark, its name on two lines (the last
  // word bold), the switch chevron; no page title. Other pages keep theirs.
  // Home's bar on every signed-in page (Leads part 02, 15 Nov 2026: one identity
  // mark, the workspace on two lines, the same tiles); a page's own title and
  // action sit in the row under it (pageRow). It has that shape from the first
  // paint, while the session is still being checked, so the page under it never
  // moves when the answer comes (23 Dec 2026). A report's page keeps its own
  // moment for it.
  const readingReport =
    /^\/(analysis\/calls\/[^/]+|analysis\/sample|review-fixture\/(report|shell))/.test(
      shownPath ?? "",
    );
  const homeBar = readingReport ? authenticated && !guest : !guest;
  // Ask Dipak shows no title row: the tab bar already says it (owner, 17
  // Nov 2026: "no big Ask Dipak page title").
  // Leads shows none either; its Chats moves up into the bar (owner, live
  // bench, 12 Dec 2026: "so much space at the top, feels empty").
  // A page that is not a tab has its name and Back in the bar (PhoneLead).
  const placed = homeBar && pagePlaceOf(shownPath) !== null;
  const pageRow =
    homeBar &&
    !placed &&
    barTitle &&
    barTitle !== "Home" &&
    phoneTab !== "ask" &&
    phoneTab !== "leads"
      ? barTitle
      : null;
  // The + floats on a phone page with the tab bar (owner, live bench, 12
  // Dec 2026); Ask Dipak's own box sits at the bottom, so it keeps the bar's.
  // A report is for reading: the + floated onto its words (Dipak's report
  // on a 360 px phone, 12 Dec 2026), so there it stays in the bar too.
  // Settings has nothing to add, and its rows end in switches and pills that
  // the + stood on (25 Dec 2026).
  // Money to collect has its own Add on top, for its own thing.
  const adds =
    !guest &&
    !inSettings(shownPath) &&
    !/^\/leads\/money(\/commission)?\/?$/.test(shownPath ?? "");
  const addFloats = adds && phoneTab !== "ask" && !readingReport && !immersive;
  // A report on a phone: Back to Calls leads the bar, the workspace's mark
  // stays for context (its menu switches workspace), add, search and the bell
  // keep their places, and the "Report" row goes so the report's own title
  // comes first (UX review, 16 Dec 2026: no way back in the app, the 99+
  // touched the top edge, and the name squeezed beside Back was unreadable).
  const reportBar = homeBar && readingReport;
  const backToCalls = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!plainTap(event)) return;
    if (pathTrail.current.before === CALLS_HREF) {
      event.preventDefault();
      window.history.back();
    } else if (router) {
      // Opened from a lead, Home or a notice: Calls takes the report's place,
      // so the phone's own Back leads on from there, never into it again.
      event.preventDefault();
      router.replace(CALLS_HREF);
    }
  };
  const addButton = (
    <button
      data-sx-feature="shell_lightbox_add_a_lead_a"
      type="button"
      className={styles.barAdd}
      data-float={addFloats ? "" : undefined}
      onClick={() => {
        tick();
        setAddOpen(true);
      }}
      aria-label="Add a lead, a call or a task"
      aria-haspopup="dialog"
      aria-expanded={addOpen}
    >
      <Plus size={18} strokeWidth={2.5} aria-hidden="true" />
    </button>
  );
  const homeNameLines = workspaceLabel ? (
    <CompanyName name={workspaceLabel} test={isTest} />
  ) : null;
  const personalWorkspace = workspaces.find(
    (workspace) =>
      workspace.kind === "personal" && workspace.sales_xray_enabled,
  );
  const recentsElsewhere =
    recentsShowOwners &&
    currentWorkspace?.kind === "organisation" &&
    personalWorkspace &&
    !visibleRecentCalls.some((call) => ownsCall(call.owner, viewerId))
      ? personalWorkspace
      : null;
  // Recents waits as tall as it last stood (kept-rooms.ts).
  const recentsUnread =
    recentsPending &&
    visibleRecentCalls.length === 0 &&
    (recentsLate ||
      (recentContextKey !== null && recentsFailed === recentContextKey));
  const recentsWaits =
    recentsPending && visibleRecentCalls.length === 0 && !recentsUnread;
  const recentsRef = useRef<HTMLDivElement>(null);
  const recentsStand =
    recentsReady && !guest && workspacesSettled && recentsOpen
      ? `${visibleRecentCalls.length}${recentsElsewhere ? "n" : ""}`
      : null;
  useEffect(() => {
    if (recentsStand !== null && recentsRef.current)
      keepRoom("recents", recentsRef.current.offsetHeight);
  }, [recentsStand]);

  // Apply a rename or deletion to the sidebar list and its shared cache.
  function updateRecentCall(id: string, next: ShellRecentCall | null) {
    const apply = (calls: ShellRecentCall[]) =>
      next === null
        ? calls.filter((call) => call.id !== id)
        : calls.map((call) => (call.id === id ? next : call));
    setRecentCalls(apply);
    updateShellState({ recentCalls: apply(getShellState().recentCalls) });
  }

  // A rename anywhere (report header, Calls, sidebar) updates Recents at once.
  useEffect(() => {
    const onLabel = (event: Event) => {
      const { submissionId, label } = (event as CustomEvent<CallLabelChange>)
        .detail;
      const rename = (calls: ShellRecentCall[]) =>
        calls.map((call) =>
          call.id === submissionId
            ? {
                ...call,
                name: label.displayName ?? "Untitled call",
                revision: label.revision,
              }
            : call,
        );
      setRecentCalls(rename);
      updateShellState({ recentCalls: rename(getShellState().recentCalls) });
    };
    window.addEventListener(CALL_LABEL_EVENT, onLabel);
    return () => window.removeEventListener(CALL_LABEL_EVENT, onLabel);
  }, []);

  // Pages ask the shell to switch workspace ("Switch to Personal").
  const selectWorkspaceRef = useRef(handleSelectWorkspace);
  useEffect(() => {
    selectWorkspaceRef.current = handleSelectWorkspace;
  });
  useEffect(() => {
    const onSelect = (event: Event) => {
      // A tenant id, or { tenantId, next } to land on a given page.
      const detail = (event as CustomEvent<unknown>).detail;
      const target =
        typeof detail === "string"
          ? { tenantId: detail, next: undefined }
          : detail && typeof detail === "object"
            ? (detail as { tenantId?: unknown; next?: unknown })
            : null;
      if (typeof target?.tenantId === "string")
        void selectWorkspaceRef.current(
          target.tenantId,
          typeof target.next === "string" && /^\/(?!\/)/.test(target.next)
            ? target.next
            : undefined,
        );
    };
    window.addEventListener(SELECT_WORKSPACE_EVENT, onSelect);
    return () => window.removeEventListener(SELECT_WORKSPACE_EVENT, onSelect);
  }, []);

  // Home's own top bar went with the First calls Team Home: the callboard
  // keeps the page's name and the wide Search, like every other page (owner,
  // desktop bench, 12 Dec 2026).
  const calmTeamHome = false;

  // Home puts the existing workspace switch alongside Search and New.
  const workspaceSwitch = guest ? (
    <GuestSwitcher href={accountHref} onSignIn={openAccount} />
  ) : (
    <WorkspaceSwitcher
      workspaces={workspaces}
      currentId={effectiveTenantId}
      picked={switchingTo}
      personName={profileName}
      personPhotoUrl={profile?.photo_url}
      personEmail={profile?.email}
      branding={branding}
      inHomeBar={calmTeamHome}
      pending={chromePending}
      open={switcherOpen}
      setOpen={setSwitcherOpen}
      containerRef={switcherRef}
      onSelect={(tenantId) => void handleSelectWorkspace(tenantId)}
      invites={invites.invites}
      joining={joining}
      onJoin={(invite) => void joinInvite(invite)}
      onCreate={
        invites.live
          ? () => {
              setSwitcherOpen(false);
              go(NEW_COMPANY_PATH);
            }
          : undefined
      }
    />
  );
  // Who the calm rail and panel are for: the workspace's kind and your role.
  const calmViewer: CalmViewer = guest
    ? { kind: "guest", role: null }
    : currentWorkspace?.kind === "organisation"
      ? { kind: "organisation", role: roleHere ?? null }
      : currentWorkspace?.kind === "personal"
        ? { kind: "personal", role: null }
        : { kind: "unknown", role: null };

  return (
    <div
      ref={shellRef}
      className={`${styles.shell} ${collapsed ? styles.collapsed : ""}`}
      data-lightbox-shell
      data-ui={calm ? "calm" : undefined}
      // Chats has no side panel in the New layout (calm-areas.ts): its room is
      // the page's from the first paint, before the app says which layout.
      data-side-bare={
        !calm && /^\/chats(\/|$)/.test(shownPath ?? "") ? "" : undefined
      }
      data-calm-team-home={calmTeamHome || undefined}
      data-authenticated={authenticated}
      data-loading={chromePending || undefined}
      data-sidebar-collapsed={collapsed}
      data-compact-busy={compactBusy}
      data-mobile-fit={mobileFit}
      data-immersive={immersive || undefined}
      data-welcome={Boolean(visibleHero)}
      data-hero-stage={visibleHero}
    >
      <a
        data-sx-feature="shell_lightbox_skip_to_workspace"
        className={styles.skip}
        href="#main-content"
      >
        Skip to workspace
      </a>
      {/* Work due within the hour: the red banner (demo, workflow 12). */}
      <DueSoonWatch live={leadsLive} />
      <aside
        id="sales-xray-sidebar"
        className={styles.sidebar}
        aria-label="Sales XRay navigation"
      >
        {calm ? (
          <CalmSidebar
            viewer={calmViewer}
            pathname={shownPath}
            homeHref={homeHref}
            uploadHref={newAnalysisHref}
            collapsed={collapsed}
            toggle={toggleCollapsed}
            head={calmTeamHome ? null : workspaceSwitch}
            leadsLive={leadsLive}
            reviewLive={leadsBadgeLive}
            news={
              authenticated && !guest
                ? { unseen: unseenNews, open: openNews }
                : null
            }
            account={
              authenticated && !guest
                ? {
                    label: accountLabel,
                    href: accountHref,
                    initials: accountInitials(
                      profileName,
                      profile?.email ?? null,
                    ),
                    onClick: openAccount,
                    open: accountCardOpen,
                    current: place === "account",
                  }
                : null
            }
            logo={
              <BrandLockup href={homeHref} markOnly={true} prefetch={false} />
            }
            onAddLead={inOrganisation ? openLeadForm : undefined}
          />
        ) : (
          <>
            {/* 64px Icon Strip */}
            <div className={styles.iconStrip} ref={railRef}>
              <div className={styles.stripTop}>
                <div className={styles.logoSlot}>
                  {/* Always on screen now (the open sidebar used to hide it): it
                  prefetches nothing, so a move never cuts off its load. */}
                  <BrandLockup
                    href={homeHref}
                    markOnly={true}
                    prefetch={false}
                  />
                </div>
              </div>
              {/* The ribbon (owner, dev #8, 26 Oct 2026: "cluttered, no clean
              distinctions"): the areas, each an icon over its name, the one
              you are in lit; the panel beside it lists that area's pages.
              Work's icon carries what waits there: late or due calls and
              unread chats. */}
              <div className={styles.stripNav}>
                {areas.map((item) => {
                  const lit = item.key === litArea;
                  const Icon = item.icon;
                  return (
                    <ScreenLink
                      data-sx-feature="shell_lightbox_area"
                      key={item.key}
                      className={`${styles.area}${lit ? ` ${styles.areaActive}` : ""}`}
                      href={item.href}
                      data-area={item.key}
                      aria-current={lit ? "true" : undefined}
                      aria-label={
                        item.key === "work"
                          ? `${item.label}${workWords}`
                          : undefined
                      }
                    >
                      <span className={styles.areaLabel}>{item.label}</span>
                      <span className={styles.areaIcon}>
                        {item.key === "work" ? (
                          <LeadsTabIcon
                            size={20}
                            strokeWidth={1.75}
                            live={leadsLive}
                            withChats
                          />
                        ) : (
                          <Icon
                            size={20}
                            strokeWidth={1.75}
                            aria-hidden="true"
                          />
                        )}
                        <span className={styles.railPill} aria-hidden="true" />
                      </span>
                    </ScreenLink>
                  );
                })}
              </div>
              <div className={styles.stripBottom}>
                {/* Hide or show the panel: one button, in the same place in
                both states, named with its key (orchestrator, 26 Oct
                2026: the open sidebar had no visible way to collapse). */}
                <button
                  data-sx-feature="shell_lightbox_toggle_collapsed"
                  type="button"
                  className={`${styles.stripBtn} ${styles.panelToggle}`}
                  onClick={toggleCollapsed}
                  aria-label={
                    collapsed
                      ? "Expand sidebar navigation"
                      : "Collapse sidebar navigation"
                  }
                  aria-expanded={!collapsed}
                  aria-controls="sales-xray-sidebar-panel"
                  aria-keyshortcuts="["
                  data-rail-tip={
                    collapsed ? "Show the panel  [" : "Hide the panel  ["
                  }
                >
                  {collapsed ? (
                    <PanelLeftOpen
                      size={20}
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                  ) : (
                    <PanelLeftClose
                      size={20}
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                  )}
                </button>
                {bell}
                {/* Signed in, the gear says its name under it, as the areas
                    above it do (IA-fix R7, 11 Dec 2026: settings jobs started
                    at a nameless gear); the rail is a computer's only. */}
                <Link
                  data-sx-feature="shell_lightbox_open_account"
                  className={`${styles.stripBtn}${authenticated ? ` ${styles.stripNamed}` : ""}${place === "account" ? ` ${styles.stripBtnActive}` : ""}`}
                  href={accountHref}
                  onClick={openAccount}
                  aria-label={accountLabel}
                  data-rail-tip={authenticated ? undefined : accountLabel}
                  aria-haspopup={authenticated ? "dialog" : undefined}
                  aria-expanded={authenticated ? accountCardOpen : undefined}
                  aria-current={place === "account" ? "page" : undefined}
                  data-news={authenticated && unseenNews > 0 ? "" : undefined}
                >
                  <Settings size={20} strokeWidth={1.75} aria-hidden="true" />
                  {authenticated ? (
                    <span className={styles.stripName} aria-hidden="true">
                      {accountLabel}
                    </span>
                  ) : (
                    <span style={RAIL_NAME_STYLE}>{accountLabel}</span>
                  )}
                </Link>
              </div>
            </div>

            {/* The areas carry their names; the foot's icons name themselves
            on hover or focus. */}
            <RailTip rail={railRef} />

            {/* The panel: the current area's pages */}
            <div
              id="sales-xray-sidebar-panel"
              ref={panelRef}
              className={styles.panel}
              inert={collapsed}
            >
              <Suspense fallback={null}>
                <PanelGlide panel={panelRef} />
              </Suspense>
              <div className={styles.panelHeader}>{workspaceSwitch}</div>

              {/* A quiet row like the others (owner bug #26), its + in teal.
                  It says the job, not the system (IA-fix R11, 11 Dec 2026:
                  "analysis" read as jargon); the sidebar is a computer's
                  only, so the phone's words stay. */}
              <ScreenLink
                data-sx-feature="shell_lightbox_panel_new"
                className={styles.panelNew}
                href={newAnalysisHref}
                aria-label={UPLOAD_CALLS}
                aria-current={place === "analyse" ? "page" : undefined}
              >
                <span className={styles.placePill} aria-hidden="true" />
                <Plus size={16} strokeWidth={2} aria-hidden="true" />
                {UPLOAD_CALLS}
              </ScreenLink>
              {/* One search (owner, dev #8), a quiet row too (owner bug #26:
              the filled pill was clutter): it opens the command bar, which
              finds places, leads and calls. Signed out there is nothing to
              search. */}
              {!guest && (
                <button
                  data-sx-feature="shell_lightbox_search"
                  type="button"
                  className={styles.panelSearch}
                  onClick={() => setCommandOpen(true)}
                  aria-haspopup="dialog"
                  aria-expanded={commandOpen}
                  aria-keyshortcuts="Control+K Meta+K"
                >
                  <Search size={16} aria-hidden="true" />
                  Search
                  <kbd aria-hidden="true">{shortcut}</kbd>
                </button>
              )}

              {/* The area's title, then its pages; sub-places sit under their
              page as text, lined up with its name. A new area's rows slide
              in (the list is keyed by the area). */}
              {(guest && !listed ? [] : panelAreas).map((area) => (
                <div
                  key={`${shownArea.key}:${area.key}`}
                  className={styles.areaNav}
                  role="group"
                  aria-label={area.label}
                  data-area-panel={area.key}
                >
                  <p className={styles.areaTitle} aria-hidden="true">
                    {area.label}
                  </p>
                  {area.pages.map((page, index) => {
                    const Icon = page.icon;
                    const row = (here: boolean) => (
                      <ScreenLink
                        data-sx-feature="shell_lightbox_place"
                        className={styles.place}
                        href={page.href}
                        // The rows mount when the area changes, on the press
                        // itself: a burst of prefetches there would be cut off by
                        // the move. A press warms the place it opens.
                        prefetch={false}
                        aria-label={page.name ?? page.label}
                        data-place={page.key}
                        aria-current={here ? "page" : undefined}
                        style={{ "--i": index } as CSSProperties}
                      >
                        <span className={styles.placePill} aria-hidden="true" />
                        <Icon size={16} strokeWidth={1.75} aria-hidden="true" />
                        <span>{page.label}</span>
                      </ScreenLink>
                    );
                    return (
                      <Fragment key={page.key}>
                        {page.hubTab ? (
                          <HubPlace
                            section={page.hubTab}
                            place={rowPlace}
                            row={row}
                          />
                        ) : brainOn &&
                          (page.key === "ask" || page.key === "brain") ? (
                          <BrainPlace
                            brain={page.key === "brain"}
                            place={rowPlace}
                            row={row}
                          />
                        ) : (
                          row(pageHere(page.key, rowPlace, reportsHere))
                        )}
                        {page.subs?.map((sub) => (
                          <SubPlace key={sub.href} {...sub} />
                        ))}
                      </Fragment>
                    );
                  })}
                  {/* Gold reviewers (owner, 19 Oct); nothing for anyone else. */}
                  {area.key === "results" ? (
                    <ReviewRailLink
                      live={leadsBadgeLive}
                      className={styles.place}
                      activeClassName=""
                      nameStyle={{}}
                    />
                  ) : null}
                </div>
              ))}

              {/* Recent calls where calls belong; the organisation's own pages
              (Team) keep a calm panel (owner bug #26). */}
              {salesXrayEnabled && !nobody && shownArea.key !== "team" && (
                <div
                  ref={recentsRef}
                  className={styles.recentsSection}
                  data-waiting={recentsWaits && recentsOpen ? "" : undefined}
                >
                  <div className={styles.recentsHeader}>
                    <button
                      data-sx-feature="shell_lightbox_recents"
                      type="button"
                      className={styles.recentsToggleBtn}
                      onClick={() => {
                        setRecentsOpen((prev) => {
                          const next = !prev;
                          updateShellState({ recentsOpen: next });
                          return next;
                        });
                      }}
                      aria-expanded={recentsOpen}
                      title={
                        recentsOpen ? "Collapse recents" : "Expand recents"
                      }
                    >
                      <ChevronDown
                        size={14}
                        className={`${styles.recentsChevron}${recentsOpen ? "" : ` ${styles.recentsChevronCollapsed}`}`}
                        aria-hidden="true"
                      />
                      <span className={styles.recentsTitle}>Recents</span>
                    </button>
                    <Link
                      data-sx-feature="shell_lightbox_view_all_calls"
                      href="/analysis/calls"
                      className={styles.recentsViewAll}
                      title="View all calls"
                    >
                      View all
                    </Link>
                  </div>
                  {recentsOpen && (
                    <SectionBoundary name="Recents">
                      <div className={styles.recentsList}>
                        {recentsWaits
                          ? RECENT_WAIT.map((width, index) => (
                              <div
                                key={width}
                                className={styles.recentSkeleton}
                                style={
                                  {
                                    "--i": index,
                                    "--w": `${width}%`,
                                  } as CSSProperties
                                }
                                aria-hidden="true"
                              >
                                <i />
                                <span />
                                <em />
                              </div>
                            ))
                          : null}
                        {!recentsPending &&
                        recentsReady &&
                        visibleRecentCalls.length === 0 ? (
                          <p className={styles.recentsEmpty}>
                            No calls here yet
                          </p>
                        ) : null}
                        {recentsUnread ? (
                          <p className={styles.recentsElsewhere} role="status">
                            Recents didn&apos;t load.{" "}
                            <button
                              data-sx-feature="ui_didnt_load_try_again"
                              type="button"
                              className={styles.recentsAgain}
                              onClick={() => {
                                setRecentsFailed(null);
                                setRecentsAttempt((count) => count + 1);
                                if (recentContextKey === null) access?.retry();
                                else setRecentsNudge((count) => count + 1);
                              }}
                            >
                              Try again
                            </button>
                          </p>
                        ) : null}
                        {visibleRecentCalls.map((call, index) => (
                          <RecentCallItem
                            key={call.id}
                            index={index}
                            call={call}
                            href={storyHref(call.id)}
                            mine={ownsCall(call.owner, viewerId)}
                            owner={
                              recentsShowOwners
                                ? call.owner
                                  ? ownerLabel(call.owner, viewerId)
                                  : "You"
                                : null
                            }
                            onChange={(next) => updateRecentCall(call.id, next)}
                          />
                        ))}
                        {recentsElsewhere ? (
                          <p className={styles.recentsElsewhere}>
                            None of these are yours.{" "}
                            <button
                              data-sx-feature="shell_lightbox_switch_to_personal"
                              type="button"
                              onClick={() =>
                                requestWorkspace(recentsElsewhere.tenant_id)
                              }
                            >
                              Switch to Personal
                            </button>
                          </p>
                        ) : null}
                      </div>
                    </SectionBoundary>
                  )}
                </div>
              )}

              <div className={styles.panelSpacer} />
            </div>
          </>
        )}
      </aside>
      <div
        className={styles.content}
        data-shell-content=""
        data-arrived={arrived ? "" : undefined}
      >
        <header
          ref={topBarRef}
          className={styles.mobileBar}
          data-pull-bar=""
          data-home={homeBar ? "" : undefined}
          data-report-bar={reportBar ? "" : undefined}
        >
          {/* r17: the lens, then where you are: workspace over page title. */}
          {homeBar ? (
            <PhoneLead
              path={shownPath}
              settled={standIn === null}
              title={barTitle}
              up={pageUp}
            >
              <div className={styles.homeLead}>
                {/* A report: Back leads the bar, then the workspace's mark for
                  context; switching lives on Home and in the mark's menu, so
                  the two-line name steps aside here (UX review, 16 Dec 2026). */}
                {/* Back is a plain link, not ScreenLink: ScreenLink swaps the
                  page for Calls' outline on finger-down, so a link drawn in
                  the page lost its click (UX review, 16 Dec 2026: Calls
                  flashed, then the report came back). */}
                {reportBar ? (
                  <Link
                    className={styles.reportBack}
                    href={CALLS_HREF}
                    onClick={backToCalls}
                    aria-label="Back to Calls"
                    data-sx-feature="report_back_to_calls"
                  >
                    <ChevronLeft
                      size={20}
                      strokeWidth={2.25}
                      aria-hidden="true"
                    />
                    <span>Calls</span>
                  </Link>
                ) : null}
                {/* The organisation's mark opens the account sheet (Log
                  out, Settings), as the face does on other pages. */}
                <button
                  data-sx-feature="shell_lightbox_account_and_log_out"
                  type="button"
                  className={styles.homeMark}
                  onClick={toggleAccountSheet}
                  aria-label="Account and log out"
                  aria-haspopup="dialog"
                  aria-expanded={accountCardOpen}
                  data-pending={
                    chromePending || !shownWorkspace ? "" : undefined
                  }
                >
                  {chromePending ||
                  !shownWorkspace ? null : shownWorkspace.kind ===
                    "organisation" ? (
                    <WorkspaceTile
                      workspace={shownWorkspace}
                      logoUrl={
                        branding?.tenantId === shownWorkspace.tenant_id
                          ? branding.logoUrl
                          : null
                      }
                      size="xl"
                    />
                  ) : (
                    <span className={styles.homeFace} aria-hidden="true">
                      <AccountAvatarImage
                        key={profile?.email ?? ""}
                        photoUrl={profile?.photo_url}
                      >
                        {accountInitials(
                          profileName,
                          profile?.email ?? null,
                        ) || <UserRound size={18} />}
                      </AccountAvatarImage>
                    </span>
                  )}
                </button>
                {/* Scrolled past Home's own rows, Home writes its scope here
                  in the name's place (scope-row.tsx). */}
                <span className={styles.homeTitles}>
                  {canSwitchHere ? (
                    <button
                      data-sx-feature="shell_lightbox_workspace_sheet_open"
                      type="button"
                      className={styles.homeName}
                      data-home-name=""
                      onClick={() => setWorkspaceSheetOpen(true)}
                      aria-haspopup="dialog"
                      aria-expanded={workspaceSheetOpen}
                      aria-label={`Workspace: ${workspaceLabel}. Switch workspace`}
                      title={`Workspace: ${workspaceLabel}`}
                    >
                      {homeNameLines}
                      <ChevronDown
                        size={18}
                        strokeWidth={2.25}
                        aria-hidden="true"
                      />
                    </button>
                  ) : (
                    <span
                      className={styles.homeName}
                      data-home-name=""
                      title={workspaceLabel ?? undefined}
                    >
                      {homeNameLines}
                    </span>
                  )}
                  <span className={styles.homeScope} data-home-scope-slot="" />
                </span>
              </div>
            </PhoneLead>
          ) : workspaceLabel || pageTitle ? (
            <div className={styles.mobileWorkspace}>
              {/* Signed in, your own face opens the account menu (Log out)
                  from every screen; signed out, the brand mark goes home. */}
              {guest ? (
                <BrandLockup href={homeHref} markOnly />
              ) : (
                <button
                  data-sx-feature="shell_lightbox_account_and_log_out"
                  type="button"
                  className={styles.mobileAvatar}
                  onClick={toggleAccountSheet}
                  aria-label="Account and log out"
                  aria-haspopup="dialog"
                  aria-expanded={accountCardOpen && authenticated}
                  data-pending={chromePending || !profile ? "" : undefined}
                >
                  <span aria-hidden="true">
                    {/* Until the profile arrives: the circle only, never a stray dot. */}
                    {chromePending || !profile ? null : (
                      <AccountAvatarImage
                        key={profile?.email ?? ""}
                        photoUrl={profile?.photo_url}
                      >
                        {accountInitials(
                          profileName,
                          profile?.email ?? null,
                        ) || <UserRound size={16} />}
                      </AccountAvatarImage>
                    )}
                  </span>
                </button>
              )}
              {/* Where you are. Tapping it switches workspace in one
                  step when there is anywhere else to go (owner, 20 Oct:
                  "workspaces shifter needs to be made in a far better way"). */}
              {canSwitchHere ? (
                <button
                  data-sx-feature="shell_lightbox_workspace_sheet_open"
                  type="button"
                  className={styles.mobilePlace}
                  onClick={() => setWorkspaceSheetOpen(true)}
                  aria-haspopup="dialog"
                  aria-expanded={workspaceSheetOpen}
                  aria-label={`Workspace: ${workspaceLabel}. Switch workspace`}
                  title={`Workspace: ${workspaceLabel}`}
                >
                  <span className={styles.contextRow}>
                    {workspaceMark}
                    <small className={styles.mobileContext} style={nameFit}>
                      <span className={styles.contextName}>
                        {workspaceLabel}
                      </span>
                      {isTest ? <TestMark after /> : null}
                      <ChevronDown
                        size={12}
                        strokeWidth={2.5}
                        aria-hidden="true"
                      />
                    </small>
                  </span>
                  <b style={barFit}>{barWords}</b>
                </button>
              ) : (
                <span
                  title={
                    workspaceLabel ? `Workspace: ${workspaceLabel}` : undefined
                  }
                >
                  {/* Two lines from the first paint: the workspace line is a
                      placeholder while it loads, so the title never drops. */}
                  <span className={styles.contextRow}>
                    {pageTitle && workspaceLabel ? workspaceMark : null}
                    <small className={styles.mobileContext} style={nameFit}>
                      {pageTitle
                        ? (workspaceLabel ?? "Sales XRay")
                        : "Workspace"}
                    </small>
                  </span>
                  <b style={barFit}>{barWords}</b>
                </span>
              )}
            </div>
          ) : (
            <BrandLockup href={homeHref} />
          )}
          {/* You opens from the avatar on the left, not from here too. */}
          <div className={styles.barActions}>
            <ReviewBarChip live={leadsBadgeLive} />
            {/* Chats lives with Leads (Dipak's handoff, 31 Oct 2026): an icon
                in its header, with the unread mark. */}
            {guest || phoneTab !== "leads" || pageRow || placed ? null : (
              <ScreenLink
                data-sx-feature="shell_lightbox_chats_open"
                className={styles.barSearch}
                data-bar-chats=""
                href="/chats"
                aria-label={
                  waitingChats ? `Chats, ${waitingChats} waiting` : "Chats"
                }
              >
                <ChatsTabIcon size={20} live={leadsLive} />
              </ScreenLink>
            )}
            {/* The + lived up here (28 Oct 2026 meeting); on a phone it now
                floats in the corner above the tab bar, so the workspace's
                name keeps its room (owner, live bench, 12 Dec 2026). Ask
                Dipak, with its own box at the bottom, keeps it up here. */}
            {!adds || addFloats ? null : addButton}
            {/* On Ask Dipak the bar's search is his: Search and Saved
                lessons (Dipak's spec, 13 Nov 2026, section 2). */}
            {guest ? null : phoneTab === "ask" ? (
              <AskBarTools className={styles.barSearch} />
            ) : (
              <button
                data-sx-feature="shell_lightbox_search"
                type="button"
                className={styles.barSearch}
                onClick={() => setCommandOpen(true)}
                aria-label="Search"
                aria-haspopup="dialog"
                aria-expanded={commandOpen}
              >
                <Search size={20} aria-hidden="true" />
              </button>
            )}
            {/* The bell's place is kept while the session settles, so the
                page's name wraps as it will and the bar never grows under it
                (the test robot, 3c6e780e, 1 Nov 2026: on 3G "New analysis"
                went to two lines when the bell came, and the page moved). */}
            {bell ??
              (guest ? null : (
                <span className={styles.barSlot} aria-hidden="true" />
              ))}
          </div>
        </header>
        {/* A phone page's own row under the bar (Leads part 02): its title, and
            on Leads, Chats. It scrolls away with the page; the bar keeps its
            height. */}
        {pageRow && !reportBar ? (
          <div className={styles.pageRow}>
            {/* The phone's page name, as its bar showed it; the page's one h1
                stays the top bar's. */}
            <p className={styles.pageRowTitle} data-page-title="">
              {pageRow}
            </p>
            {phoneTab === "leads" ? (
              <ScreenLink
                data-sx-feature="shell_lightbox_chats_open"
                className={styles.pageRowTool}
                href="/chats"
                aria-label={
                  waitingChats ? `Chats, ${waitingChats} waiting` : "Chats"
                }
              >
                <ChatsTabIcon size={22} live={leadsLive} />
              </ScreenLink>
            ) : null}
          </div>
        ) : null}
        <header className={styles.topBar}>
          <div className={styles.topBarLeft}>
            {calmTeamHome
              ? workspaceSwitch
              : pageTitle && (
                  <div className={styles.titleWrap}>
                    {authenticated && !guest ? (
                      <DeskBack
                        path={shownPath}
                        settled={standIn === null}
                        up={pageUp}
                      />
                    ) : null}
                    <div className={styles.topBarTitle}>
                      <span className={styles.contextRow}>
                        {workspaceLabel ? workspaceMark : null}
                        <span
                          className={styles.titleContext}
                          title={
                            workspaceLabel
                              ? `Workspace: ${workspaceLabel}`
                              : undefined
                          }
                        >
                          {workspaceLabel ?? "Sales XRay"}
                        </span>
                      </span>
                      {heading ? (
                        <h1 key={heading.title} className={styles.titleText}>
                          {heading.title}
                        </h1>
                      ) : (
                        <span key={pageTitle} className={styles.titleText}>
                          {phoneTab === "ask" ? (
                            <AskDipakLockup inBar />
                          ) : (
                            <DeskName
                              path={shownPath}
                              settled={standIn === null}
                              title={pageTitle}
                            />
                          )}
                        </span>
                      )}
                    </div>
                  </div>
                )}
          </div>
          {/* Pages can host their own toolbar here (the report's sections). */}
          <div className={styles.topBarCenter} data-shell-toolbar />
          <div className={styles.topBarRight}>
            {guest ? null : (
              <button
                data-sx-feature="shell_lightbox_command_open"
                type="button"
                className={styles.commandButton}
                onClick={() => setCommandOpen(true)}
                aria-haspopup="dialog"
                aria-expanded={commandOpen}
                aria-keyshortcuts="Control+K Meta+K"
              >
                <Search size={15} aria-hidden="true" />
                {calmTeamHome ? "Search or jump" : "Search"}
                {/* The New layout's wide bar says what it finds (desktop
                    bench, 12 Dec 2026); Home keeps its own bar. */}
                {calm && !calmTeamHome ? (
                  <span className={styles.commandMore} aria-hidden="true">
                    leads, calls and places
                  </span>
                ) : null}
                <kbd aria-hidden="true">{shortcut}</kbd>
              </button>
            )}
            {authenticated && !guest ? (
              <button
                data-sx-feature="shell_lightbox_add_a_lead_a"
                type="button"
                className={styles.newAnalysisButton}
                onClick={() => setAddOpen(true)}
                aria-label="Add a lead, a call or a task"
                aria-haspopup="dialog"
                aria-expanded={addOpen}
              >
                <Plus size={15} aria-hidden="true" />
                {calmTeamHome ? "New" : "Add"}
              </button>
            ) : sessionPending && place !== "analyse" ? (
              <Link
                data-sx-feature="shell_lightbox_new_analysis"
                className={styles.newAnalysisButton}
                href={newAnalysisHref}
              >
                <Plus size={15} aria-hidden="true" />
                {UPLOAD_CALLS}
              </Link>
            ) : null}
            {calmTeamHome ? null : (
              <>
                {/* The New layout's bell stands here with its number, as on a
                    phone; its place is kept while the session settles. */}
                {calm && !guest
                  ? (bell ?? (
                      <span className={styles.barSlot} aria-hidden="true" />
                    ))
                  : null}
                <ThemeToggle />
                {/* The New layout's account lives at the rail's foot (owner,
                    15 Dec 2026: "two options, one at the bottom and one at the
                    top. Why two?"); a visitor keeps the top bar's sign-in. */}
                {calm && authenticated && !guest ? null : (
                  <ProfileMenu
                    authenticated={authenticated}
                    accountHref={accountHref}
                    variant="header"
                    pending={chromePending}
                  />
                )}
              </>
            )}
          </div>
        </header>
        {heading?.description ? (
          <div className={styles.pageDescription}>
            <p>{heading.description}</p>
          </div>
        ) : null}
        <main id="main-content" ref={pageRef} className={styles.main}>
          {/* A page that fails leaves the shell working: navigation, Recents. */}
          <SectionBoundary
            name="This screen"
            note="Your calls and reports are safe."
            resetKey={pathname}
          >
            {/* Leads on a phone: a new enquiry or a lead given to you is one
                line here, never over the rows (competitor teardown 12). Above
                the outline, so a line waiting as Leads is tapped shows in its
                place from the first frame, never under the outline at the
                foot of the screen first (QA robot, 9 Nov 2026: "… is your lead
                now" was drawn at y 721, then sat at y 76, at 360 to 390). */}
            {phoneTab === "leads" ? <NoticeDock /> : null}
            {/* A tapped place shows its outline at once, while the router
                fetches it; the page underneath stays mounted until then. A
                switch of workspace shows this page's outline until the page
                reloads into the new one. */}
            {outline ? (
              <StandInContext.Provider value>
                <WorkspaceAccessContext.Provider value={outlineAccess}>
                  <RouteLoading pathname={outline} />
                </WorkspaceAccessContext.Provider>
              </StandInContext.Provider>
            ) : null}
            <div
              ref={pageSlotRef}
              className={styles.pageSlot}
              data-page-slot=""
              data-standing-in={outline ? "" : undefined}
            >
              <FrameReads.Provider value={false}>
                {/* The five tabs stay as they were left (kept-tabs.tsx). */}
                <KeptTabs slot={pageSlotRef} owner={recentContextKey}>
                  {children}
                </KeptTabs>
              </FrameReads.Provider>
            </div>
          </SectionBoundary>
        </main>
      </div>
      {/* Dipak's handoff (31 Oct 2026): five tabs on phones, Home, Leads,
          Ask Dipak, Reports and Growth. The + is in the top bar, Chats is an
          icon in the Leads header, and your avatar opens You (your settings,
          the organisation's, the other places, Log out). */}
      {/* The floating + (owner, live bench, 12 Dec 2026): bottom right,
          above the tab bar and any corner card. */}
      {addFloats ? addButton : null}
      <nav
        ref={tabBarRef}
        className={styles.bottomNav}
        aria-label="Mobile Sales XRay navigation"
      >
        <ScreenLink
          data-sx-feature="shell_lightbox_home"
          className={styles.bottomLink}
          href="/dashboard"
          onClick={tapTab("dashboard")}
          aria-current={litTab === "dashboard" ? "page" : undefined}
        >
          <HomeGlyph size={20} selected={litTab === "dashboard"} />
          <span className={styles.tabPill} aria-hidden="true" />
          <span>Home</span>
        </ScreenLink>
        {/* Signed out, Leads and Calls only lead to a sign-in prompt (B22). */}
        {guest ? null : (
          <ScreenLink
            data-sx-feature="shell_lightbox_leads"
            className={styles.bottomLink}
            href="/leads"
            onClick={tapTab("leads")}
            aria-current={litTab === "leads" ? "page" : undefined}
            aria-label={`Leads${leadsWords}`}
          >
            <LeadsTabIcon size={20} live={leadsLive} />
            <span className={styles.tabPill} aria-hidden="true" />
            <span>Leads</span>
          </ScreenLink>
        )}
        {/* Owner, 22 Oct: the + asks what to add (a lead or a call) instead
            of jumping straight to call analysis. A visitor can only analyse
            a call, so theirs still goes straight there. */}
        {guest ? (
          <ScreenLink
            data-sx-feature="shell_lightbox_new_analysis"
            className={`${styles.bottomLink} ${styles.bottomNew}`}
            href={newAnalysisHref}
            aria-label="New analysis"
            aria-current={phoneTab === "new" ? "page" : undefined}
          >
            <span className={styles.newMark} aria-hidden="true">
              <Plus size={18} strokeWidth={2.25} />
            </span>
            <span className={styles.tabPill} aria-hidden="true" />
            <span>New</span>
          </ScreenLink>
        ) : (
          // His library is the tab's own page (Dipak's spec, 13 Nov 2026);
          // asking about one lead stays on the lead page.
          <ScreenLink
            data-sx-feature="shell_lightbox_ask_dipak"
            className={`${styles.bottomLink} ${styles.bottomAsk}`}
            href="/ask-dipak"
            onClick={tapTab("ask")}
            aria-current={litTab === "ask" ? "page" : undefined}
          >
            <AskDipakGlyph size={20} selected={litTab === "ask"} />
            <span className={styles.tabPill} aria-hidden="true" />
            <span>Ask Dipak</span>
          </ScreenLink>
        )}
        {/* Reports opens on All Calls; a call's report and the Reports
            summaries light it (Dipak's handoff, 31 Oct 2026). */}
        {guest ? null : (
          <ScreenLink
            data-sx-feature="shell_lightbox_calls_open"
            className={styles.bottomLink}
            href="/analysis/calls"
            onClick={tapTab("reports")}
            aria-current={litTab === "reports" ? "page" : undefined}
          >
            <ReportsGlyph size={20} />
            <span className={styles.tabPill} aria-hidden="true" />
            <span>{CALLS_PAGE_NAME}</span>
          </ScreenLink>
        )}
        {/* My Growth: Analytics now, Coaching later as a tab inside it. */}
        {guest ? null : (
          <ScreenLink
            data-sx-feature="shell_lightbox_growth"
            className={styles.bottomLink}
            href="/growth"
            onClick={tapTab("growth")}
            aria-current={litTab === "growth" ? "page" : undefined}
          >
            <GrowthGlyph size={20} />
            <span className={styles.tabPill} aria-hidden="true" />
            <span>Growth</span>
          </ScreenLink>
        )}
        {/* Signed out shows Sign in, in the phone app too: a cold start
            signed out opens Home, whose own Sign in sits below the fold
            (Redmi QA on the owner's production build, 10 Nov 2026, W1/S3:
            the app's bar had only Home and New). */}
        {guest ? (
          <ScreenLink
            data-sx-feature="shell_lightbox_sign_in"
            className={styles.bottomLink}
            href={accountHref}
            onClick={openAccount}
          >
            <LogIn size={20} aria-hidden="true" />
            <span className={styles.tabPill} aria-hidden="true" />
            <span>Sign in</span>
          </ScreenLink>
        ) : null}
        {/* Local live-data development only; never on a served site. */}
        <LocalSettingsButton className={styles.bottomLink} />
      </nav>
      <SettingsDialogHost />
      <UpdateNotices
        updates={updates}
        contextKey={updatesContextKey}
        openNews={openNews}
        openEvent={navigateEvent}
      />
      {/* Lead alerts reach every signed-in phone, not only from Leads (17 Nov 2026). */}
      {/* One slot for both, so the shell's other ids stay as they were. */}
      <>
        <PushKeeper accountKey={updatesContextKey} />
        {/* Our own app on a Mac or Windows; nothing anywhere else. */}
        <DesktopLink
          signedIn={guest ? false : authenticated ? true : null}
          live={leadsLive}
          personId={viewerId}
          openPlace={navigateEvent}
          openSearch={() => setCommandOpen(true)}
        />
      </>
      {/* After a call the phone placed, its lead's question stays until answered (owner, 19 Nov 2026). */}
      {updatesContextKey ? (
        // One slot for both (B02 banner beside the after-call guard), so the
        // shell's other ids, and its byte-identical snapshot, stay as they were.
        <>
          <AfterCallGuard openLead={navigateEvent} />
          <ChatAlerts live={leadsLive} />
          {/* New versions come by themselves and say so (owner, 24 Dec 2026). */}
          {process.env.NODE_ENV === "test" ? null : (
            <UpdatesHost updates={updates} />
          )}
          <UploadsBlockedBanner />
        </>
      ) : null}
      {/* "Missed alert, come back" (owner, 17 Nov 2026): a lead rang the bell while this phone's alerts were off. */}
      <MissedAlert
        lines={updates.notifications}
        ready={updates.notifications_status === "ready"}
        accountKey={updatesContextKey}
        openLead={navigateEvent}
      />
      {/* "Your call wasn't checked" (owner, 17 Nov 2026): a lead call ended with uploads off here. */}
      <UploadReask accountKey={updatesContextKey} openLead={navigateEvent} />
      {authenticated ? (
        <Sheet
          data-sx-feature="shell_lightbox_workspace_sheet"
          open={workspaceSheetOpen}
          onClose={() => setWorkspaceSheetOpen(false)}
          title="Workspace"
        >
          <WorkspacePicker
            sheet
            workspaces={switchable}
            currentId={effectiveTenantId}
            picked={switchingTo}
            branding={branding}
            personName={profileName}
            personPhotoUrl={profile?.photo_url}
            personEmail={profile?.email}
            onSelect={(tenantId) => {
              // The tick moves to the tapped workspace, then the sheet goes.
              void handleSelectWorkspace(tenantId);
              window.setTimeout(
                () => setWorkspaceSheetOpen(false),
                SWITCH_TICK_MS,
              );
            }}
            onKeep={() => setWorkspaceSheetOpen(false)}
            invites={invites.invites}
            joining={joining}
            onJoin={(invite) => void joinInvite(invite)}
            onCreate={
              invites.live
                ? () => {
                    setWorkspaceSheetOpen(false);
                    go(NEW_COMPANY_PATH);
                  }
                : undefined
            }
          />
          {/* People tap the workspace's name looking for its settings
              (owner, live bench, 12 Dec 2026): the way there, last, in the
              sheet's own rows. */}
          <nav className={styles.placeLinks} aria-label="Settings">
            <ScreenLink
              data-sx-feature="shell_lightbox_settings"
              href="/settings"
              className={styles.placeLink}
              onClick={() => setWorkspaceSheetOpen(false)}
            >
              <span className={styles.placeIcon} aria-hidden="true">
                <Settings size={20} strokeWidth={1.75} />
              </span>
              <span className={styles.placeWords}>
                <b>Settings</b>
              </span>
              <ChevronRight size={18} aria-hidden="true" />
            </ScreenLink>
          </nav>
        </Sheet>
      ) : null}
      {/* Mounted while signed in (once quiet, or at the first open), so
          the phone sheet can slide away. */}
      {authenticated && (quiet || accountCardOpen) ? (
        <SettingsMenu
          initialView={accountView}
          open={accountCardOpen}
          anchorRef={accountAnchorRef}
          onClose={closeAccountCard}
          name={profileName}
          email={profile?.email ?? null}
          photoUrl={profile?.photo_url}
          roleLine={helloLine(
            profile ? profileDetails(profile).title : null,
            shownWorkspace?.kind === "organisation"
              ? shownWorkspace.name
              : null,
            shownWorkspace?.role ?? null,
          )}
          allowance={shownAllowance}
          organisation={inOrganisation}
          insights={orgAdmin}
          workspaces={workspaces.filter(
            (workspace) => workspace.sales_xray_enabled,
          )}
          currentWorkspaceId={effectiveTenantId}
          onOpenWorkspaces={() => setWorkspaceSheetOpen(true)}
          invitesWaiting={invites.invites.length}
          canCreateOrganisation={invites.live}
        />
      ) : null}
      {guest || !(quiet || commandOpen) ? null : (
        <CommandBar
          open={commandOpen}
          onClose={() => setCommandOpen(false)}
          commands={allCommands}
          search={searchEverything}
        />
      )}
      {guest || !(quiet || reportWaiting) ? null : <BugReportHost />}
      {guest || !quiet ? null : (
        <>
          <FeedbackHost />
          {/* The desktop layout (Classic or New): one read per workspace
              once quiet, the first-paint cookies kept in step, and the
              one-time invite. Nothing below 900 px. In this slot, so the
              first render's markup stays byte-identical. */}
          <LayoutSync />
        </>
      )}
      {guest ? null : (
        <AddSheet
          open={addOpen}
          onClose={() => setAddOpen(false)}
          leadsHere={inOrganisation}
          canImport={orgAdmin}
          callHref={newAnalysisHref}
          onAddLead={() => {
            setAddOpen(false);
            setLeadForm((form) => ({ open: true, round: form.round + 1 }));
          }}
          onAddTask={() => {
            setAddOpen(false);
            setTaskForm((form) => ({ open: true, round: form.round + 1 }));
          }}
        />
      )}
      {/* Mounted from the first Add task on, so it can slide away. */}
      {taskForm.round > 0 ? (
        <AddTaskSheet
          key={taskForm.round}
          open={taskForm.open}
          onClose={() => setTaskForm((form) => ({ ...form, open: false }))}
          onAdded={() => setTaskForm((form) => ({ ...form, open: false }))}
          onOpenTasks={() => {
            leavingOverlay();
            go("/leads?tab=tasks");
          }}
        />
      ) : null}
      {/* Mounted from the first Add lead on, so it can slide away. */}
      {leadForm.round > 0 ? (
        <AddLeadDialog
          key={leadForm.round}
          open={leadForm.open}
          canManage={orgAdmin}
          onClose={() => setLeadForm((form) => ({ ...form, open: false }))}
          onAdded={(leadId) => {
            setLeadForm((form) => ({ ...form, open: false }));
            // The new lead opens on Leads, ready to call.
            handOverLead(leadId);
            if (shownPath !== "/leads" && !shownPath?.startsWith("/leads/")) {
              leavingOverlay();
              router?.push("/leads");
            }
          }}
        />
      ) : null}
      {/* Every place in the sidebar, as the open sidebar used to list them
          all: Next prefetches a link on screen, and the panel shows one area
          at a time, so these links (out of sight, out of reach, and last, so
          a page's own links come first) keep each place ready from the
          start, the way the old list did. The panel's rows prefetch nothing
          of their own. Computers only: phones never showed the sidebar. */}
      <div className={styles.prefetchOnly} aria-hidden="true" inert>
        {sidebarPlaces.map((href) => (
          <Link
            data-sx-feature="shell_lightbox_link_open"
            key={href}
            href={href}
            tabIndex={-1}
          />
        ))}
      </div>
    </div>
  );
}

type ShellPage = Omit<LightboxShellProps, "children">;

type ShellRegistry = {
  claim: (id: string, claim: ShellClaim<ShellPage>) => void;
  release: (id: string) => void;
};

const PersistentShellContext = createContext<ShellRegistry | null>(null);

/** True inside the outline standing in for a tapped place. */
const StandInContext = createContext(false);

/**
 * One app frame (sidebar, top bar, page area) that stays mounted while the
 * person moves between app pages, so navigation swaps only the page content.
 * Pages keep rendering <LightboxShell>; inside this frame it describes the
 * chrome (active item, heading, allowance) instead of drawing a second one.
 */
export function PersistentShell({ children }: { children: ReactNode }) {
  // Pages hand the frame their settings before paint; until then it starts
  // from what the session already knows, so a page drawn on the server with
  // its session (dev) arrives with its full bar, not loading placeholders.
  const access = useWorkspaceAccess();
  const [first] = useState<ShellPage>(() => ({
    authenticated: access?.authenticated === true,
    loading: !access || access.status === "loading",
  }));
  // Every mounted page and stand-in outline claims the frame; see
  // shell-claims.ts for which one it shows.
  const [claims, setClaims] = useState<ShellClaims<ShellPage>>([]);
  const registry = useMemo<ShellRegistry>(
    () => ({
      claim: (id, claim) => setClaims((list) => claimShell(list, id, claim)),
      release: (id) => setClaims((list) => releaseShell(list, id)),
    }),
    [],
  );
  const page = shownClaim(claims)?.page ?? first;
  // A loading screen can't know the session, but the frame does: once the
  // session is confirmed, a screen that is still loading never turns the
  // bar back into placeholders (no flicker between pages, owner 20 Oct).
  const signedIn =
    access?.authenticated === true && access.status !== "loading";
  const shown =
    page.loading && signedIn
      ? { ...page, loading: false, authenticated: true }
      : page;
  return (
    <PersistentShellContext.Provider value={registry}>
      <FrameReads.Provider value>
        <LightboxShellFrame {...shown}>{children}</LightboxShellFrame>
      </FrameReads.Provider>
    </PersistentShellContext.Provider>
  );
}

function ShellPageSettings({
  registry,
  children,
  ...page
}: LightboxShellProps & { registry: ShellRegistry }) {
  const id = useId();
  const standIn = useContext(StandInContext);
  // The chrome settings are plain data, so their serialised form is both the
  // change signal and the value handed to the frame.
  const settings = JSON.stringify(page);
  // Before paint, so the frame never shows the previous page's chrome.
  useLayoutEffect(() => {
    registry.claim(id, { page: JSON.parse(settings) as ShellPage, standIn });
  }, [registry, id, settings, standIn]);
  // Only on leaving: a settings change updates the claim in its place.
  useLayoutEffect(() => () => registry.release(id), [registry, id]);
  return children;
}

export function LightboxShell(props: LightboxShellProps) {
  const registry = useContext(PersistentShellContext);
  if (!registry)
    return (
      // The frame's own reads wait for the page's first paint; the page's,
      // inside it, don't (after-first-paint.ts FrameReads).
      <FrameReads.Provider value>
        <LightboxShellFrame {...props} />
      </FrameReads.Provider>
    );
  return <ShellPageSettings registry={registry} {...props} />;
}

/**
 * A page's sub-place in the open sidebar (owner, 25 Oct 2026: the old "All
 * leads" row lined up with nothing and never lit): text only, lined up with
 * its page's label, and lit while that page shows that tab. The address is
 * read in its own Suspense boundary, so the shell never bails out of static
 * rendering.
 */
type SubPlaceProps = {
  label: string;
  href: string;
  /** The page, and the ?tab= that lights this sub-place on it. */
  path: string;
  tab: string;
};

/**
 * The lit row's fill glides to the row you pick, on the spring, as the
 * ribbon's capsule does (owner bug #26: Pulse's feel). The hub's sections
 * share one address, so their ?tab= counts too (read under Suspense).
 */
function PanelGlide({ panel }: { panel: RefObject<HTMLElement | null> }) {
  const pathname = usePathname();
  const tab = useSearchParams()?.get("tab") ?? "";
  useGlide(
    panel,
    `[aria-current="page"] > .${styles.placePill}`,
    `${pathname}?${tab}`,
  );
  return null;
}

/** A hub section's row, lit by the ?tab= the hub shows (read under Suspense,
 *  as useSearchParams asks of a static page). */
function HubPlace({
  section,
  place,
  row,
}: {
  section: string;
  place: string | undefined;
  row: (here: boolean) => ReactNode;
}) {
  return (
    <Suspense
      fallback={row(pageHere("", place, false, { section, tab: null }))}
    >
      <LiveHubPlace section={section} place={place} row={row} />
    </Suspense>
  );
}

function LiveHubPlace({
  section,
  place,
  row,
}: {
  section: string;
  place: string | undefined;
  row: (here: boolean) => ReactNode;
}) {
  const params = useSearchParams();
  return row(
    pageHere("", place, false, { section, tab: params?.get("tab") ?? null }),
  );
}

/** Ask Dipak's row and Founders Brain's: one page, lit by the ?view= it shows. */
function BrainPlace({
  brain,
  place,
  row,
}: {
  brain: boolean;
  place: string | undefined;
  row: (here: boolean) => ReactNode;
}) {
  return (
    <Suspense fallback={row(!brain && place === "ask")}>
      <LiveBrainPlace brain={brain} place={place} row={row} />
    </Suspense>
  );
}

function LiveBrainPlace({
  brain,
  place,
  row,
}: {
  brain: boolean;
  place: string | undefined;
  row: (here: boolean) => ReactNode;
}) {
  const shown = useSearchParams()?.get("view") === "brain";
  return row(place === "ask" && shown === brain);
}

function SubPlace(props: SubPlaceProps) {
  return (
    <Suspense fallback={<SubPlaceLink {...props} here={false} />}>
      <LiveSubPlace {...props} />
    </Suspense>
  );
}

function LiveSubPlace(props: SubPlaceProps) {
  const pathname = usePathname();
  const params = useSearchParams();
  return (
    <SubPlaceLink
      {...props}
      here={
        plainPath(pathname ?? "") === props.path &&
        params?.get("tab") === props.tab
      }
    />
  );
}

function SubPlaceLink({
  label,
  href,
  here,
}: SubPlaceProps & { here: boolean }) {
  return (
    <ScreenLink
      data-sx-feature="shell_lightbox_place_sub"
      className={styles.placeSub}
      href={href}
      // Mounted with its area, like the panel's rows: no prefetch of its own.
      prefetch={false}
      data-sub=""
      aria-current={here ? "page" : undefined}
    >
      {label}
    </ScreenLink>
  );
}
